# Deploying 670Biz on an Ubuntu VPS (Docker, Nginx, Let's Encrypt)

This guide takes a blank Ubuntu server to a running, HTTPS-protected, backed-up 670Biz. It uses the files in this repository: `docker-compose.yml`, `infra/nginx/`, `infra/scripts/` and `infra/systemd/`.

> **Verification status.** The compose file, nginx configuration, both Dockerfiles, and the scripts (`gen-env`, `backup`, `restore`, `smoke`, `update`, `bootstrap-ssl`) were exercised during development on a Windows machine with Docker: the images build, the stack boots from a generated `.env`, migrations and the production bootstrap run, nginx serves the rendered config, and backup + restore drills pass. The Ubuntu-specific steps (OS hardening, Docker installation, the systemd timers, and the Let's Encrypt issuance against real DNS) are standard but have **not** been run on a fresh VPS by us. Do the first deployment on a throwaway server, with `STAGING=1` for certificates, and tick off [VERIFICATION.md](VERIFICATION.md) before going live.

## 1. What runs where

```
Internet --80/443--> nginx (TLS, rate limits) --+--> web  (Next.js, port 3000)     [edge network]
                                                +--> api  (NestJS, port 4000)     [edge + data networks]
                          worker (BullMQ jobs: e-mail, PDFs, recurring invoices, reminders, webhooks)
                          postgres 16 + redis 7                                    [data network only]
```

- Only nginx publishes ports (80 and 443). PostgreSQL and Redis are on an internal Docker network with no route to the internet and no published ports.
- The browser talks only to `https://your-domain`: nginx sends `/api/*` to the API and everything else to the web app, so cookies need no cross-origin setup.
- Data lives in four Docker volumes: `pgdata` (database), `redisdata` (queues), `app_storage` (generated PDFs, release archives, uploads) and `certbot_certs` (TLS certificates).

## 2. Requirements

| | Minimum | Comfortable |
|---|---|---|
| Server | Ubuntu 24.04 LTS (22.04 also works), 2 vCPU, **4 GB RAM**, 40 GB SSD | 4 vCPU, 8 GB, 80 GB |
| Network | A public IPv4 address, ports 22, 80, 443 reachable | plus IPv6 |
| Domain | A name you control, e.g. `670biz.example.com` | |
| E-mail | An SMTP account to send invoices, password resets and invitations (Postmark, SES, Mailgun, your host...) | with SPF and DKIM set up for your domain |

Building the web image needs about 3 GB of memory; with 4 GB RAM add swap (step 4) or build the images on another machine.

The data volumes grow with use: plan for a few GB of database per year for a small business, more with many PDFs and release files.

## 3. DNS (do this first, it can take time to propagate)

Create an `A` record (and `AAAA` if the server has IPv6) for your domain pointing at the server's IP. If you want `www` to redirect to the apex, create a second record for `www.your-domain`. Check:

```sh
dig +short 670biz.example.com
```

Let's Encrypt can only issue the certificate once this resolves to the server.

## 4. Prepare the server

Log in as root (or a sudo user) and run these. Replace `deploy` and the key with your own.

```sh
# 4.1 Updates and a non-root user
apt-get update && apt-get -y upgrade
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# paste YOUR public key (from your own computer: cat ~/.ssh/id_ed25519.pub):
echo "ssh-ed25519 AAAA... you@laptop" >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys
echo "deploy ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/deploy   # or keep password sudo if you prefer
```

**Open a second terminal and confirm `ssh deploy@your-server` works before continuing**, then disable password logins and root login:

```sh
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
systemctl reload ssh
```

```sh
# 4.2 Firewall: SSH, HTTP, HTTPS only (Docker publishes 80/443 itself; these rules keep everything else closed)
apt-get install -y ufw fail2ban unattended-upgrades
ufw default deny incoming && ufw default allow outgoing
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp
ufw --force enable
systemctl enable --now fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades   # automatic security updates

# 4.3 Time and swap
timedatectl set-timezone UTC          # the database and backups use UTC; the app renders in the organization's timezone
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

> Docker bypasses `ufw` for ports it publishes. That is fine here because the compose file publishes only 80 and 443 (nginx). Never add `ports:` for postgres or redis to a production compose file.

```sh
# 4.4 Install Docker Engine and the Compose plugin (official repository)
apt-get install -y ca-certificates curl git
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker deploy
docker --version && docker compose version
```

From here on, work as `deploy` (`ssh deploy@your-server`).

## 5. Get the code

```sh
sudo install -d -o deploy -g deploy /opt/670biz
git clone https://github.com/zovoranexia/670BIZ.git /opt/670biz     # private repo: use a deploy key or a read-only token
cd /opt/670biz
git checkout main          # or the tag you are releasing, e.g. git checkout v1.0.0
```

The systemd units in `infra/systemd/` assume `/opt/670biz`; edit their `WorkingDirectory`/`ExecStart` if you use another path.

## 6. Configure

```sh
DOMAIN=670biz.example.com ADMIN_EMAIL=you@yourcompany.com sh infra/scripts/gen-env.sh
```

This writes `/opt/670biz/.env` (mode 600) from `.env.example` with freshly generated database, Redis, JWT, encryption and license-signing secrets, the HTTPS URLs for your domain, `COOKIE_SECURE=true`, and a strong one-time `SEED_DEFAULT_PASSWORD` for the first administrator. It never prints a secret and refuses to overwrite an existing `.env`.

Then edit `.env` for outgoing e-mail (the app cannot send invoices or password resets without it):

```sh
nano .env
# SMTP_HOST=smtp.your-provider.com
# SMTP_PORT=587          # 587 + STARTTLS (SMTP_SECURE=false), or 465 with SMTP_SECURE=true
# SMTP_USER=...
# SMTP_PASSWORD=...
# MAIL_FROM_ADDRESS=no-reply@670biz.example.com     # must be allowed by your SMTP provider (SPF/DKIM)
```

**Back up `.env` offline now** (password manager or encrypted drive, not on this server only). `ENCRYPTION_KEY` encrypts vault items and payment-gateway credentials; without it a restored database cannot decrypt them, and it cannot be recovered.

What the important settings mean (full list in [Appendix A](#appendix-a-environment-variables)):

| Setting | Notes |
|---|---|
| `DOMAIN`, `APP_URL`, `API_URL`, `CORS_ORIGINS` | All `https://<domain>`; the web app and API share one origin |
| `COOKIE_SECURE=true` | Refresh cookie only over HTTPS. If you test over plain HTTP you cannot stay signed in |
| `SEED_ADMIN_EMAIL` | The first administrator's address. It must be real: password resets go there. The seed rejects `*.test` and `*.example` |
| `API_DOCS_ENABLED=false` | Keeps Swagger UI and `/api/openapi.json` off in production (the spec is in `docs/openapi.json`) |

## 7. Build, start, and get a certificate

```sh
cd /opt/670biz
docker compose build                       # 5-10 minutes the first time
sh infra/scripts/bootstrap-ssl.sh          # needs DOMAIN and EMAIL in the environment, see below
```

`bootstrap-ssl.sh` solves the chicken-and-egg problem (nginx needs a certificate to start, Let's Encrypt needs nginx to answer the challenge):

1. creates a throwaway self-signed certificate,
2. starts nginx and the whole stack (database, migrations, API, worker, web),
3. requests the real certificate over HTTP-01 and reloads nginx.

```sh
EMAIL=you@yourcompany.com sh infra/scripts/bootstrap-ssl.sh              # real certificate (DOMAIN is read from .env)
# first time on a new server? rehearse without rate limits (untrusted certificate):
#   STAGING=1 EMAIL=you@yourcompany.com sh infra/scripts/bootstrap-ssl.sh
# also cover www.<domain> (its DNS record must exist):
#   INCLUDE_WWW=1 EMAIL=... sh infra/scripts/bootstrap-ssl.sh
```

If you rehearsed with `STAGING=1`, run it again without it to replace the certificate.

Let's Encrypt rate limits: 5 failed validations per hostname per hour, 5 duplicate certificates per week. Use `STAGING=1` while you are still fixing DNS or firewall problems.

## 8. Create the first administrator and the platform data

```sh
docker compose --profile bootstrap run --rm bootstrap
```

This is idempotent and creates **no demo data**: currencies, the 9 system roles and 243 permissions, the platform organization, sample pricing plans, and the administrator `SEED_ADMIN_EMAIL` with the password from `SEED_DEFAULT_PASSWORD`.

Now:

1. Open `https://your-domain/login`, sign in with `SEED_ADMIN_EMAIL` and the password from `.env` (`grep SEED_DEFAULT_PASSWORD .env`).
2. **Change the password** (account menu) and store the new one in your password manager.
3. Delete the `SEED_DEFAULT_PASSWORD` line from `.env`: it is only needed to create the administrator, and compose works without it. Keep `SEED_ADMIN_EMAIL`.
4. Review and replace the **sample data**: the pricing plans (prices are placeholders), tax rates, and, if you use payroll, the social-security and income-tax rates in HR > Payroll (they are samples and switched off by default, not tax advice).

Then create your organization(s) and users from the backoffice (Settings > Team), enable the modules you need (Settings > Modules), and enter payment-gateway credentials per organization (Settings > Payment gateways; they are stored encrypted, not in `.env`).

## 9. Verify the deployment

```sh
BASE_URL=https://670biz.example.com sh infra/scripts/smoke.sh
# with a signed-in check (use the admin account):
BASE_URL=https://670biz.example.com SMOKE_EMAIL=you@yourcompany.com SMOKE_PASSWORD='...' sh infra/scripts/smoke.sh
```

It checks health and readiness, all four languages, HTTP to HTTPS redirect, HSTS and security headers, that Swagger is hidden, that protected routes reject anonymous and forged credentials, that login failures do not leak, secure cookies, the trial balance balancing, and that bad-login bursts are throttled. Then work through [VERIFICATION.md](VERIFICATION.md) (functional checks by role, security, backup and restore drill) before real users or real money touch it.

SSL grade: test `https://www.ssllabs.com/ssltest/` (expect A or better). Headers: `https://securityheaders.com`.

## 10. Keep it running

### 10.1 Backups (turn this on today)

```sh
sudo install -d -m 700 -o deploy -g deploy /var/backups/670biz
sh infra/scripts/backup.sh                       # run once by hand and look at the output
sudo cp infra/systemd/670biz-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now 670biz-backup.timer  # nightly at 02:30 server time
systemctl list-timers 670biz-backup.timer
```

Each run writes `db-<timestamp>.dump` (PostgreSQL custom format, verified readable right after it is written), `files-<timestamp>.tar.gz` (the `app_storage` volume) and `.sha256` checksums to `/var/backups/670biz`, and deletes sets older than `KEEP_DAYS` (default 14).

**A backup that lives only on the same server is not a backup.** Copy each set off the machine. After every successful run the script calls `BACKUP_HOOK` (set it in `infra/systemd/670biz-backup.service`) with the new files' paths as arguments, so point it at a small script of your own, for example `/opt/670biz-offsite.sh`:

```sh
#!/bin/sh
# copies this run's dump, files archive and checksums to another server; "$@" is the list of paths
rsync -a -e "ssh -i /home/deploy/.ssh/backup_key" "$@" backup@backup-host:/srv/670biz/
```

(or `rclone copy` each path to an object store, or `aws s3 cp`). A non-zero exit makes the backup job fail visibly. Encrypt anything that leaves your control (`age`, `gpg`, or the provider's server-side encryption). Remember `.env` is **not** in the backup set; keep it separately.

**Prove you can restore** at least once now and then once a quarter (it takes five minutes and touches nothing live):

```sh
TARGET_DB=biz670_drill sh infra/scripts/restore.sh /var/backups/670biz/db-<timestamp>.dump
# prints organization and journal-line counts of the restored copy; then drop it:
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE biz670_drill"'
```

### 10.2 Certificate renewal

Let's Encrypt certificates last 90 days; renew automatically:

```sh
sudo cp infra/systemd/670biz-certbot.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now 670biz-certbot.timer
sh infra/scripts/renew-ssl.sh    # dry run by hand: says nothing is due, exits 0
```

### 10.3 Updating to a new version

```sh
cd /opt/670biz
sh infra/scripts/update.sh              # fast-forwards the checked-out branch
# or a specific release:  sh infra/scripts/update.sh v1.1.0
```

The script: refuses if the working tree has local changes, **takes a backup first**, fetches and checks out the version, rebuilds the images, re-syncs roles/permissions/currencies (idempotent, never touches your users or data), starts the stack (the `migrate` job applies database migrations before the API and worker start), waits until the API is healthy and runs the smoke test. Expect a short interruption while the containers are replaced; schedule updates outside business hours.

Read the release notes first for anything that needs a manual step (new environment variables, for example).

### 10.4 Rollback

Migrations only move forward. If an update misbehaves:

1. **Nothing but code changed** (no migration in the release, or the new code simply has a bug): `sh infra/scripts/update.sh <previous-tag>`.
2. **A migration ran** and you must go back: check out the previous version, then restore the backup that `update.sh` took at the start:

   ```sh
   git checkout <previous-tag>
   docker compose build
   sh infra/scripts/restore.sh /var/backups/670biz/db-<timestamp-before-update>.dump /var/backups/670biz/files-<timestamp-before-update>.tar.gz
   ```

   The restore stops the application, replaces the database and files, and starts it again. Everything entered after the backup is lost, which is why the backup is taken immediately before updating.

### 10.5 Logs, health and day-to-day commands

```sh
docker compose ps                                  # state and health of every service
docker compose logs -f --tail=100 api worker       # follow application logs (JSON, rotated: 5 x 10 MB per container)
docker compose logs --tail=50 nginx
docker compose restart api                         # restart one service
docker compose exec api wget -qO- localhost:4000/api/health/ready    # database + Redis check
docker compose exec postgres psql -U biz670 -d biz670               # database shell
df -h /var/lib/docker /var/backups; docker system df                 # disk
docker image prune -f                              # drop superseded images after updates (safe)
```

In the backoffice, **Logs > System health** shows database, Redis, queues and worker activity; **Logs > Job log** shows scheduled jobs; **Logs > Email log** shows what was sent.

Monitor from outside: point an uptime monitor at `https://your-domain/api/health/ready` (HTTP 200 when the database and Redis answer, 503 otherwise) and alert on disk usage above 80 %.

### 10.6 Scaling the worker

The worker is a separate process, safe to run several of: `docker compose up -d --scale worker=2`. API replicas are not supported behind the shipped nginx config without changing the upstream; one API container handles a small-business load comfortably.

## 11. Security checklist

- [ ] SSH: key-only, root login disabled, `fail2ban` running (step 4)
- [ ] Firewall allows only 22, 80, 443; `docker compose ps` shows no published port other than nginx's
- [ ] `.env` is mode 600, owned by `deploy`, backed up offline, and not in git (`.gitignore` covers it)
- [ ] `SEED_DEFAULT_PASSWORD` removed from `.env` after the first sign-in; administrator password changed
- [ ] `API_DOCS_ENABLED=false` (the smoke test checks `/api/docs` returns 404)
- [ ] Automatic OS security updates on; Docker base images refreshed on every update (`build --pull`)
- [ ] Backups run nightly, leave the server, and a restore drill succeeded
- [ ] Every real user has their own account and the least-privileged role; API keys have narrow scopes and expiry dates
- [ ] SMTP works (send yourself an invitation) and SPF/DKIM are set so invoices do not land in spam
- [ ] Payment gateways are in **test mode** until the go-live checks in [VERIFICATION.md](VERIFICATION.md) pass

Known gaps to be aware of: there is no two-factor authentication yet; the web app sets no Content-Security-Policy (the API does not need one; adding a strict policy to the web app needs nonce support for Next.js inline scripts); file storage is a local volume (no S3 driver); and one server is a single point of failure, so keep the backups and the `.env` copy current.

## 12. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `bootstrap-ssl.sh`: certificate request fails | DNS does not point here yet, or port 80 is blocked (`curl -I http://your-domain/healthz` from outside should say `ok`), or a firewall/cloud security group blocks 80. Retry with `STAGING=1` while fixing |
| nginx restarts in a loop | It cannot find the certificate: run `bootstrap-ssl.sh` first. `docker compose logs nginx` says which file |
| `502 Bad Gateway` right after start | The API is still starting or migrating: `docker compose ps`, `docker compose logs migrate api` |
| `migrate` exits with an error | Read `docker compose logs migrate`. A failed migration leaves the stack stopped on purpose; fix the cause (disk full? wrong `POSTGRES_PASSWORD` after changing it on an existing volume?) and `docker compose up -d` again |
| Cannot stay signed in | You are on plain HTTP with `COOKIE_SECURE=true`, or `APP_URL`/`CORS_ORIGINS` do not match the URL you use |
| No e-mails arrive | `SMTP_*` wrong: check **Logs > Email log** for the error; check the worker is running (`docker compose ps worker`); check SPF/DKIM and your provider's sending limits |
| Postgres password change has no effect | The password is fixed when the volume is first created. Change it inside the database (`ALTER USER`) and in `.env` together, or restore into a fresh volume |
| Disk full | `docker system df`; `docker image prune -f`; old backups in `/var/backups/670biz`; container logs are capped, so look at the database and `app_storage` growth |
| Changed `NEXT_PUBLIC_*` or `DOMAIN` | Those are baked into the web image: `docker compose build web && docker compose up -d` |
| Web shows English only on `/pt` | Should not happen (it is tested); if it does after an edit, every layout/page must call `setRequestLocale(locale)` |

## Appendix A: environment variables

Set in `.env` (see `.env.example`, which documents every one). The compose file passes them to the containers.

| Variable | Required | Purpose |
|---|---|---|
| `DOMAIN` | yes | Public host name; nginx and TLS use it |
| `APP_URL`, `API_URL`, `CORS_ORIGINS` | yes | `https://<domain>` (API_URL equals APP_URL because nginx routes `/api`) |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | yes | Database credentials. Use URL-safe characters (the generator does) |
| `REDIS_PASSWORD` | yes | Redis password |
| `JWT_ACCESS_SECRET` | yes, 32+ chars | Signs access tokens |
| `ENCRYPTION_KEY` | yes, base64 of 32 bytes | Encrypts vault items and gateway credentials. **Irrecoverable; back it up** |
| `LICENSE_SIGNING_SECRET` | yes, 32+ chars | Signs license keys. Changing it invalidates issued keys |
| `COOKIE_SECURE` | yes in production | `true` |
| `COOKIE_DOMAIN` | no | Leave empty (host-only cookie) unless you share cookies across subdomains |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`, `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS` | for e-mail | Outgoing mail |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS`, `PASSWORD_HASH_ROUNDS` | no | Defaults 15m, 30, 12 |
| `THROTTLE_LIMIT`, `THROTTLE_TTL_SECONDS` | no | Global per-IP limit, default 120 per 60 s |
| `API_DOCS_ENABLED` | no | `false` in production |
| `DEFAULT_LOCALE`, `DEFAULT_TIMEZONE`, `DEFAULT_CURRENCY` | no | Defaults for the web app: `en`, `Asia/Dili`, `USD` (baked into the web image at build time) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`, `SEED_DEFAULT_PASSWORD` | bootstrap only | First administrator; the password is only needed while the account is created |
| `LOG_LEVEL` | no | `info` |

Not environment variables on purpose: payment-gateway credentials (per organization, in the app, stored encrypted).

## Appendix B: files in this repository that matter for deployment

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Production stack: nginx, web, api, worker, postgres, redis; `migrate` job; `bootstrap` and `ssl` profiles |
| `docker-compose.dev.yml` | Local development only: publishes Postgres and Redis on localhost |
| `apps/web/Dockerfile`, `apps/api/Dockerfile` | Multi-stage images (api targets: `migrate`, `api`, `worker`); non-root runtime users |
| `infra/nginx/` | Reverse proxy: TLS, HSTS, security headers, rate limits, www redirect |
| `infra/scripts/gen-env.sh` | Generates `.env` with fresh secrets |
| `infra/scripts/bootstrap-ssl.sh`, `renew-ssl.sh` | Certificate issuance and renewal |
| `infra/scripts/backup.sh`, `restore.sh` | Backups and restore drills |
| `infra/scripts/update.sh` | Backup, pull, build, migrate, restart, smoke test |
| `infra/scripts/smoke.sh` | Post-deploy checks |
| `infra/systemd/` | Timers for nightly backup and certificate renewal |
