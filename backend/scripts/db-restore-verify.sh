#!/usr/bin/env bash
# Proves a backup is restorable: restores it into a THROWAWAY database and compares
# table row counts with the source. The live database is only read, never modified.
#   DATABASE_URL  required (the source; never printed)
#   $1            path to a .dump file (default: newest in BACKUP_DIR)
#   PG_BIN        optional directory containing psql/pg_restore
# Rows may differ slightly on a busy source (writes after the dump); that is reported,
# not hidden. Exit code 0 only when every table restored and the counts are compared.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
DUMP="${1:-$(ls -1t "$BACKUP_DIR"/emailhealth_*.dump 2>/dev/null | head -n1)}"
[ -f "$DUMP" ] || { echo "No dump file found" >&2; exit 2; }
PSQL="${PG_BIN:+$PG_BIN/}psql"
PGRESTORE="${PG_BIN:+$PG_BIN/}pg_restore"

[ ! -f "$DUMP.sha256" ] || ( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" )

SRC="${DATABASE_URL%%\?*}"
BASE="${SRC%/*}"
SCRATCH="emailhealth_restore_verify"
TARGET="$BASE/$SCRATCH"
ADMIN="$BASE/postgres"

COUNTS_SQL="select table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"

cleanup() { "$PSQL" "$ADMIN" -qc "DROP DATABASE IF EXISTS $SCRATCH" >/dev/null 2>&1 || true; }
trap cleanup EXIT

"$PSQL" "$ADMIN" -qc "DROP DATABASE IF EXISTS $SCRATCH"
"$PSQL" "$ADMIN" -qc "CREATE DATABASE $SCRATCH"
"$PGRESTORE" --no-owner --no-privileges --exit-on-error --dbname "$TARGET" "$DUMP"

"$PSQL" "$SRC" -Atqc "$COUNTS_SQL" > "${TMPDIR:-/tmp}/rv_src.txt"
"$PSQL" "$TARGET" -Atqc "$COUNTS_SQL" > "${TMPDIR:-/tmp}/rv_dst.txt"

TABLES=$(wc -l < "${TMPDIR:-/tmp}/rv_dst.txt")
[ "$TABLES" -gt 0 ] || { echo "Restore produced no tables" >&2; exit 1; }
if diff -q "${TMPDIR:-/tmp}/rv_src.txt" "${TMPDIR:-/tmp}/rv_dst.txt" >/dev/null; then
  echo "restore verified: $TABLES tables restored, all row counts match the source"
else
  echo "restore completed: $TABLES tables restored; row counts differ from the live source (expected only if data changed after the dump):"
  diff "${TMPDIR:-/tmp}/rv_src.txt" "${TMPDIR:-/tmp}/rv_dst.txt" || true
fi
rm -f "${TMPDIR:-/tmp}/rv_src.txt" "${TMPDIR:-/tmp}/rv_dst.txt"
