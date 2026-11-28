#!/usr/bin/env sh
# Creates a production .env from .env.example with freshly generated secrets.
#
#   DOMAIN=670biz.example.com ADMIN_EMAIL=you@example.com sh infra/scripts/gen-env.sh
#
# - refuses to overwrite an existing .env
# - writes the file with mode 600
# - never prints a secret; read them from .env on the server
# After the first bootstrap, delete SEED_DEFAULT_PASSWORD from .env (it is only used to create
# the first administrator) and keep an offline copy of the whole file: without ENCRYPTION_KEY the
# encrypted data (vault items, gateway credentials) cannot be decrypted after a restore.
set -eu

: "${DOMAIN:?set DOMAIN, e.g. DOMAIN=670biz.example.com}"
: "${ADMIN_EMAIL:?set ADMIN_EMAIL, the real address of the platform administrator}"
cd "$(dirname "$0")/../.."

if [ -e .env ]; then
  echo ".env already exists; refusing to overwrite it. Move it away first." >&2
  exit 1
fi
command -v openssl >/dev/null 2>&1 || { echo "openssl is required" >&2; exit 1; }

hex()  { openssl rand -hex "$1"; }
b64()  { openssl rand -base64 "$1" | tr -d '\n'; }
# Letters and digits only (safe in URLs and shells) plus a fixed complexity suffix.
pass() { printf '%s-Aa1!' "$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | cut -c1-20)"; }

PG_PASS="$(hex 24)"
REDIS_PASS="$(hex 24)"

cp .env.example .env
chmod 600 .env

set_var() {
  # set_var KEY VALUE: replaces the whole "KEY=..." line (inline comments are dropped).
  key="$1"; value="$2"
  if grep -q "^${key}=" .env; then
    tmp="$(mktemp)"
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' .env > "$tmp"
    cat "$tmp" > .env
    rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

set_var NODE_ENV production
set_var DOMAIN "$DOMAIN"
set_var APP_URL "https://${DOMAIN}"
set_var API_URL "https://${DOMAIN}"
set_var CORS_ORIGINS "https://${DOMAIN}"
set_var COOKIE_SECURE true
set_var API_DOCS_ENABLED false

set_var POSTGRES_USER biz670
set_var POSTGRES_PASSWORD "$PG_PASS"
set_var POSTGRES_DB biz670
set_var POSTGRES_HOST postgres
set_var POSTGRES_PORT 5432
set_var DATABASE_URL "postgresql://biz670:${PG_PASS}@postgres:5432/biz670?schema=public"
set_var REDIS_HOST redis
set_var REDIS_PASSWORD "$REDIS_PASS"
set_var REDIS_URL "redis://:${REDIS_PASS}@redis:6379"

set_var JWT_ACCESS_SECRET "$(b64 48)"
set_var ENCRYPTION_KEY "$(b64 32)"
set_var LICENSE_SIGNING_SECRET "$(b64 48)"

set_var MAIL_FROM_ADDRESS "no-reply@${DOMAIN}"
set_var SEED_ADMIN_EMAIL "$ADMIN_EMAIL"
set_var SEED_ADMIN_NAME "Platform Administrator"
set_var SEED_DEFAULT_PASSWORD "$(pass)"
set_var SEED_DEMO_DATA false
set_var EMBED_WORKERS false
set_var ALLOW_PRIVATE_WEBHOOK_TARGETS false

echo "Wrote $(pwd)/.env (mode 600)."
echo "Still to fill in by hand: SMTP_* (outgoing e-mail), and Stripe/PayPal keys if you take card payments."
echo "Back this file up somewhere offline: the ENCRYPTION_KEY inside it cannot be recovered."
