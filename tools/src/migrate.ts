import { migrate } from '@swmmo/server';
import { pool } from './env';
const db = pool();
console.log('applied:', await migrate(db));
await db.end();
