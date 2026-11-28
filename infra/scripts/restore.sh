#!/usr/bin/env sh
# Restores a database dump (and optionally the files archive) made by backup.sh.
#
#   Restore drill into a scratch database (touches nothing live):
#     TARGET_DB=biz670_drill sh infra/scripts/restore.sh /var/backups/670biz/db-....dump
#
#   Real restore over the live database (stops api/worker/web first, asks you to confirm):
#     sh infra/scripts/restore.sh /var/backups/670biz/db-....dump [/var/backups/670biz/files-....tar.gz]
#
# Environment:
#   TARGET_DB   database to restore into. If it is not the live database it is dropped and recreated
#               without stopping anything. Default: the live database (POSTGRES_DB).
#   ASSUME_YES  set to 1 to skip the confirmation (for automation / drills)
#   COMPOSE     compose command (default "docker compose")
set -eu
cd "$(dirname "$0")/../.."

DUMP="${1:?usage: restore.sh <db-dump-file> [files-archive]}"
FILES="${2:-}"
COMPOSE="${COMPOSE:-docker compose}"
[ -f "$DUMP" ] || { echo "no such file: $DUMP" >&2; exit 1; }

# Checksum, when a .sha256 sits next to the file.
if [ -f "$DUMP.sha256" ]; then
  ( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" ) || { echo "checksum mismatch, refusing to restore" >&2; exit 1; }
fi

LIVE_DB="$($COMPOSE exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')"
TARGET_DB="${TARGET_DB:-$LIVE_DB}"
IS_LIVE=0
[ "$TARGET_DB" = "$LIVE_DB" ] && IS_LIVE=1

if [ "$IS_LIVE" = 1 ]; then
  echo "This REPLACES the live database '$LIVE_DB' with $DUMP."
  echo "The application is stopped while it runs. Take a fresh backup first if you are unsure."
else
  echo "Restoring $DUMP into scratch database '$TARGET_DB' (the live database is not touched)."
fi
if [ "${ASSUME_YES:-0}" != 1 ]; then
  printf 'Type "yes" to continue: '
  read -r answer
  [ "$answer" = "yes" ] || { echo "aborted"; exit 1; }
fi

if [ "$IS_LIVE" = 1 ]; then
  echo "==> stopping web, api, worker"
  $COMPOSE stop web api worker
fi

echo "==> recreating database $TARGET_DB"
$COMPOSE exec -T postgres sh -c "psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c 'DROP DATABASE IF EXISTS \"$TARGET_DB\" WITH (FORCE)' -c 'CREATE DATABASE \"$TARGET_DB\"'"

echo "==> restoring (this can take a while)"
$COMPOSE exec -T postgres sh -c "pg_restore -U \"\$POSTGRES_USER\" -d \"$TARGET_DB\" --no-owner --exit-on-error" < "$DUMP"

echo "==> sanity check"
$COMPOSE exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"$TARGET_DB\" -tAc \"select 'organizations=' || count(*) from \\\"Organization\\\"\" -c \"select 'journal lines=' || count(*) from \\\"JournalLine\\\"\""

if [ "$IS_LIVE" = 1 ]; then
  if [ -n "$FILES" ]; then
    [ -f "$FILES" ] || { echo "no such file: $FILES" >&2; exit 1; }
    PROJECT="$($COMPOSE config --format json 2>/dev/null | sed -n 's/.*"name": *"\([^"]*\)".*/\1/p' | head -n 1)"
    PROJECT="${PROJECT:-670biz}"
    echo "==> restoring files into ${PROJECT}_app_storage"
    docker run --rm -v "${PROJECT}_app_storage:/data" -v "$(cd "$(dirname "$FILES")" && pwd):/in:ro" alpine:3 \
      sh -c "rm -rf /data/* /data/.[!.]* 2>/dev/null; tar -C /data -xzf /in/$(basename "$FILES")"
  fi
  echo "==> starting api, worker, web (the migrate step re-applies any newer migrations)"
  $COMPOSE up -d api worker web
fi
echo "Restore finished."
