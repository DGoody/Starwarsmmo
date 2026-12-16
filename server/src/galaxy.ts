import type { GalaxyData } from '@swmmo/shared';
import type { Db, Tx } from './db';

type Q = Db | Tx;

export async function loadGalaxy(db: Q): Promise<GalaxyData> {
  const systems = await db.query(
    `SELECT id, slug, name, x, y, region, sector, grid, security FROM systems ORDER BY id`,
  );
  const lanes = await db.query(
    `SELECT system_a AS a, system_b AS b, travel_seconds AS seconds, route, inferred FROM hyperlanes ORDER BY id`,
  );
  const planets = await db.query(
    `SELECT id, slug, system_id AS "systemId", name, kind, description,
            parent_planet_id AS "parentId", playable FROM planets ORDER BY id`,
  );
  const locations = await db.query(
    `SELECT id, planet_id AS "planetId", slug, kind, name, description FROM locations ORDER BY id`,
  );
  return {
    systems: systems.rows,
    lanes: lanes.rows,
    planets: planets.rows.map((p) => ({
      ...p,
      locations: locations.rows
        .filter((l) => l.planetId === p.id)
        .map(({ planetId: _planetId, ...rest }) => rest),
    })),
  };
}
