#!/usr/bin/env bash
# Goes back to the version before the last deploy: sudo ./deploy/rollback.sh
source "$(dirname "$0")/lib.sh"
need_root; need_setup; one_at_a_time
LIVE=$(active)
[ -n "$LIVE" ] || die "nothing has been deployed yet."
BACK=$(other "$LIVE")
docker image inspect "puppy-ads:$BACK" >/dev/null 2>&1 || die "there is no earlier version to go back to."
compose up -d --wait "$BACK" || die "the earlier version did not start. Visitors still see the current one."
switch_to "$BACK"
compose stop "$LIVE"
echo "Live: $BACK (the earlier version)."
