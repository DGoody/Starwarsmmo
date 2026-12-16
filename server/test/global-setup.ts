import { createPool } from '../src/db';
import { migrate } from '../src/migrate';
import { loadContent } from '../src/content';

export default async function setup() {
  const db = createPool(
    process.env.TEST_DATABASE_URL ?? 'postgres://swmmo:swmmo@localhost:5432/swmmo_test',
  );
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await loadContent(db);
  await db.end();
}
