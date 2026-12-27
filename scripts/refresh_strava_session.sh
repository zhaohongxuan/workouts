#!/usr/bin/env bash
# Refresh the STRAVA_SESSION GitHub Actions secret with a new _strava4_session.
#
# Why: Strava web sync now authenticates with the Rails session cookie
# `_strava4_session` (the old `strava_remember_token` JWT was retired in late
# 2026). This session expires server-side after some time and cannot be
# auto-refreshed (login uses an email one-time-code behind reCAPTCHA). This
# script makes the manual step as painless as possible: paste the new cookie
# value and it validates + uploads it to the repo secret.
#
# Prerequisites:
#   - GitHub CLI (`gh`) installed and authenticated (`gh auth login`).
#   - You have admin access to the repo (needed to write Actions secrets).
#
# Usage:
#   ./scripts/refresh_strava_session.sh              # paste cookie when prompted
#   ./scripts/refresh_strava_session.sh <SESSION>    # pass cookie as argument
#   STRAVA_SESSION=... ./scripts/refresh_strava_session.sh
#
# Env overrides:
#   REPO     - the "owner/repo" to update (default: zhaohongxuan/workouts)
#   SECRET   - the secret name (default: STRAVA_SESSION)

set -euo pipefail

REPO="${REPO:-zhaohongxuan/workouts}"
SECRET="${SECRET:-STRAVA_SESSION}"

# Resolve the cookie from: $1 arg -> STRAVA_SESSION env -> stdin (non-tty) -> prompt
SESSION="${1:-${STRAVA_SESSION:-}}"
if [[ -z "$SESSION" ]]; then
  if [[ ! -t 0 ]]; then
    SESSION="$(cat)"
  else
    printf 'Paste the _strava4_session cookie value: '
    IFS= read -r SESSION
  fi
fi

# Basic sanity: a Rails session cookie has no spaces and is a short token.
if [[ "$SESSION" == *" "* ]] || [[ -z "$SESSION" ]]; then
  echo "ERROR: that does not look like a valid _strava4_session cookie." >&2
  exit 1
fi

# Validate the session against Strava before uploading.
python3 scripts/strava_session_check.py "$SESSION"
echo

echo "Uploading '$SECRET' to '$REPO' ..."
printf '%s' "$SESSION" | gh secret set "$SECRET" --repo "$REPO"

echo "Done. The next scheduled sync run will pick up the new session."
