import { loadShipFit } from './fitting';
import { accessibleLocation } from './access';
import { createAsset, ownedAssets, typeInfo, type AssetRow } from './assets';
import type { Tx, Db } from './db';
import type { Defs } from './defs';
import { starterShip } from './defs';

/** Creates a ship (asset + mutable ship row) docked at a planet and fully fuelled. */
export async function createShip(
  tx: Tx,
  defs: Defs,
  characterId: number,
  classId: string,
  planetId: number,
  reason: string,
): Promise<number> {
  const cls = defs.ships.get(classId);
  if (!cls) throw new Error(`unknown ship class ${classId}`);
  const id = await createAsset(
    tx,
    defs,
    { typeId: classId, stats: cls.stats, provenance: { shipyard: reason } },
    { ownerType: 'character', ownerId: characterId, locType: 'dock', locId: planetId },
    reason,
  );
  await tx.query('INSERT INTO ships (asset_id, class_id, fuel) VALUES ($1,$2,$3)', [
    id,
    classId,
    0,
  ]);
  // The hull is sold with its stock fit of tier-1 modules (plan 3B.14).
  for (const [slotId, moduleId] of Object.entries(cls.stockFit)) {
    const mid = await createAsset(
      tx,
      defs,
      { typeId: moduleId, provenance: { stockFit: classId } },
      { ownerType: 'character', ownerId: characterId, locType: 'ship_slot', locId: id },
      reason,
    );
    await tx.query('INSERT INTO ship_fittings (ship_id, slot_id, module_id) VALUES ($1,$2,$3)', [
      id,
      slotId,
      mid,
    ]);
  }
  const fit = await loadShipFit(tx, id);
  await tx.query('UPDATE ships SET fuel=$2 WHERE asset_id=$1', [
    id,
    fit.result.derived.fuelCapacity,
  ]);
  return id;
}

/** Starter kit for a new character: the starter ship, set active, plus a soulbound comm unit. */
export async function grantStarterKit(
  tx: Tx,
  defs: Defs,
  characterId: number,
  planetId: number,
): Promise<number> {
  const shipId = await createShip(
    tx,
    defs,
    characterId,
    starterShip(defs).id,
    planetId,
    'starter_kit',
  );
  await tx.query('UPDATE characters SET active_ship_id=$2 WHERE id=$1', [characterId, shipId]);
  await createAsset(
    tx,
    defs,
    { typeId: 'comm_unit' },
    { ownerType: 'character', ownerId: characterId, locType: 'inventory', locId: characterId },
    'starter_kit',
  );
  return shipId;
}

export interface InventoryView {
  ships: {
    id: number;
    classId: string;
    name: string;
    fuel: number;
    fuelCapacity: number;
    status: string;
    locType: string;
    locId: number;
    active: boolean;
  }[];
  items: {
    id: number;
    typeId: string;
    name: string;
    kind: 'stack' | 'unique';
    quantity: number;
    locType: string;
    locId: number;
    condition: number | null;
    soulbound: boolean;
    hazard: string | null;
    mass: number;
    volume: number;
    stats: Record<string, unknown> | null;
    /** false when it is somewhere the character cannot reach right now (other planet, in transit). */
    accessible: boolean;
  }[];
}

export async function inventoryView(
  db: Db | Tx,
  defs: Defs,
  characterId: number,
): Promise<InventoryView> {
  const rows = await ownedAssets(db, 'character', characterId);
  const c = await db.query<{ active_ship_id: number | null; planet_id: number | null }>(
    'SELECT active_ship_id, planet_id FROM characters WHERE id=$1',
    [characterId],
  );
  const active = c.rows[0]?.active_ship_id ?? null;
  const ships = await db.query<{ asset_id: number; fuel: string; status: string }>(
    `SELECT s.asset_id, s.fuel, s.status FROM ships s JOIN assets a ON a.id = s.asset_id
      WHERE a.owner_type='character' AND a.owner_id=$1`,
    [characterId],
  );
  const shipState = new Map(ships.rows.map((s) => [s.asset_id, s]));
  const out: InventoryView = { ships: [], items: [] };
  for (const r of rows) {
    const t = typeInfo(defs, r.type_id);
    if (t.isShip) {
      const st = shipState.get(r.id);
      const fit = await loadShipFit(db, r.id);
      out.ships.push({
        id: r.id,
        classId: r.type_id,
        name: defs.ships.get(r.type_id)?.name ?? r.type_id,
        fuel: Number(st?.fuel ?? 0),
        fuelCapacity: fit.result.derived.fuelCapacity,
        status: st?.status ?? 'ready',
        locType: r.location_type,
        locId: r.location_id,
        active: r.id === active,
      });
    } else
      out.items.push(await itemView(db, defs, r, c.rows[0]?.planet_id ?? null, characterId, t));
  }
  return out;
}

async function itemView(
  db: Db | Tx,
  defs: Defs,
  r: AssetRow,
  planetId: number | null,
  characterId: number,
  t: ReturnType<typeof typeInfo>,
) {
  const def = defs.items.get(r.type_id);
  return {
    id: r.id,
    typeId: r.type_id,
    name: def?.name ?? r.type_id,
    kind: r.kind,
    quantity: Number(r.quantity),
    locType: r.location_type,
    locId: Number(r.location_id),
    condition: r.condition,
    soulbound: Boolean(r.flags.soulbound),
    hazard: t.hazard ?? null,
    mass: t.mass,
    volume: t.volume,
    stats: r.stats,
    accessible: await accessibleLocation(
      db,
      characterId,
      planetId,
      r.location_type,
      Number(r.location_id),
    ),
  };
}
