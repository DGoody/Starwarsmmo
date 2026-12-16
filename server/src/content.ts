import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { SECURITY_LEVELS } from '@swmmo/shared';
import { withTx, type Db } from './db';

export const CONTENT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../content');

const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const galaxySchema = z
  .object({
    systems: z.array(
      z.object({
        slug,
        name: z.string().min(1),
        x: z.number().int(),
        y: z.number().int(),
        region: z.string().min(1).optional(),
        sector: z.string().min(1).optional(),
        security: z.enum(SECURITY_LEVELS).default('regulated'),
        grid: z
          .string()
          .regex(/^[A-Z]-\d{1,2}$/)
          .optional(),
      }),
    ),
    lanes: z.array(
      z.object({
        a: slug,
        b: slug,
        seconds: z.number().int().positive(),
        route: z.string().min(1).optional(),
        inferred: z.boolean().optional(),
      }),
    ),
    planets: z.array(
      z.object({
        slug,
        system: slug,
        name: z.string().min(1),
        kind: z.string().min(1),
        description: z.string().default(''),
        parent: slug.optional(), // moon of this planet (same system)
        playable: z.boolean().optional(),
        locations: z
          .array(
            z.object({
              slug,
              kind: z.string().min(1),
              name: z.string().min(1),
              description: z.string().default(''),
            }),
          )
          .optional(),
      }),
    ),
  })
  .superRefine((g, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
    const dupes = (label: string, keys: string[]) => {
      const seen = new Set<string>();
      for (const k of keys) {
        if (seen.has(k)) bad(`duplicate ${label}: ${k}`);
        seen.add(k);
      }
    };
    dupes(
      'system',
      g.systems.map((s) => s.slug),
    );
    dupes(
      'planet',
      g.planets.map((p) => p.slug),
    );
    dupes(
      'lane',
      g.lanes.map((l) => [l.a, l.b].sort().join('~')),
    );
    const systems = new Set(g.systems.map((s) => s.slug));
    for (const l of g.lanes) {
      for (const end of [l.a, l.b])
        if (!systems.has(end)) bad(`lane references unknown system ${end}`);
      if (l.a === l.b) bad(`lane ${l.a} loops to itself`);
    }
    const bySlug = new Map(g.planets.map((p) => [p.slug, p]));
    for (const p of g.planets) {
      if (!systems.has(p.system)) bad(`planet ${p.slug} references unknown system ${p.system}`);
      if (p.parent) {
        const parent = bySlug.get(p.parent);
        if (!parent) bad(`planet ${p.slug} has unknown parent ${p.parent}`);
        else if (parent.system !== p.system)
          bad(`moon ${p.slug} must be in the same system as ${p.parent}`);
        else if (parent.parent) bad(`moon ${p.slug}: nested moons are not supported`);
      }
      const locs = p.locations ?? [];
      if (p.playable && !locs.some((l) => l.kind === 'spaceport'))
        bad(`playable planet ${p.slug} needs a spaceport location`);
      if (!p.playable && locs.length > 0) bad(`planet ${p.slug} has locations but is not playable`);
    }
    // The whole galaxy must be one connected graph.
    const adj = new Map<string, string[]>();
    for (const l of g.lanes) {
      adj.set(l.a, [...(adj.get(l.a) ?? []), l.b]);
      adj.set(l.b, [...(adj.get(l.b) ?? []), l.a]);
    }
    const first = g.systems[0]?.slug;
    const seen = new Set<string>(first ? [first] : []);
    const stack = first ? [first] : [];
    while (stack.length) {
      for (const n of adj.get(stack.pop()!) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push(n);
      }
    }
    for (const s of g.systems)
      if (!seen.has(s.slug)) bad(`system ${s.slug} is not connected to the rest of the galaxy`);
  });

export type GalaxyContent = z.infer<typeof galaxySchema>;

export async function readGalaxyContent(dir = CONTENT_DIR): Promise<GalaxyContent> {
  const raw = JSON.parse(await readFile(path.join(dir, 'galaxy.json'), 'utf8'));
  return galaxySchema.parse(raw);
}

/**
 * Validates and upserts /content into the DB. Idempotent: rerunning changes nothing.
 * Content that disappeared from the files is pruned; this fails loudly (FK violation) if
 * players still reference it rather than silently stranding them.
 */
export async function loadContent(
  db: Db,
  dir = CONTENT_DIR,
): Promise<{ systems: number; lanes: number; planets: number; locations: number; pruned: number }> {
  const g = await readGalaxyContent(dir);
  try {
    return await applyGalaxy(db, g);
  } catch (err) {
    if ((err as { code?: string }).code === '23503') {
      throw new Error(
        `content change would delete galaxy data that players still reference ` +
          `(${(err as { detail?: string }).detail}). Keep the old slug in content, or migrate those characters first.`,
        { cause: err },
      );
    }
    throw err;
  }
}

async function applyGalaxy(db: Db, g: GalaxyContent) {
  return withTx(db, async (tx) => {
    const sysId = new Map<string, number>();
    for (const s of g.systems) {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO systems (slug, name, x, y, region, sector, grid, security) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, x=EXCLUDED.x, y=EXCLUDED.y,
           region=EXCLUDED.region, sector=EXCLUDED.sector, grid=EXCLUDED.grid,
           security=EXCLUDED.security
         RETURNING id`,
        [s.slug, s.name, s.x, s.y, s.region ?? null, s.sector ?? null, s.grid ?? null, s.security],
      );
      sysId.set(s.slug, r.rows[0]!.id);
    }
    const laneKeys: string[] = [];
    for (const l of g.lanes) {
      const [a, b] = [sysId.get(l.a)!, sysId.get(l.b)!].sort((x, y) => x - y);
      laneKeys.push(`${a}~${b}`);
      await tx.query(
        `INSERT INTO hyperlanes (system_a, system_b, travel_seconds, route, inferred) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (system_a, system_b) DO UPDATE SET travel_seconds=EXCLUDED.travel_seconds,
           route=EXCLUDED.route, inferred=EXCLUDED.inferred`,
        [a, b, l.seconds, l.route ?? null, l.inferred ?? false],
      );
    }
    const planetId = new Map<string, number>();
    let locations = 0;
    const locKeys: number[] = [];
    for (const p of g.planets) {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO planets (slug, system_id, name, kind, description, playable) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (slug) DO UPDATE SET system_id=EXCLUDED.system_id, name=EXCLUDED.name, kind=EXCLUDED.kind,
           description=EXCLUDED.description, playable=EXCLUDED.playable
         RETURNING id`,
        [p.slug, sysId.get(p.system)!, p.name, p.kind, p.description, p.playable ?? false],
      );
      planetId.set(p.slug, r.rows[0]!.id);
    }
    for (const p of g.planets) {
      const id = planetId.get(p.slug)!;
      await tx.query('UPDATE planets SET parent_planet_id=$2 WHERE id=$1', [
        id,
        p.parent ? planetId.get(p.parent)! : null,
      ]);
      for (const loc of p.locations ?? []) {
        const lr = await tx.query<{ id: number }>(
          `INSERT INTO locations (planet_id, slug, kind, name, description) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (planet_id, slug) DO UPDATE SET kind=EXCLUDED.kind, name=EXCLUDED.name, description=EXCLUDED.description
           RETURNING id`,
          [id, loc.slug, loc.kind, loc.name, loc.description],
        );
        locKeys.push(lr.rows[0]!.id);
        locations++;
      }
    }

    // Prune what content no longer defines (children first to satisfy foreign keys).
    let pruned = 0;
    const del = async (sql: string, params: unknown[]) =>
      (pruned += (await tx.query(sql, params)).rowCount ?? 0);
    await del(`DELETE FROM hyperlanes WHERE NOT (system_a || '~' || system_b = ANY($1::text[]))`, [
      laneKeys,
    ]);
    await del('DELETE FROM locations WHERE NOT (id = ANY($1::int[]))', [locKeys]);
    await tx.query('UPDATE planets SET parent_planet_id = NULL WHERE NOT (id = ANY($1::int[]))', [
      [...planetId.values()],
    ]);
    await del('DELETE FROM planets WHERE NOT (id = ANY($1::int[]))', [[...planetId.values()]]);
    await del('DELETE FROM systems WHERE NOT (id = ANY($1::int[]))', [[...sysId.values()]]);
    return {
      systems: g.systems.length,
      lanes: g.lanes.length,
      planets: g.planets.length,
      locations,
      pruned,
    };
  });
}
