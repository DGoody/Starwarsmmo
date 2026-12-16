import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db';
import { CONTENT_DIR, loadContent } from '../src/content';

const db = createPool(process.env.TEST_DATABASE_URL!);
afterAll(() => db.end());

describe('content loader', () => {
  it('is idempotent', async () => {
    const count = async () =>
      (
        await db.query(
          `SELECT (SELECT count(*) FROM systems)::int s, (SELECT count(*) FROM hyperlanes)::int l, (SELECT count(*) FROM planets)::int p, (SELECT count(*) FROM locations)::int c`,
        )
      ).rows[0];
    const before = await count();
    const r = await loadContent(db);
    await loadContent(db);
    expect(await count()).toEqual(before);
    expect(r.planets).toBe(3);
    expect(before).toMatchObject({ p: 3 });
  });

  it('rejects invalid content with a clear error', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'content-'));
    const g = JSON.parse(await readFile(path.join(CONTENT_DIR, 'galaxy.json'), 'utf8'));
    g.lanes.push({ a: 'corellia', b: 'atlantis', seconds: 5 });
    await writeFile(path.join(dir, 'galaxy.json'), JSON.stringify(g));
    await expect(loadContent(db, dir)).rejects.toThrow(/unknown system atlantis/);
  });
});
