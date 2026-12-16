import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '../src/db';
import { getDefVersion, hashDef, planDefs, syncDefs } from '../src/versions';

const db = createPool(process.env.TEST_DATABASE_URL!);
afterAll(() => db.end());
beforeEach(async () => {
  await db.query(`DELETE FROM content_versions WHERE kind='test'`);
});

describe('content versioning', () => {
  it('hash is stable under key order', () => {
    expect(hashDef({ id: 'a', x: 1, y: { b: 1, a: 2 } })).toBe(
      hashDef({ y: { a: 2, b: 1 }, x: 1, id: 'a' }),
    );
  });

  it('is idempotent and bumps the version only when content changes', async () => {
    const v1 = await syncDefs(db, 'test', [{ id: 'blaster', damage: 10 }]);
    expect(v1.get('blaster')).toBe(1);
    expect((await syncDefs(db, 'test', [{ id: 'blaster', damage: 10 }])).get('blaster')).toBe(1);
    expect((await syncDefs(db, 'test', [{ id: 'blaster', damage: 12 }])).get('blaster')).toBe(2);
  });

  it('keeps old versions resolvable so existing instances keep working', async () => {
    await syncDefs(db, 'test', [{ id: 'blaster', damage: 10 }]);
    await syncDefs(db, 'test', [{ id: 'blaster', damage: 12 }]);
    expect(await getDefVersion(db, 'test', 'blaster', 1)).toMatchObject({ damage: 10 });
    expect(await getDefVersion(db, 'test', 'blaster', 2)).toMatchObject({ damage: 12 });
  });

  it('retires removed definitions explicitly without deleting them, and can revive them', async () => {
    await syncDefs(db, 'test', [{ id: 'a' }, { id: 'b' }]);
    const live = await syncDefs(db, 'test', [{ id: 'a' }]);
    expect([...live.keys()]).toEqual(['a']);
    expect(await getDefVersion(db, 'test', 'b', 1)).toMatchObject({ id: 'b' });
    expect([...(await syncDefs(db, 'test', [{ id: 'a' }, { id: 'b' }])).keys()].sort()).toEqual([
      'a',
      'b',
    ]);
  });

  it('dry-run reports changes without writing', async () => {
    await syncDefs(db, 'test', [{ id: 'a', n: 1 }]);
    const plan = await planDefs(db, 'test', [{ id: 'a', n: 2 }, { id: 'c' }]);
    expect(plan.map((c) => `${c.id}:${c.action}`).sort()).toEqual(['a:update', 'c:add']);
    expect((await syncDefs(db, 'test', [{ id: 'a', n: 1 }])).get('a')).toBe(1); // nothing was written
  });
});
