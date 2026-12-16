// Dry-run migration report: what would change in item/ship/balance definitions if /content were loaded now.
import { planDefs, readDefs } from '@swmmo/server';
import { pool } from './env';
const db = pool();
const raw = await readDefs();
const changes = [
  ...(await planDefs(db, 'item', raw.items)),
  ...(await planDefs(db, 'ship', raw.ships)),
  ...(await planDefs(db, 'balance', raw.balance)),
  ...(await planDefs(db, 'contract', raw.contracts)),
];
const interesting = changes.filter((c) => c.action !== 'unchanged');
if (interesting.length === 0) console.log('no definition changes');
for (const c of interesting)
  console.log(
    `${c.action.padEnd(7)} ${c.kind}/${c.id}  v${c.fromVersion ?? '-'} -> v${c.toVersion ?? '-'}`,
  );
await db.end();
