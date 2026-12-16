import type { Destination, ShipStats } from '@swmmo/shared';
import { loadShipFit } from './fitting';
import { accessibleLocation } from './access';
import type { Where } from './assets';
import { getCharacterView } from './characters';
import type { Tx } from './db';
import { CommandError } from './pipeline';

export interface LockedCharacter {
  status: string;
  planet_id: number | null;
  active_ship_id: number | null;
}

export async function lockCharacter(
  tx: Tx,
  actor: { characterId: number | null },
): Promise<LockedCharacter> {
  if (actor.characterId === null)
    throw new CommandError('no_character', 'create a character first', 409);
  // Locking the row serialises concurrent travel/credit/asset changes for this player.
  const r = await tx.query<LockedCharacter>(
    'SELECT status, planet_id, active_ship_id FROM characters WHERE id=$1 FOR UPDATE',
    [actor.characterId],
  );
  return r.rows[0]!;
}

export async function lockIdle(
  tx: Tx,
  actor: { characterId: number | null },
): Promise<LockedCharacter> {
  const c = await lockCharacter(tx, actor);
  if (c.status !== 'idle' || c.planet_id === null)
    throw new CommandError('busy', 'you cannot do that while travelling', 409);
  return c;
}

export interface LockedShip {
  id: number;
  location_type: string;
  location_id: number;
  status: 'ready' | 'traveling' | 'disabled';
  fuel: string;
  insured: boolean;
  insured_at: Date | null;
  stats: ShipStats;
  flightBlockers: string[];
}

export async function lockShip(tx: Tx, shipId: number): Promise<LockedShip> {
  const r = await tx.query<Omit<LockedShip, 'stats' | 'flightBlockers'>>(
    `SELECT a.id, a.location_type, a.location_id, s.status, s.fuel, s.insured, s.insured_at
       FROM assets a JOIN ships s ON s.asset_id = a.id WHERE a.id=$1 FOR UPDATE OF a, s`,
    [shipId],
  );
  if (!r.rows[0]) throw new CommandError('no_ship', 'no such ship', 404);
  // stats are the derived fit (hull + fitted modules), not the raw hull snapshot
  const fit = await loadShipFit(tx, shipId);
  return { ...r.rows[0], stats: fit.result.ship, flightBlockers: fit.result.flightBlockers };
}

export async function resolveDestination(
  tx: Tx,
  characterId: number,
  planetId: number,
  dest: Destination | undefined,
): Promise<Where> {
  const d = dest ?? { locType: 'inventory' as const };
  const base = { ownerType: 'character' as const, ownerId: characterId };
  if (d.locType === 'inventory') return { ...base, locType: 'inventory', locId: characterId };
  if (d.locType === 'warehouse') return { ...base, locType: 'warehouse', locId: planetId };
  if (!d.locId) throw new CommandError('bad_destination', 'say which one');
  if (!(await accessibleLocation(tx, characterId, planetId, d.locType, d.locId)))
    throw new CommandError('unreachable', 'you cannot reach that from here', 409);
  return { ...base, locType: d.locType, locId: d.locId };
}

export async function done(
  tx: Tx,
  actor: { characterId: number | null },
  extra: Record<string, unknown>,
) {
  const character = await getCharacterView(tx, actor.characterId!);
  return {
    result: { character, ...extra },
    events: [
      { characterId: actor.characterId!, event: { type: 'inventory.changed' as const } },
      { characterId: actor.characterId!, event: { type: 'hello' as const, character } },
    ],
  };
}
