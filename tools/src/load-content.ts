import { loadContent, loadDefs } from '@swmmo/server';
import { pool } from './env';
const db = pool();
console.log('loaded:', await loadContent(db));
const defs = await loadDefs(db);
console.log('defs:', defs.items.size, 'items,', defs.ships.size, 'ship classes');
await db.end();
