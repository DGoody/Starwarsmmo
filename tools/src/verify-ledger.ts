// Checks ledger invariants against a live database. Exit code 1 on any violation.
import { verifyLedger } from '@swmmo/server';
import { pool } from './env';
const db = pool();
const report = await verifyLedger(db);
console.log(report.ok ? 'ledger OK' : `ledger BROKEN:\n${report.problems.join('\n')}`);
await db.end();
process.exit(report.ok ? 0 : 1);
