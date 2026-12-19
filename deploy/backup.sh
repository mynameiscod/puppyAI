#!/usr/bin/env bash
# Saves the database, and keeps 14 days: sudo ./deploy/backup.sh
source "$(dirname "$0")/lib.sh"
need_root; need_setup
DIR=/var/backups/puppy-ads
umask 077
mkdir -p "$DIR"
FILE="$DIR/puppyads-$(date +%Y%m%d-%H%M%S).gz"
# Written under another name first, so a failed backup never looks like a good one.
compose exec -T mongo sh -c 'mongodump --quiet -u puppy -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db puppyads --archive --gzip' > "$FILE.part"
gzip -t "$FILE.part"
mv "$FILE.part" "$FILE"
find "$DIR" -name 'puppyads-*' -mtime +14 -delete
echo "Saved $FILE"
