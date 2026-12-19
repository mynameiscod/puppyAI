# Put Puppy on a live website

You need a server (Ubuntu, 2 GB of memory or more), a domain name, and about an hour. Puppy can share a server with other sites that use Nginx.

## 1. Before you start

- **Domain:** create an `A` record for `ads.codebegun.com` pointing to the new server's IP address. Leave the records for the main website as they are.
- **Policies:** ask a lawyer to check the privacy policy and terms pages, then set `effectiveDate` in `shared/src/company.ts`. Both pages are marked as drafts until you do.

## 2. Prepare the server

Sign in over SSH, then:

```
curl -fsSL https://get.docker.com | sudo sh
sudo apt-get install -y nginx certbot python3-certbot-nginx git
sudo git clone https://github.com/mynameiscod/puppyAI.git /opt/puppy-ads
cd /opt/puppy-ads
sudo ./deploy/setup.sh ads.codebegun.com you@example.com
```

Skip the first line if Docker is already installed. Setup creates the secrets, starts Puppy, gets a free HTTPS certificate, and schedules a nightly backup. It does not change your other Nginx sites.

## 3. Add your keys

1. Open the site and create your own account.
2. On the server, allow that account to open the Setup page:

   ```
   sudo ./deploy/make-admin.sh you@example.com
   ```
3. Reload the site and open **Setup** in the menu. It walks you through Meta, Google and email, and checks each one before saving.

Customers cannot open this page. Use a strong password, because this account controls sign-in for everyone.

Save a copy of `.env.live` in a password manager. Without its `TOKEN_KEY`, a restored backup cannot read the saved ad accounts, and everyone must reconnect.

## Everyday commands

Run these in `/opt/puppy-ads`.

| Task | Command |
|---|---|
| Put a new version live | `sudo git pull && sudo ./deploy/deploy.sh` |
| Go back to the version before | `sudo ./deploy/rollback.sh` |
| Back up now | `sudo ./deploy/backup.sh` |
| Let someone open Setup, or stop them | `sudo ./deploy/make-admin.sh EMAIL` or `sudo ./deploy/make-admin.sh EMAIL remove` |
| Read the log | `sudo docker compose --env-file .env.live -f deploy/compose.yml logs --tail 100 blue green` |

A deploy starts the new version beside the old one and moves visitors only when it is healthy. If it does not start, visitors keep the old version.

Rollback changes the code, not the database.

## Backups

They are saved every night in `/var/backups/puppy-ads` and kept for 14 days. They are on the same server, so copy them somewhere else as well.

To restore one, replacing what is in the database now:

```
sudo docker compose --env-file .env.live -f deploy/compose.yml exec -T mongo sh -c 'mongorestore -u puppy -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive --gzip --drop' < /var/backups/puppy-ads/FILE.gz
```
