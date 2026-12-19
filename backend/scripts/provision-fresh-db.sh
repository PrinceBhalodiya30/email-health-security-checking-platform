#!/usr/bin/env bash
# Provision an EMPTY PostgreSQL database from the repo (audit P0-1).
#
#   DATABASE_URL=postgresql://user:pass@host:5432/dbname ./scripts/provision-fresh-db.sh
#
# Steps: (1) refuse if the target already has tables, (2) load the base schema
# + plan seed from Email_Health_Security_Platform.sql, (3) prisma migrate
# deploy (the 43+ incremental migrations), (4) verify plans/triggers/indexes.
# NEVER run against a populated database: the guard in step 1 enforces this.
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the EMPTY target database}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_SQL="${BASE_SQL:-$HERE/../../Email_Health_Security_Platform.sql}"
command -v psql >/dev/null || { echo "psql is required" >&2; exit 1; }
[ -f "$BASE_SQL" ] || { echo "Base SQL not found: $BASE_SQL" >&2; exit 1; }

# psql does not accept Prisma's ?schema= suffix.
PSQL_URL="${DATABASE_URL%%\?*}"

TABLES=$(psql "$PSQL_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
if [ "$TABLES" != "0" ]; then
  echo "Refusing: target database already has $TABLES public tables. This script is for EMPTY databases only." >&2
  exit 1
fi

echo "1/4 Loading base schema and plan seed"
psql "$PSQL_URL" -v ON_ERROR_STOP=1 --single-transaction -q -f "$BASE_SQL"

echo "2/4 Applying Prisma migrations"
(cd "$HERE/.." && node node_modules/prisma/build/index.js migrate deploy)

echo "3/4 Checking migration status"
(cd "$HERE/.." && node node_modules/prisma/build/index.js migrate status)

echo "4/4 Verifying provisioning"
(cd "$HERE/.." && node scripts/verify-db-provisioning.js)
