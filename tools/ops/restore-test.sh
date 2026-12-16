#!/usr/bin/env bash
# Proves a backup is restorable: restores it into a scratch database and runs the ledger invariants there.
# Backups that were never restored are not backups. Run this on a schedule too.
set -euo pipefail
dump="${1:?usage: restore-test.sh <dump-file>}"
admin="${ADMIN_DATABASE_URL:-postgres://swmmo:swmmo@localhost:5432/postgres}"
scratch="swmmo_restore_test_$$"
base="${admin%/*}"
psql "$admin" -qc "CREATE DATABASE $scratch"
trap 'psql "$admin" -qc "DROP DATABASE IF EXISTS $scratch" >/dev/null' EXIT
pg_restore --no-owner --dbname "$base/$scratch" "$dump"
DATABASE_URL="$base/$scratch" npx tsx "$(dirname "$0")/../src/verify-ledger.ts"
echo "restore OK: $dump"
