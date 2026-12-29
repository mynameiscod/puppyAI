#!/usr/bin/env bash
# First-time setup on the server: sudo ./deploy/setup.sh app.example.com you@example.com
source "$(dirname "$0")/lib.sh"
need_root
DOMAIN=${1:-}; EMAIL=${2:-}
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ ]] || die "give your domain in small letters, for example: sudo ./deploy/setup.sh app.example.com you@example.com"
[[ "$EMAIL" == *@*.* ]] || die "give your email as the second value. It is used for certificate expiry warnings."
for tool in docker nginx certbot openssl flock; do command -v $tool >/dev/null || die "$tool is not installed. See docs/GO-LIVE.md."; done
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is not installed."

SITE=/etc/nginx/conf.d/puppy-ads.conf
if [ -f .env.live ]; then
  echo ".env.live already exists, left unchanged."
else
  ( umask 077; cat > .env.live <<EOF
APP_URL=https://$DOMAIN
PORT_BLUE=4101
PORT_GREEN=4102

# Made by setup.sh. Keep a copy somewhere safe: without TOKEN_KEY, every ad account must be reconnected.
JWT_SECRET=$(openssl rand -base64 32)
TOKEN_KEY=$(openssl rand -base64 32)
MONGO_PASSWORD=$(openssl rand -hex 24)

# Put your own values between the single quotes.
META_APP_ID=''
META_APP_SECRET=''
META_API_VERSION=v27.0
GOOGLE_CLIENT_ID=''
GOOGLE_CLIENT_SECRET=''
GOOGLE_ADS_DEVELOPER_TOKEN=''
GOOGLE_ADS_API_VERSION=v26
SMTP_HOST=''
SMTP_PORT=465
SMTP_USER=''
SMTP_PASS=''
MAIL_FROM=''
EOF
  )
  echo "Created .env.live with fresh secrets."
fi

./deploy/deploy.sh

if [ ! -f "$SITE" ]; then
  sed "s/__DOMAIN__/$DOMAIN/" deploy/nginx.conf > "$SITE"
  if ! nginx -t 2>/tmp/puppy-nginx.log; then
    mv "$SITE" "$SITE.rejected"
    cat /tmp/puppy-nginx.log >&2
    die "Nginx did not accept the site file. Your other sites are not affected."
  fi
  nginx -s reload
fi
certbot --nginx -d "$DOMAIN" -m "$EMAIL" --agree-tos --non-interactive --redirect

echo "30 2 * * * root $PWD/deploy/backup.sh >> /var/log/puppy-ads-backup.log 2>&1" > /etc/cron.d/puppy-ads-backup

cat <<EOF

Puppy is live at https://$DOMAIN

Give these addresses to Meta and Google:
  Meta redirect     https://$DOMAIN/api/oauth/meta/callback
  Google redirect   https://$DOMAIN/api/oauth/google/callback
  Home page         https://$DOMAIN
  Privacy policy    https://$DOMAIN/privacy
  Terms             https://$DOMAIN/terms
  Data deletion     https://$DOMAIN/privacy#delete

Next: create your account on the site, then run: sudo ./deploy/make-admin.sh YOUR-EMAIL
After that, enter your Meta, Google and email details on the Setup page in Puppy.
EOF
