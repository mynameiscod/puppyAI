#!/usr/bin/env bash
# Puts the current code live: sudo ./deploy/deploy.sh
# The new version starts beside the old one. Visitors move only after it reports healthy.
source "$(dirname "$0")/lib.sh"
need_root; need_setup; one_at_a_time
LIVE=$(active)
NEXT=$(other "${LIVE:-green}")

if grep -q "effectiveDate: ''" shared/src/company.ts; then
  echo "Note: effectiveDate in shared/src/company.ts is empty, so the privacy and terms pages are marked as drafts."
fi
echo "Building into the $NEXT slot..."
docker build -t "puppy-ads:$NEXT" .
if ! compose up -d --wait --force-recreate "$NEXT"; then
  compose logs --tail 40 "$NEXT" >&2 || true
  compose stop "$NEXT" >/dev/null 2>&1 || true
  die "the new version did not start. Visitors still see the previous version."
fi
switch_to "$NEXT"
# Nginx finishes open requests on the old slot, and the app finishes its running updates before it stops.
[ -z "$LIVE" ] || compose stop "$LIVE"
echo "Live: $NEXT. To undo, run: sudo ./deploy/rollback.sh"
