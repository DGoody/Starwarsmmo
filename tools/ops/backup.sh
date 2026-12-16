#!/usr/bin/env bash
# Logical backup of the game database (custom format, compressed). Run from cron, e.g. every 6 hours:
#   0 */6 * * * DATABASE_URL=postgres://... /srv/swmmo/tools/ops/backup.sh /var/backups/swmmo
# Keeps the newest 28 dumps. Point-in-time recovery additionally needs WAL archiving (see docs/OPS.md).
set -euo pipefail
dest="${1:?usage: backup.sh <dest-dir>}"
url="${DATABASE_URL:-postgres://swmmo:swmmo@localhost:5432/swmmo}"
mkdir -p "$dest"
file="$dest/swmmo-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --no-owner --dbname "$url" --file "$file"
pg_restore --list "$file" > /dev/null   # fail loudly if the archive is unreadable
ls -1t "$dest"/swmmo-*.dump | tail -n +29 | xargs -r rm --
echo "$file"
