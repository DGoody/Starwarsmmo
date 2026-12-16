import type { CharacterView, ShipView } from '@swmmo/shared';
import type { Db, Tx } from './db';

interface Row {
  id: number;
  name: string;
  credits: number;
  planet_id: number | null;
  location_id: number | null;
  status: 'idle' | 'traveling' | 'downed';
  injured_until: Date | null;
  travel_from_planet: number | null;
  travel_to_planet: number | null;
  travel_started_at: Date | null;
  travel_arrives_at: Date | null;
  travel_path: number[] | null;
  active_ship_id: number | null;
}

export async function getCharacterView(
  db: Db | Tx,
  characterId: number,
): Promise<CharacterView | null> {
  const r = await db.query<Row>('SELECT * FROM characters WHERE id=$1', [characterId]);
  return r.rows[0] ? toView(r.rows[0], await getShipView(db, r.rows[0].active_ship_id)) : null;
}

interface ShipRow {
  id: number;
  type_id: string;
  stats: {
    fuelCapacity: number;
    burnRate: number;
    hyperdriveClass: number;
    cargoMass: number;
    cargoVolume: number;
    hazardRated: boolean;
  };
  fuel: string;
  status: ShipView['status'];
  location_type: string;
  location_id: number;
  name: string | null;
}

export async function getShipView(db: Db | Tx, shipId: number | null): Promise<ShipView | null> {
  if (shipId === null) return null;
  const r = await db.query<ShipRow>(
    `SELECT a.id, a.type_id, a.stats, a.location_type, a.location_id, s.fuel, s.status,
            (SELECT data->>'name' FROM content_versions c WHERE c.kind='ship' AND c.id=a.type_id AND c.version=a.type_version) AS name
       FROM assets a JOIN ships s ON s.asset_id = a.id WHERE a.id=$1`,
    [shipId],
  );
  const x = r.rows[0];
  if (!x) return null;
  return {
    id: x.id,
    classId: x.type_id,
    name: x.name ?? x.type_id,
    fuel: Number(x.fuel),
    fuelCapacity: x.stats.fuelCapacity,
    burnRate: x.stats.burnRate,
    hyperdriveClass: x.stats.hyperdriveClass,
    cargoMass: x.stats.cargoMass,
    cargoVolume: x.stats.cargoVolume,
    status: x.status,
    planetId: x.location_type === 'dock' ? x.location_id : null,
    hazardRated: x.stats.hazardRated,
  };
}

function toView(r: Row, ship: ShipView | null): CharacterView {
  return {
    id: r.id,
    name: r.name,
    credits: r.credits,
    planetId: r.planet_id,
    locationId: r.location_id,
    status: r.status,
    injuredUntil: r.injured_until?.toISOString() ?? null,
    ship,
    travel:
      r.status === 'traveling'
        ? {
            fromPlanetId: r.travel_from_planet!,
            toPlanetId: r.travel_to_planet!,
            startedAt: r.travel_started_at!.toISOString(),
            arrivesAt: r.travel_arrives_at!.toISOString(),
            systemPath: r.travel_path ?? [],
          }
        : null,
  };
}

export async function listCharacterViews(db: Db | Tx, accountId: number): Promise<CharacterView[]> {
  const r = await db.query<Row>('SELECT * FROM characters WHERE account_id=$1 ORDER BY id', [
    accountId,
  ]);
  return Promise.all(r.rows.map(async (x) => toView(x, await getShipView(db, x.active_ship_id))));
}
