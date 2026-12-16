import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db';
import { CONTENT_DIR, loadContent, readGalaxyContent, type GalaxyContent } from '../src/content';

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
    expect(r.pruned).toBe(0);
    expect(r.planets).toBeGreaterThan(50);
    expect(before.p).toBe(r.planets);
  });

  it('prunes content that was removed from the files', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'content-'));
    const g = JSON.parse(await readFile(path.join(CONTENT_DIR, 'galaxy.json'), 'utf8'));
    g.planets = g.planets.filter((p: { slug: string }) => p.slug !== 'senna');
    await writeFile(path.join(dir, 'galaxy.json'), JSON.stringify(g));
    expect((await loadContent(db, dir)).pruned).toBe(1);
    expect(
      (await db.query(`SELECT count(*)::int n FROM planets WHERE slug='senna'`)).rows[0].n,
    ).toBe(0);
    await loadContent(db); // restore
    expect(
      (await db.query(`SELECT count(*)::int n FROM planets WHERE slug='senna'`)).rows[0].n,
    ).toBe(1);
  });

  it('rejects invalid content with a clear error', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'content-'));
    const g = JSON.parse(await readFile(path.join(CONTENT_DIR, 'galaxy.json'), 'utf8'));
    g.lanes.push({ a: 'corellia', b: 'atlantis', seconds: 5 });
    await writeFile(path.join(dir, 'galaxy.json'), JSON.stringify(g));
    await expect(loadContent(db, dir)).rejects.toThrow(/unknown system atlantis/);
  });
});

describe('lore integrity of content/galaxy.json', () => {
  const load = () => readGalaxyContent();
  const planet = (g: GalaxyContent, slug: string) => g.planets.find((p) => p.slug === slug)!;

  it("keeps moons in the same system as their planet (Nar Shaddaa orbits Nal Hutta in Y'Toub)", async () => {
    const g = await load();
    expect(planet(g, 'nar-shaddaa')).toMatchObject({ system: 'ytoub', parent: 'nal-hutta' });
    expect(planet(g, 'nal-hutta')).toMatchObject({ system: 'ytoub' });
    expect(planet(g, 'yavin-4')).toMatchObject({ system: 'yavin', parent: 'yavin-prime' });
    expect(planet(g, 'forest-moon-of-endor')).toMatchObject({ system: 'endor', parent: 'endor' });
    expect(planet(g, 'tatooine')).toMatchObject({ system: 'tatoo' });
    expect(planet(g, 'corellia').system).toBe('corellia');
    expect(['talus', 'tralus', 'selonia', 'drall'].map((s) => planet(g, s).system)).toEqual(
      Array(4).fill('corellia'),
    );
  });

  it('places systems in the right regions and grid cells', async () => {
    const g = await load();
    const sys = (slug: string) => g.systems.find((s) => s.slug === slug)!;
    expect(sys('coruscant')).toMatchObject({ region: 'Core Worlds', grid: 'L-9' });
    expect(sys('tatoo')).toMatchObject({
      region: 'Outer Rim',
      grid: 'R-16',
      sector: 'Arkanis sector',
    });
    expect(sys('ytoub')).toMatchObject({ grid: 'S-12' });
    expect(sys('hoth').sector).toBe('Anoat sector');
    for (const s of g.systems) {
      expect(s.grid, s.slug).toMatch(/^[A-Z]-\d{1,2}$/);
      expect(s.region, s.slug).toBeTruthy();
    }
  });

  it('positions systems by their grid cell (letter = column, number = row)', async () => {
    const g = await load();
    const cell = (s: GalaxyContent['systems'][number]) => ({
      col: s.grid!.charCodeAt(0) - 65,
      row: Number(s.grid!.split('-')[1]),
    });
    for (const s of g.systems) {
      const { col, row } = cell(s);
      expect(Math.abs(s.x - (col * 90 + 45)), s.slug).toBeLessThanOrEqual(45);
      expect(Math.abs(s.y - ((row - 1) * 72 + 36)), s.slug).toBeLessThanOrEqual(45);
    }
  });

  it('only playable planets have locations, and every playable planet has a spaceport', async () => {
    const g = await load();
    const playable = g.planets.filter((p) => p.playable);
    expect(playable.map((p) => p.slug).sort()).toEqual(
      [
        'alderaan',
        'coruscant',
        'corellia',
        'geonosis',
        'kashyyyk',
        'kessel',
        'kuat',
        'mon-cala',
        'nal-hutta',
        'nar-shaddaa',
        'ord-mantell',
        'tatooine',
        'yavin-4',
      ].sort(),
    );
    for (const p of g.planets)
      expect(Boolean(p.locations?.length), p.slug).toBe(Boolean(p.playable));
    for (const p of playable) expect(p.locations!.some((l) => l.kind === 'spaceport')).toBe(true);
  });

  it('every lane has a documented route or is explicitly flagged as inferred', async () => {
    const g = await load();
    for (const l of g.lanes)
      expect(Boolean(l.route) !== Boolean(l.inferred), `${l.a}-${l.b}`).toBe(true);
    expect(g.lanes.filter((l) => l.route).length).toBeGreaterThan(10);
  });
});
