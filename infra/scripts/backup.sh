#!/usr/bin/env sh
# Backs up the PostgreSQL database and the uploaded-files volume.
#
#   sh infra/scripts/backup.sh
#
# Output (BACKUP_DIR, default /var/backups/670biz), one set per run:
#   db-YYYYmmdd-HHMMSSZ.dump       pg_dump custom format (restorable with pg_restore, verified after writing)
#   files-YYYYmmdd-HHMMSSZ.tar.gz  the app_storage volume (release files, generated PDFs, local uploads)
#   *.sha256                       checksums
#
# Environment:
#   BACKUP_DIR   target directory                   (default /var/backups/670biz)
#   KEEP_DAYS    delete sets older than this        (default 14)
#   COMPOSE      compose command                    (default "docker compose")
#   BACKUP_HOOK  optional command run after success with the set's file paths appended,
#                e.g. 'rclone copy --' or 'rsync -a' + remote; failures make the script exit non-zero
#
# NOT included on purpose: the .env file (it holds ENCRYPTION_KEY). Keep an offline copy of it,
# stored separately from the backups; a database backup without that key cannot decrypt vault
# items or gateway credentials.
set -eu
cd "$(dirname "$0")/../.."

BACKUP_DIR="${BACKUP_DIR:-/var/backups/670biz}"
KEEP_DAYS="${KEEP_DAYS:-14}"
COMPOSE="${COMPOSE:-docker compose}"
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"

umask 077
mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/db-$STAMP.dump"
FILES_FILE="$BACKUP_DIR/files-$STAMP.tar.gz"

echo "==> database -> $DB_FILE"
# -T: no TTY (works from cron/systemd). The credentials come from the container's own environment.
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --compress=6' > "$DB_FILE.partial"
mv "$DB_FILE.partial" "$DB_FILE"

echo "==> verifying the dump is readable"
if ! $COMPOSE exec -T postgres pg_restore --list < "$DB_FILE" > /dev/null; then
  echo "backup verification failed: $DB_FILE is not a valid dump" >&2
  rm -f "$DB_FILE"
  exit 1
fi

echo "==> files -> $FILES_FILE"
# Volume name = <compose project>_app_storage; a throwaway alpine container tars it read-only.
PROJECT="$($COMPOSE config --format json 2>/dev/null | sed -n 's/.*"name": *"\([^"]*\)".*/\1/p' | head -n 1)"
PROJECT="${PROJECT:-670biz}"
if docker volume inspect "${PROJECT}_app_storage" > /dev/null 2>&1; then
  docker run --rm -v "${PROJECT}_app_storage:/data:ro" alpine:3 tar -C /data -czf - . > "$FILES_FILE.partial"
  mv "$FILES_FILE.partial" "$FILES_FILE"
else
  echo "   (no app_storage volume found, skipping files)"
  FILES_FILE=""
fi

for f in "$DB_FILE" ${FILES_FILE:+"$FILES_FILE"}; do
  ( cd "$BACKUP_DIR" && sha256sum "$(basename "$f")" > "$(basename "$f").sha256" )
done

echo "==> pruning sets older than ${KEEP_DAYS} days"
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*' -o -name 'files-*' \) -mtime "+${KEEP_DAYS}" -print -delete

if [ -n "${BACKUP_HOOK:-}" ]; then
  echo "==> running BACKUP_HOOK"
  # shellcheck disable=SC2086
  $BACKUP_HOOK "$DB_FILE" "$DB_FILE.sha256" ${FILES_FILE:+"$FILES_FILE" "$FILES_FILE.sha256"}
fi

SIZE="$(du -h "$DB_FILE" | cut -f1)"
echo "Backup complete: $DB_FILE ($SIZE)"
