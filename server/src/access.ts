import type { Db, Tx } from './db';
import type { LocType } from './assets';

/**
 * Can this character reach things stored at (locType, locId) right now? Carried gear always;
 * warehouse and parked ships only at their planet; a ship's hold only while it is docked there;
 * containers inherit from wherever they sit.
 */
export async function accessibleLocation(
  db: Db | Tx,
  characterId: number,
  characterPlanetId: number | null,
  locType: string,
  locId: number,
  depth = 0,
): Promise<boolean> {
  if (depth > 4) return false;
  switch (locType as LocType) {
    case 'inventory':
      return locId === characterId;
    case 'warehouse':
    case 'dock':
      return characterPlanetId !== null && locId === characterPlanetId;
    case 'transit':
      return false;
    case 'ship_hold':
    case 'container': {
      const r = await db.query<{
        owner_type: string;
        owner_id: number;
        location_type: string;
        location_id: number;
      }>('SELECT owner_type, owner_id, location_type, location_id FROM assets WHERE id=$1', [
        locId,
      ]);
      const holder = r.rows[0];
      if (!holder || holder.owner_type !== 'character' || Number(holder.owner_id) !== characterId)
        return false;
      return accessibleLocation(
        db,
        characterId,
        characterPlanetId,
        holder.location_type,
        Number(holder.location_id),
        depth + 1,
      );
    }
  }
  return false;
}
