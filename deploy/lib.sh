# Shared by the other scripts. Not run on its own.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
UPSTREAM=/etc/nginx/conf.d/puppy-ads-upstream.conf
ACTIVE_FILE=deploy/.active

die() { echo "Stopped: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "run this with sudo."; }
need_setup() { [ -f .env.live ] || die "run deploy/setup.sh first."; }
compose() { docker compose --env-file .env.live -f deploy/compose.yml "$@"; }
setting() { sed -n "s/^$1=//p" .env.live | tail -1; }
active() { cat "$ACTIVE_FILE" 2>/dev/null || true; }
other() { if [ "$1" = blue ]; then echo green; else echo blue; fi; }
port_of() { if [ "$1" = blue ]; then setting PORT_BLUE; else setting PORT_GREEN; fi; }
one_at_a_time() { exec 9>/run/lock/puppy-ads.lock; flock -n 9 || die "another deploy or rollback is running."; }

# Sends visitors to one slot. If Nginx rejects the change, the old setting is put back.
switch_to() {
  local slot=$1 old=""
  [ -f "$UPSTREAM" ] && old=$(cat "$UPSTREAM")
  echo "upstream puppy_ads { server 127.0.0.1:$(port_of "$slot"); }" > "$UPSTREAM"
  if ! nginx -t 2>/tmp/puppy-nginx.log || ! nginx -s reload; then
    [ -n "$old" ] && echo "$old" > "$UPSTREAM"
    cat /tmp/puppy-nginx.log >&2
    die "Nginx did not accept the change. Visitors still see the previous version."
  fi
  echo "$slot" > "$ACTIVE_FILE"
  # Nginx reloads in the background and can send the old slot a few more requests, so it must not stop yet.
  sleep 5
}
