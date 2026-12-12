#!/usr/bin/env bash
# Weekly copy of the database, on top of Supabase's point-in-time recovery (LLD resilience table).
# Writes a compressed custom-format dump that pg_restore can read, and keeps the newest KEEP copies.
#
#   BACKUP_DATABASE_URL=postgres://... BACKUP_DIR=/var/backups/ai-tutor ops/backup/backup-db.sh
#
# pg_dump needs one session for the whole dump, so BACKUP_DATABASE_URL is Supabase's direct
# connection string (Connect, Direct connection) or its session pooler on port 5432, not the
# transaction pooler on port 6543 that the API's DATABASE_URL uses.
#
# Run it weekly from a machine you control (cron: 0 22 * * 0 is Monday 03:30 IST). The dump holds
# learners' personal data: keep BACKUP_DIR encrypted and private, and keep at most KEEP weeks so that
# deleted accounts age out of backups too.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?set BACKUP_DATABASE_URL to the Supabase direct connection string}"
case "$BACKUP_DATABASE_URL" in
  *:6543/* | *:6543)
    echo "BACKUP_DATABASE_URL points at the transaction pooler (port 6543); use the direct connection or the session pooler (port 5432)" >&2
    exit 2
    ;;
esac
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP="${KEEP:-4}"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
stamp="$(date -u +%Y-%m-%dT%H%MZ)"
out="$BACKUP_DIR/ai-tutor-$stamp.dump"

pg_dump --format=custom --compress=9 --no-owner --no-privileges --file="$out.partial" "$BACKUP_DATABASE_URL"
mv "$out.partial" "$out"
chmod 600 "$out"
echo "wrote $out ($(du -h "$out" | cut -f1))"

# Keep the newest KEEP dumps.
ls -1t "$BACKUP_DIR"/ai-tutor-*.dump 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "removed $old"
done
