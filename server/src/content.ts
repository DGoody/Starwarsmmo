import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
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
        sector: z.string().min(1),
      }),
    ),
    lanes: z.array(z.object({ a: slug, b: slug, seconds: z.number().int().positive() })),
    planets: z.array(
      z.object({
        slug,
        system: slug,
        name: z.string().min(1),
        kind: z.string().min(1),
        description: z.string().default(''),
        locations: z
          .array(
            z.object({
              slug,
              kind: z.string().min(1),
              name: z.string().min(1),
              description: z.string().default(''),
            }),
          )
          .min(1),
      }),
    ),
  })
  .superRefine((g, ctx) => {
    const dupes = (label: string, keys: string[]) => {
      const seen = new Set<string>();
      for (const k of keys) {
        if (seen.has(k)) ctx.addIssue({ code: 'custom', message: `duplicate ${label}: ${k}` });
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
    const systems = new Set(g.systems.map((s) => s.slug));
    for (const l of g.lanes) {
      for (const end of [l.a, l.b]) {
        if (!systems.has(end))
          ctx.addIssue({ code: 'custom', message: `lane references unknown system ${end}` });
      }
      if (l.a === l.b) ctx.addIssue({ code: 'custom', message: `lane ${l.a} loops to itself` });
    }
    for (const p of g.planets) {
      if (!systems.has(p.system))
        ctx.addIssue({
          code: 'custom',
          message: `planet ${p.slug} references unknown system ${p.system}`,
        });
      if (!p.locations.some((l) => l.kind === 'spaceport'))
        ctx.addIssue({ code: 'custom', message: `planet ${p.slug} needs a spaceport location` });
    }
  });

export type GalaxyContent = z.infer<typeof galaxySchema>;

export async function readGalaxyContent(dir = CONTENT_DIR): Promise<GalaxyContent> {
  const raw = JSON.parse(await readFile(path.join(dir, 'galaxy.json'), 'utf8'));
  return galaxySchema.parse(raw);
}

/** Validates and upserts /content into the DB. Idempotent: rerunning changes nothing. */
export async function loadContent(
  db: Db,
  dir = CONTENT_DIR,
): Promise<{ systems: number; lanes: number; planets: number; locations: number }> {
  const g = await readGalaxyContent(dir);
  return withTx(db, async (tx) => {
    const sysId = new Map<string, number>();
    for (const s of g.systems) {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO systems (slug, name, x, y, sector) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, x=EXCLUDED.x, y=EXCLUDED.y, sector=EXCLUDED.sector
         RETURNING id`,
        [s.slug, s.name, s.x, s.y, s.sector],
      );
      sysId.set(s.slug, r.rows[0]!.id);
    }
    for (const l of g.lanes) {
      const [a, b] = [sysId.get(l.a)!, sysId.get(l.b)!].sort((x, y) => x - y);
      await tx.query(
        `INSERT INTO hyperlanes (system_a, system_b, travel_seconds) VALUES ($1,$2,$3)
         ON CONFLICT (system_a, system_b) DO UPDATE SET travel_seconds=EXCLUDED.travel_seconds`,
        [a, b, l.seconds],
      );
    }
    let locations = 0;
    for (const p of g.planets) {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO planets (slug, system_id, name, kind, description) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (slug) DO UPDATE SET system_id=EXCLUDED.system_id, name=EXCLUDED.name, kind=EXCLUDED.kind, description=EXCLUDED.description
         RETURNING id`,
        [p.slug, sysId.get(p.system)!, p.name, p.kind, p.description],
      );
      for (const loc of p.locations) {
        await tx.query(
          `INSERT INTO locations (planet_id, slug, kind, name, description) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (planet_id, slug) DO UPDATE SET kind=EXCLUDED.kind, name=EXCLUDED.name, description=EXCLUDED.description`,
          [r.rows[0]!.id, loc.slug, loc.kind, loc.name, loc.description],
        );
        locations++;
      }
    }
    return {
      systems: g.systems.length,
      lanes: g.lanes.length,
      planets: g.planets.length,
      locations,
    };
  });
}
