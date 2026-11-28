#!/usr/bin/env sh
# Deploys the latest code on the server: backup, pull, rebuild, migrate, restart, smoke test.
#
#   sh infra/scripts/update.sh [git-ref]        # default: fast-forward the current branch
#
# Migrations are forward-only. If an update must be undone after the migrate step ran, the supported
# rollback is: check out the previous version and restore the backup made at the start of this script
# (see docs/DEPLOYMENT.md, "Rollback").
set -eu
cd "$(dirname "$0")/../.."
COMPOSE="${COMPOSE:-docker compose}"
REF="${1:-}"

echo "==> current version: $(git rev-parse --short HEAD) ($(git rev-parse --abbrev-ref HEAD))"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "The working tree has local changes; refusing to update. Commit, stash or discard them first." >&2
  exit 1
fi

echo "==> pre-update backup"
sh infra/scripts/backup.sh

echo "==> fetching"
git fetch --tags --prune origin
if [ -n "$REF" ]; then git checkout --detach "$REF"; else git pull --ff-only; fi
echo "==> new version: $(git rev-parse --short HEAD)"

echo "==> building images"
$COMPOSE build --pull

echo "==> applying migrations and restarting"
# `up -d` re-runs the one-shot migrate service first (api/worker depend on it), then recreates changed services.
$COMPOSE up -d --remove-orphans

echo "==> syncing roles, permissions and currencies (idempotent; never touches existing users or data)"
# Needs SEED_ADMIN_EMAIL in .env. SEED_DEFAULT_PASSWORD is only used if the administrator does not exist yet.
$COMPOSE --profile bootstrap run --rm bootstrap

echo "==> waiting for the API to become healthy"
i=0
until [ "$($COMPOSE ps --format '{{.Health}}' api 2>/dev/null | head -n 1)" = "healthy" ]; do
  i=$((i + 1))
  if [ "$i" -gt 40 ]; then
    echo "API did not become healthy in time. Inspect: $COMPOSE logs --tail=100 api migrate" >&2
    exit 1
  fi
  sleep 3
done

echo "==> smoke test"
BASE_URL="$(grep -E '^APP_URL=' .env | cut -d= -f2-)" sh infra/scripts/smoke.sh

echo "Update complete: $(git rev-parse --short HEAD)"
