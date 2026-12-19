#!/usr/bin/env bash
# Lets one person open the Setup page: sudo ./deploy/make-admin.sh you@example.com
# They must have signed up in Puppy first. Add "remove" at the end to take it away.
source "$(dirname "$0")/lib.sh"
need_root; need_setup
EMAIL=$(echo "${1:-}" | tr '[:upper:]' '[:lower:]')
[[ "$EMAIL" =~ ^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]+$ ]] || die "give the email the person signed up with."
ALLOW=true; [ "${2:-}" = remove ] && ALLOW=false
# The email has passed the check above, so it cannot contain a quote.
FOUND=$(compose exec -T mongo sh -c 'mongosh --quiet -u puppy -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin puppyads --eval "$1"' sh \
  "db.users.updateOne({ email: '$EMAIL' }, { \$set: { platformAdmin: $ALLOW } }).matchedCount" </dev/null)
[ "$FOUND" = 1 ] || die "nobody has signed up with $EMAIL."
if [ $ALLOW = true ]; then echo "$EMAIL can now open Setup. Reload Puppy to see it in the menu."; else echo "$EMAIL can no longer open Setup."; fi
