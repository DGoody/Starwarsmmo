// Drops everything in the dev database and rebuilds it. Refuses to run in production.
import { loadContent, loadDefs, migrate } from '@swmmo/server';
import { pool } from './env';
if (process.env.NODE_ENV === 'production')
  throw new Error('refusing to reset a production database');
const db = pool();
await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
console.log('applied:', await migrate(db));
console.log('loaded:', await loadContent(db));
await loadDefs(db);
await db.end();
