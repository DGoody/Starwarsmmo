import type { CharacterView } from '@swmmo/shared';
import type { Db, Tx } from './db';

interface Row {
  id: number;
  name: string;
  credits: number;
  planet_id: number | null;
  location_id: number | null;
  status: 'idle' | 'traveling';
  travel_from_planet: number | null;
  travel_to_planet: number | null;
  travel_started_at: Date | null;
  travel_arrives_at: Date | null;
  travel_path: number[] | null;
}

export async function getCharacterView(
  db: Db | Tx,
  characterId: number,
): Promise<CharacterView | null> {
  const r = await db.query<Row>('SELECT * FROM characters WHERE id=$1', [characterId]);
  return r.rows[0] ? toView(r.rows[0]) : null;
}

export async function getCharacterViewByAccount(
  db: Db | Tx,
  accountId: number,
): Promise<CharacterView | null> {
  const r = await db.query<Row>('SELECT * FROM characters WHERE account_id=$1', [accountId]);
  return r.rows[0] ? toView(r.rows[0]) : null;
}

function toView(r: Row): CharacterView {
  return {
    id: r.id,
    name: r.name,
    credits: r.credits,
    planetId: r.planet_id,
    locationId: r.location_id,
    status: r.status,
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
  return r.rows.map(toView);
}
