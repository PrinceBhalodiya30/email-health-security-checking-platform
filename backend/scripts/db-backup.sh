#!/usr/bin/env bash
# PostgreSQL backup with retention.
#   DATABASE_URL           required (never printed)
#   BACKUP_DIR             default ./backups
#   BACKUP_RETENTION_DAYS  default 14 (older emailhealth_*.dump files are deleted)
#   PG_BIN                 optional directory containing pg_dump
# Produces a custom-format dump (restorable with pg_restore) and a .sha256 checksum.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
PGDUMP="${PG_BIN:+$PG_BIN/}pg_dump"

# libpq rejects Prisma-only URL parameters such as ?schema=public.
CONN="${DATABASE_URL%%\?*}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/emailhealth_${STAMP}.dump"

trap 'rm -f "$OUT"' ERR
"$PGDUMP" --format=custom --compress=6 --no-owner --no-privileges --file "$OUT" "$CONN"
# Refuse to keep an empty or unreadable dump.
[ -s "$OUT" ] || { echo "Backup is empty" >&2; rm -f "$OUT"; exit 1; }
( cd "$BACKUP_DIR" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256" )

find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'emailhealth_*.dump' -o -name 'emailhealth_*.dump.sha256' \) \
  -mtime +"$RETENTION_DAYS" -print -delete | sed 's/^/pruned: /'

echo "backup ok: $OUT ($(wc -c <"$OUT") bytes)"
