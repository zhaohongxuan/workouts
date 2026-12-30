"""Strava web-sync: pull activities via Strava's web endpoints (session cookie).

Why this exists:
    The Strava API application (OAuth2) can be in an "inactive" state, causing
    every REST API request to return 403. The web endpoints (training_activities
    list + per-activity streams) still work with a logged-in session cookie, so
    this script syncs data through those instead.

    Strava no longer uses the old `strava_remember_token` JWT. As of late 2026,
    the web session is authenticated with the Rails session cookie
    `_strava4_session`. Copy that cookie value from the browser after logging in.

Endpoints used (verified working with just the `_strava4_session` cookie):
    GET /athlete/training_activities?page=N   -> paginated activity list
    GET /activities/{id}/streams              -> per-activity streams (latlng, heartrate, ...)

Usage:
    python run_page/strava_web_sync.py <session> [--days 60] [--only-run]
    # session = value of the _strava4_session cookie (from the browser)
"""

import argparse
import datetime
import json
import math
import os
import sys
import time
import uuid

import requests

from config import JSON_FILE, SQL_FILE, TRACK_SPEEDS_FILE, start_point, run_map
from generator.db import init_db, update_or_create_activity

# Nominatim reverse-geocoding (used by update_or_create_activity for
# location_country) can hang indefinitely on a slow network. Give it a global
# timeout so the web sync never blocks forever on a single activity.
try:
    import geopy.geocoders

    geopy.geocoders.options.default_timeout = 10
except Exception:
    pass

TRAINING_ACTIVITIES_URL = (
    "https://www.strava.com/athlete/training_activities"
    "?keywords=&sport_type=&tags=&commute=&private_activities=&trainer=&gear="
    "&search_session_id={sid}&new_activity_only=false&page={page}"
)
STREAMS_URL = "https://www.strava.com/activities/{aid}/streams"

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
)

# Headers the list endpoint needs to return JSON models.
LIST_HEADERS = {
    "accept": "text/javascript, application/javascript, application/ecmascript, application/x-ecmascript",
    "x-requested-with": "XMLHttpRequest",
    "user-agent": USER_AGENT,
}

# Headers the per-activity streams endpoint requires.
STREAM_HEADERS = {
    "accept": "*/*",
    "x-requested-with": "XMLHttpRequest",
    "user-agent": USER_AGENT,
}


def _polyline_encode(latlng_list):
    """Encode [[lat, lng], ...] into a Google encoded polyline (matches stravalib)."""
    if not latlng_list:
        return ""
    out = ""
    prev_lat = prev_lng = 0
    for lat, lng in latlng_list:
        lat5 = round(lat * 1e5)
        lng5 = round(lng * 1e5)
        for val in (lat5 - prev_lat, lng5 - prev_lng):
            val = (val << 1) ^ (val >> 31)
            while val >= 0x20:
                out += chr((0x20 | (val & 0x1F)) + 63)
                val >>= 5
            out += chr(val + 63)
        prev_lat, prev_lng = lat5, lng5
    return out


SPEED_WINDOW = 9  # samples (1 Hz) averaged per point
SPEED_LEVELS = 16  # quantisation steps per point, stored as one hex digit


def _haversine_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * r * math.asin(math.sqrt(a))


def _speed_series(streams, latlng):
    """Compact per-point speed aligned with latlng, for the 3D share view.

    Returns a JSON string {"lo": m/s, "hi": m/s, "s": hex digits}, where each
    digit is a level from 0 (slowest, lo) to 15 (fastest, hi), or None when the
    streams carry no usable speed or time data.
    """
    n = len(latlng)
    if n < 40:
        return None
    speeds = streams.get("velocity_smooth")
    if not (isinstance(speeds, list) and len(speeds) == n):
        times = streams.get("time")
        if not (isinstance(times, list) and len(times) == n):
            return None
        speeds = [0.0] * n
        for i in range(1, n):
            dt = times[i] - times[i - 1]
            if dt and dt > 0:
                speeds[i] = (
                    _haversine_m(
                        latlng[i - 1][0], latlng[i - 1][1], latlng[i][0], latlng[i][1]
                    )
                    / dt
                )
            else:
                speeds[i] = speeds[i - 1]
    values = [float(v) if v is not None else 0.0 for v in speeds]
    if max(values) <= 0:
        return None

    half = SPEED_WINDOW // 2
    smoothed = []
    for i in range(n):
        lo = max(0, i - half)
        hi = min(n, i + half + 1)
        smoothed.append(sum(values[lo:hi]) / (hi - lo))

    ordered = sorted(smoothed)
    lo = ordered[int(n * 0.05)]
    hi = ordered[min(n - 1, int(n * 0.95))]
    if hi - lo < 0.1:
        hi = lo + 0.1
    digits = "0123456789abcdef"
    top = SPEED_LEVELS - 1
    levels = "".join(
        digits[min(top, max(0, round((v - lo) / (hi - lo) * top)))] for v in smoothed
    )
    return json.dumps(
        {"lo": round(lo, 2), "hi": round(hi, 2), "s": levels}, separators=(",", ":")
    )


class StravaWebSession:
    """A minimal requests.Session authenticated with the _strava4_session cookie."""

    def __init__(self, session_cookie):
        self._session = requests.Session()
        self._session.cookies.set(
            "_strava4_session", session_cookie, domain=".strava.com"
        )
        self._session.headers.update(
            {
                "user-agent": USER_AGENT,
                "x-requested-with": "XMLHttpRequest",
            }
        )


class WebActivity:
    """Lightweight adapter exposing the attributes update_or_create_activity needs.

    Takes a raw dict from the training_activities list endpoint plus an optional
    streams dict (from the per-activity streams endpoint) to fill in polyline,
    heartrate and location fields.
    """

    def __init__(self, raw, streams=None):
        self.id = int(raw["id"])
        self.name = raw.get("name", "")
        self.type = (
            raw.get("sport_type") or raw.get("activity_type_display_name") or "Workout"
        )
        # subtype mirrors type (some generators/db layers read it, e.g. running_page)
        self.subtype = self.type
        # distance in meters
        self.distance = float(raw.get("distance_raw") or 0.0)
        # moving_time as timedelta (DB column is Interval)
        moving_secs = int(raw.get("moving_time_raw") or 0)
        self.moving_time = datetime.timedelta(seconds=moving_secs)
        elapsed_secs = int(raw.get("elapsed_time_raw") or 0) or moving_secs
        self.elapsed_time = datetime.timedelta(seconds=elapsed_secs)
        self.start_date = raw.get("start_time", "")
        # start_date_local_raw is a Unix timestamp -> local date string
        self.start_date_local = _fmt_local_date(raw.get("start_date_local_raw"))
        self.elevation_gain = raw.get("elevation_gain_raw") or 0.0
        self.source = "strava"

        # average_speed (m/s). Guard against zero moving time.
        self.average_speed = (self.distance / moving_secs) if moving_secs else 0.0

        # Fields only resolvable from the streams payload.
        self.average_heartrate = None
        self.summary_polyline = ""
        self.start_latlng = None
        self.speed_series = None
        if streams:
            hr = streams.get("heartrate")
            if hr:
                vals = [h for h in hr if h is not None]
                if vals:
                    self.average_heartrate = sum(vals) / len(vals)
            latlng = streams.get("latlng")
            if latlng:
                self.summary_polyline = _polyline_encode(latlng)
                self.start_latlng = start_point(latlng[0][0], latlng[0][1])
                self.speed_series = _speed_series(streams, latlng)

        # map attribute used by update_or_create_activity
        self.map = run_map(self.summary_polyline)


def _fmt_local_date(ts):
    """Convert Strava's start_date_local_raw to 'YYYY-MM-DD HH:MM:SS'.

    Strava's `start_date_local_raw` is a Unix timestamp that ALREADY encodes the
    athlete's local wall-clock time (i.e. UTC epoch + the athlete's UTC offset).
    So we must decode it with `utcfromtimestamp` (no additional timezone shift),
    NOT `fromtimestamp` (which would apply the runner's local offset again).
    """
    if not ts:
        return ""
    dt = datetime.datetime.utcfromtimestamp(int(ts))
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _fetch_json(client, url, **extra_headers):
    resp = client._session.get(url, headers={**LIST_HEADERS, **extra_headers})
    resp.raise_for_status()
    return resp.json()


def _fetch_streams(client, aid):
    headers = dict(STREAM_HEADERS)
    headers["referer"] = f"https://www.strava.com/activities/{aid}"
    resp = client._session.get(STREAMS_URL.format(aid=aid), headers=headers)
    resp.raise_for_status()
    return resp.json()


def _verify_login(client):
    """Check that the session cookie is valid by hitting the list endpoint once.

    Returns the parsed JSON of page 1, or raises on failure.
    """
    sid = str(uuid.uuid4())
    resp = client._session.get(
        TRAINING_ACTIVITIES_URL.format(sid=sid, page=1),
        headers=LIST_HEADERS,
        allow_redirects=False,
    )
    if resp.status_code in (301, 302):
        raise RuntimeError(
            "Strava web session is invalid (redirected to login). "
            "Log in to strava.com and copy a fresh _strava4_session cookie."
        )
    if resp.status_code != 200:
        raise RuntimeError(
            f"Strava web session check failed (HTTP {resp.status_code})."
        )
    return resp.json()


def run_strava_web_sync(session_cookie, days=7, only_run=False):
    client = StravaWebSession(session_cookie)
    _verify_login(client)
    print("Web login ok")

    session = init_db(SQL_FILE)
    cutoff = time.time() - days * 86400

    # search_session_id: web client needs a fresh one
    sid = str(uuid.uuid4())

    page = 1
    total_fetched = 0
    while True:
        data = _fetch_json(client, TRAINING_ACTIVITIES_URL.format(sid=sid, page=page))
        models = data.get("models") or []
        if not models:
            break
        for raw in models:
            ts = raw.get("start_date_local_raw")
            if ts and ts < cutoff:
                # List is newest-first, so once we pass the cutoff the rest are older.
                return _finalize(session, total_fetched)
            if only_run and raw.get("sport_type") != "Run":
                continue
            _sync_one(client, session, raw)
            total_fetched += 1
        if page >= data.get("total", 1) // 20:
            break
        page += 1
        time.sleep(0.3)  # be gentle with rate limits

    return _finalize(session, total_fetched)


def _sync_one(client, session, raw):
    aid = int(raw["id"])
    streams = {}
    try:
        streams = _fetch_streams(client, aid)
    except Exception as e:
        print(f"  streams fail {aid}: {e}")
    act = WebActivity(raw, streams)
    created = update_or_create_activity(session, act)
    session.commit()
    sys.stdout.write("+" if created else ".")
    sys.stdout.flush()


def _finalize(session, count):
    from generator import Generator

    gen = Generator(SQL_FILE)
    activities_list = gen.loadForMapping()
    with open(JSON_FILE, "w") as f:
        json.dump(activities_list, f, indent=0)
    with open(TRACK_SPEEDS_FILE, "w") as f:
        json.dump(gen.loadTrackSpeeds(), f, separators=(",", ":"))
    print(f"\nDone: {count} activities synced.")
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Sync Strava activities via web endpoints (session cookie)."
    )
    parser.add_argument(
        "session", help="Strava _strava4_session cookie value (from the browser)"
    )
    parser.add_argument(
        "--days", type=int, default=7, help="number of days to look back (default: 7)"
    )
    parser.add_argument(
        "--only-run",
        dest="only_run",
        action="store_true",
        help="only sync Run activities",
    )
    options = parser.parse_args()
    run_strava_web_sync(options.session, days=options.days, only_run=options.only_run)
