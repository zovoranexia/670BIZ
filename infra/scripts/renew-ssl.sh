#!/usr/bin/env sh
# Renews the Let's Encrypt certificate when it is within 30 days of expiry and reloads nginx.
# Safe to run daily from cron or the systemd timer in infra/systemd/.
#   sh infra/scripts/renew-ssl.sh
set -eu
cd "$(dirname "$0")/../.."
COMPOSE="${COMPOSE:-docker compose}"

$COMPOSE --profile ssl run --rm certbot renew --webroot -w /var/www/certbot --quiet
$COMPOSE exec -T nginx nginx -s reload
echo "certificate check complete"
