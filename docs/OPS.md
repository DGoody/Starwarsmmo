# Operations (plan 2A.20)

## Backups

- `tools/ops/backup.sh <dir>` — compressed logical dump, verified readable, keeps the newest 28. Cron it every 6 hours.
- `tools/ops/restore-test.sh <dump>` — restores into a scratch database and runs the ledger invariants there.
  **Run it after every backup job (or at least daily).** A backup that was never restored is not a backup.

## Point-in-time recovery

Logical dumps cover "restore last night". For "restore to 14:32 before the bad deploy", enable WAL archiving in
`postgresql.conf`, take a periodic base backup, and replay WAL to a target time:

```conf
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /var/lib/postgresql/wal_archive/%f && cp %p /var/lib/postgresql/wal_archive/%f'
```

```bash
pg_basebackup -D /var/backups/swmmo/base-$(date -u +%F) -Ft -z -P
# recovery: restore the base backup, then in postgresql.conf
#   restore_command = 'cp /var/lib/postgresql/wal_archive/%f %p'
#   recovery_target_time = '2026-01-01 14:32:00+00'
# and `touch recovery.signal` before starting the server.
```

Ship `wal_archive/` and base backups off the VPS (object storage). Rehearse a recovery before launch.

## Ledger reconciliation

A daily job (`ledger.reconcile`, unique per UTC day) recomputes every balance from the ledger and compares it
with the cached balances. Drift writes a row to `system_alerts` and logs `LEDGER RECONCILIATION FAILED`.
Wire an alert on new `system_alerts` rows. Rollbacks are always compensating ledger entries, never deleted history.
Manual run against a live DB: `npm run ledger:verify`.

## Health, maintenance, migrations

- `GET /api/health` — DB reachability plus job-queue depth, overdue count, failed count and oldest-overdue lag.
- `MAINTENANCE=1` — commands return 503; reads and health stay up (use during migrations).
- Migrations are versioned SQL files applied under an advisory lock; deploy to a staging copy of a production
  backup first. Content changes: `tools` dry-run (`npm run content:plan`) lists what would change.
