#!/usr/bin/env python3
"""Check whether a Strava _strava4_session cookie is still valid.

Strava no longer uses the old strava_remember_token JWT, so we can't read an
expiry date from the cookie. Instead this script makes a real request to the
training_activities list endpoint and reports whether the session is accepted.

Usage:
    python3 scripts/strava_session_check.py <session>     # paste the cookie
    python3 scripts/strava_session_check.py               # read from stdin
    echo "$SESSION" | python3 scripts/strava_session_check.py
    STRAVA_SESSION=... python3 scripts/strava_session_check.py

Exits 0 when the session is valid, 1 when it is invalid/expired, 2 on usage error.
"""

import os
import sys
import uuid

import requests

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
)
LIST_URL = (
    "https://www.strava.com/athlete/training_activities"
    "?keywords=&sport_type=&tags=&commute=&private_activities=&trainer=&gear="
    "&search_session_id={sid}&new_activity_only=false&page=1"
)
LIST_HEADERS = {
    "accept": "text/javascript, application/javascript, application/ecmascript, application/x-ecmascript",
    "x-requested-with": "XMLHttpRequest",
    "user-agent": USER_AGENT,
}


def main():
    session = None
    if len(sys.argv) > 1 and not sys.argv[1].startswith("--"):
        session = sys.argv[1]
    elif "STRAVA_SESSION" in os.environ:
        session = os.environ["STRAVA_SESSION"]
    elif not sys.stdin.isatty():
        session = sys.stdin.read().strip()

    if not session:
        print(
            "No session provided. Pass it as an argument, via stdin, or set "
            "STRAVA_SESSION.",
            file=sys.stderr,
        )
        return 2

    s = requests.Session()
    s.cookies.set("_strava4_session", session, domain=".strava.com")

    sid = str(uuid.uuid4())
    try:
        resp = s.get(
            LIST_URL.format(sid=sid),
            headers=LIST_HEADERS,
            allow_redirects=False,
            timeout=20,
        )
    except requests.RequestException as e:
        print(f"ERROR: request failed: {e}", file=sys.stderr)
        return 1

    if resp.status_code in (301, 302):
        print("STATUS: INVALID (redirected to login)")
        return 1
    if resp.status_code != 200:
        print(f"STATUS: INVALID (HTTP {resp.status_code})")
        return 1

    try:
        data = resp.json()
        models = data.get("models") or []
    except Exception:
        print("STATUS: INVALID (could not parse response)")
        return 1

    if not models:
        print("STATUS: VALID (but no activities returned)")
    else:
        print(f"STATUS: VALID (latest activity id {models[0].get('id')})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
