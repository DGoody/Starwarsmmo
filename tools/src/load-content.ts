import { loadContent } from '@swmmo/server';
import { pool } from './env';
const db = pool();
console.log('loaded:', await loadContent(db));
await db.end();
