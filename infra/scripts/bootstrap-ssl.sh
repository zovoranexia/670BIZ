#!/usr/bin/env sh
# First-time TLS bootstrap for the nginx container.
#   1. creates a throwaway self-signed cert so nginx can start on :443
#   2. starts nginx
#   3. replaces it with a real Let's Encrypt certificate and reloads nginx
# Usage:  DOMAIN=670biz.example.com EMAIL=you@example.com sh infra/scripts/bootstrap-ssl.sh
set -eu
: "${DOMAIN:?set DOMAIN}"
: "${EMAIL:?set EMAIL}"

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
docker compose --profile ssl run --rm certbot certonly --webroot -w /var/www/certbot \
  -d "${DOMAIN}" --email "${EMAIL}" --agree-tos --no-eff-email

docker compose exec nginx nginx -s reload
echo "Done. Renew with a cron: docker compose --profile ssl run --rm certbot renew && docker compose exec nginx nginx -s reload"
