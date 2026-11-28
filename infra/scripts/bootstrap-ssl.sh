#!/usr/bin/env sh
# First-time TLS bootstrap for the nginx container.
#   1. creates a throwaway self-signed cert so nginx can start on :443
#   2. starts nginx
#   3. replaces it with a real Let's Encrypt certificate and reloads nginx
# Usage:  EMAIL=you@example.com sh infra/scripts/bootstrap-ssl.sh      (DOMAIN is read from .env, or pass DOMAIN=...)
#         add INCLUDE_WWW=1 to also cover www.<domain> (its DNS record must exist and point at this server)
# Prerequisite: DNS for DOMAIN already points at this server and ports 80/443 are open.
# Optional: STAGING=1 uses the Let's Encrypt staging CA (untrusted cert, but no rate limits: use it for a dry run).
set -eu
cd "$(dirname "$0")/../.."
# DOMAIN defaults to the one in .env (read with grep: .env is not guaranteed to be valid shell).
[ -z "${DOMAIN:-}" ] && [ -f .env ] && DOMAIN="$(grep -E '^DOMAIN=' .env | head -n 1 | cut -d= -f2-)"
: "${DOMAIN:?set DOMAIN (or put DOMAIN=... in .env)}"
: "${EMAIL:?set EMAIL, the address Let's Encrypt contacts about expiry}"
DOMAINS="-d ${DOMAIN}"
[ "${INCLUDE_WWW:-0}" = 1 ] && DOMAINS="${DOMAINS} -d www.${DOMAIN}"
STAGING_FLAG=""
[ "${STAGING:-0}" = 1 ] && STAGING_FLAG="--staging"

CERT_DIR="/etc/letsencrypt/live/${DOMAIN}"

echo "==> placeholder certificate for ${DOMAIN}"
docker compose --profile ssl run --rm --entrypoint sh certbot -c \
  "mkdir -p ${CERT_DIR} && openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
   -keyout ${CERT_DIR}/privkey.pem -out ${CERT_DIR}/fullchain.pem -subj /CN=${DOMAIN}"

echo "==> starting nginx"
docker compose up -d nginx

echo "==> replacing placeholder with a Let's Encrypt certificate"
docker compose --profile ssl run --rm --entrypoint sh certbot -c \
  "rm -rf /etc/letsencrypt/live/${DOMAIN} /etc/letsencrypt/archive/${DOMAIN} /etc/letsencrypt/renewal/${DOMAIN}.conf"
# shellcheck disable=SC2086
docker compose --profile ssl run --rm certbot certonly --webroot -w /var/www/certbot \
  ${DOMAINS} --cert-name "${DOMAIN}" ${STAGING_FLAG} --email "${EMAIL}" --agree-tos --no-eff-email --non-interactive

docker compose exec nginx nginx -s reload
echo "Done. Renewal is automatic once you enable the timer in infra/systemd/ (or run infra/scripts/renew-ssl.sh from cron)."
