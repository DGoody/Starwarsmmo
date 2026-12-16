import { statSchemas } from '@swmmo/shared';
import type { Db, Tx } from './db';
import type { Defs } from './defs';
import { postLedger, SYS_MINT, SYS_VOID } from './ledger';
import { loadShipFit } from './fitting';
import { hashDef } from './versions';

/**
 * Unified asset model (2A.1). Every asset has one owner and one location. Stacks merge, uniques
 * carry a stat block and condition. Create/move/destroy are the only mutators and each writes a
 * ledger posting, so the asset table can always be reconciled against the ledger.
 */
export type OwnerType = 'character' | 'npc' | 'system';
export type LocType =
  | 'inventory' // carried by a character (id = character id)
  | 'ship_hold' // in a ship's hold (id = ship asset id)
  | 'ship_slot' // fitted in a ship slot (id = ship asset id; slot in ship_fittings)
  | 'container' // inside a container item (id = container asset id)
  | 'dock' // a ship parked at a planet (id = planet id)
  | 'warehouse' // stored at a planet (id = planet id)
  | 'transit' // a ship in hyperspace (id = travel job id)
  | 'wreck'; // inside a wreck/debris/hulk/body container (id = wreck id)

export interface Where {
  ownerType: OwnerType;
  ownerId: number;
  locType: LocType;
  locId: number;
}

export class AssetError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AssetRow {
  id: number;
  kind: 'stack' | 'unique';
  type_id: string;
  type_version: number;
  owner_type: OwnerType;
  owner_id: number;
  location_type: LocType;
  location_id: number;
  quantity: number;
  attrs: Record<string, unknown>;
  attrs_hash: string;
  stats: Record<string, unknown> | null;
  condition: number | null;
  flags: { soulbound?: boolean } & Record<string, unknown>;
  provenance: Record<string, unknown>;
}

export const accountOf = (w: Where) => `${w.ownerType}:${w.ownerId}@${w.locType}:${w.locId}`;
export const whereOf = (r: AssetRow): Where => ({
  ownerType: r.owner_type,
  ownerId: r.owner_id,
  locType: r.location_type,
  locId: r.location_id,
});
export const ledgerKey = (r: Pick<AssetRow, 'kind' | 'id' | 'type_id' | 'attrs_hash'>) =>
  r.kind === 'stack' ? `item:${r.type_id}:${r.attrs_hash}` : `unique:${r.id}`;

interface TypeInfo {
  kind: 'stack' | 'unique';
  version: number;
  mass: number;
  volume: number;
  hazard?: string | undefined;
  soulbound: boolean;
  isShip: boolean;
  statSchema?: keyof typeof statSchemas | undefined;
  defaultStats?: Record<string, unknown> | undefined;
}

export function typeInfo(defs: Defs, typeId: string): TypeInfo {
  const it = defs.items.get(typeId);
  if (it)
    return {
      kind: it.kind,
      version: it.version,
      mass: it.mass,
      volume: it.volume,
      hazard: it.hazard,
      soulbound: it.soulbound ?? false,
      isShip: false,
      statSchema: it.statSchema,
      defaultStats: it.defaultStats,
    };
  const sh = defs.ships.get(typeId);
  if (sh)
    return {
      kind: 'unique',
      version: sh.version,
      mass: 0,
      volume: 0,
      soulbound: false,
      isShip: true,
      statSchema: 'ship',
      defaultStats: sh.stats,
    };
  throw new AssetError('unknown_type', `unknown item type ${typeId}`);
}

type Q = Db | Tx;

async function getRow(tx: Tx, id: number, lock = true): Promise<AssetRow> {
  const r = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`,
    [id],
  );
  if (!r.rows[0]) throw new AssetError('no_asset', 'no such asset');
  return r.rows[0];
}

/** Total mass inside a location, including the contents of containers within it. */
export async function contentMass(
  tx: Q,
  defs: Defs,
  locType: LocType,
  locId: number,
  depth = 0,
): Promise<{ mass: number; volume: number }> {
  const rows = await tx.query<AssetRow>(
    'SELECT * FROM assets WHERE location_type=$1 AND location_id=$2',
    [locType, locId],
  );
  let mass = 0;
  let volume = 0;
  for (const r of rows.rows) {
    const t = typeInfo(defs, r.type_id);
    mass += t.mass * r.quantity;
    volume += t.volume * r.quantity;
    if (depth < 3 && r.kind === 'unique' && !t.isShip) {
      const inner = await contentMass(tx, defs, 'container', r.id, depth + 1);
      mass += inner.mass;
      volume += inner.volume;
    }
  }
  return { mass, volume };
}

/** Enforces where things may be put: capacity, hazard rating, and which location kinds fit what. */
async function checkPlacement(
  tx: Tx,
  defs: Defs,
  row: Pick<AssetRow, 'id' | 'type_id'> & { quantity: number },
  to: Where,
): Promise<void> {
  const t = typeInfo(defs, row.type_id);
  const fits = (cap: { mass: number; volume: number }, used: { mass: number; volume: number }) => {
    if (used.mass + t.mass * row.quantity > cap.mass + 1e-9)
      throw new AssetError('over_capacity', 'that is too heavy for there');
    if (used.volume + t.volume * row.quantity > cap.volume + 1e-9)
      throw new AssetError('over_capacity', 'there is not enough room there');
  };
  switch (to.locType) {
    case 'ship_slot':
      if (t.statSchema !== 'module' || to.ownerType !== 'character')
        throw new AssetError('bad_location', 'only modules can be fitted');
      return;
    case 'wreck':
      return; // wrecks hold anything, ships included
    case 'dock':
    case 'transit':
      if (!t.isShip) throw new AssetError('bad_location', 'only ships can be docked');
      return;
    case 'warehouse':
      if (t.isShip) throw new AssetError('bad_location', 'ships dock, they are not warehoused');
      return;
    case 'inventory': {
      if (t.isShip) throw new AssetError('bad_location', 'you cannot carry a ship');
      if (to.ownerType !== 'character' || to.ownerId !== to.locId)
        throw new AssetError('bad_location', 'inventory belongs to its character');
      if (t.hazard)
        throw new AssetError('hazard', `${row.type_id} is hazardous: it needs a rated container`);
      fits(
        { mass: defs.balance.carryMassCap, volume: Infinity },
        await contentMass(tx, defs, 'inventory', to.locId),
      );
      return;
    }
    case 'container': {
      const c = await getRow(tx, to.locId, false);
      const ct = typeInfo(defs, c.type_id);
      if (c.kind !== 'unique' || ct.statSchema !== 'container')
        throw new AssetError('bad_location', 'that is not a container');
      if (t.isShip || typeInfo(defs, row.type_id).statSchema === 'container')
        throw new AssetError('bad_location', 'containers do not nest');
      const stats = statSchemas.container.parse(c.stats);
      if (t.hazard && !stats.hazardRated)
        throw new AssetError('hazard', `${row.type_id} is hazardous: that container is not rated`);
      fits(
        { mass: stats.massCap, volume: stats.volumeCap },
        await contentMass(tx, defs, 'container', c.id),
      );
      return;
    }
    case 'ship_hold': {
      const s = await getRow(tx, to.locId, false);
      if (!typeInfo(defs, s.type_id).isShip) throw new AssetError('bad_location', 'not a ship');
      if (t.isShip) throw new AssetError('bad_location', 'ships do not carry ships');
      const stats = (await loadShipFit(tx, s.id)).result.ship;
      if (t.hazard && !stats.hazardRated)
        throw new AssetError('hazard', `${row.type_id} is hazardous: this hold is not rated`);
      fits(
        { mass: stats.cargoMass, volume: stats.cargoVolume },
        await contentMass(tx, defs, 'ship_hold', s.id),
      );
      return;
    }
  }
}

export interface NewAsset {
  typeId: string;
  quantity?: number;
  attrs?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  condition?: number;
  flags?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
}

/** Mints a new asset (a faucet: only for starter kits, vendors, crafting/harvest outputs, loot tables). */
export async function createAsset(
  tx: Tx,
  defs: Defs,
  spec: NewAsset,
  to: Where,
  reason: string,
): Promise<number> {
  const t = typeInfo(defs, spec.typeId);
  const quantity = spec.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new AssetError('bad_quantity', 'bad quantity');
  if (t.kind === 'unique' && quantity !== 1)
    throw new AssetError('bad_quantity', 'unique items come one at a time');
  const attrs = spec.attrs ?? {};
  const stats = t.kind === 'unique' ? (spec.stats ?? t.defaultStats ?? null) : null;
  if (stats && t.statSchema) statSchemas[t.statSchema].parse(stats);
  const flags = { ...(t.soulbound ? { soulbound: true } : {}), ...(spec.flags ?? {}) };
  const attrsHash = hashDef(attrs);
  const r = await tx.query<{ id: number }>(
    `INSERT INTO assets (kind, type_id, type_version, owner_type, owner_id, location_type, location_id,
                         quantity, attrs, attrs_hash, stats, condition, flags, provenance)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ${
       t.kind === 'stack'
         ? `ON CONFLICT (type_id, type_version, attrs_hash, owner_type, owner_id, location_type, location_id)
            WHERE kind='stack' DO UPDATE SET quantity = assets.quantity + EXCLUDED.quantity`
         : ''
     }
     RETURNING id`,
    [
      t.kind,
      spec.typeId,
      t.version,
      to.ownerType,
      to.ownerId,
      to.locType,
      to.locId,
      quantity,
      JSON.stringify(attrs),
      attrsHash,
      stats ? JSON.stringify(stats) : null,
      t.kind === 'unique' ? (spec.condition ?? 1000) : null,
      JSON.stringify(flags),
      JSON.stringify({ reason, ...(spec.provenance ?? {}) }),
    ],
  );
  const id = r.rows[0]!.id;
  // Placement is checked after insertion so merged totals are included (quantity 0 = no extra); a
  // failure rolls the whole transaction back.
  const row = await getRow(tx, id);
  await checkPlacement(tx, defs, { id: row.id, type_id: row.type_id, quantity: 0 }, to);
  await postLedger(
    tx,
    reason,
    [
      { account: SYS_MINT, asset: ledgerKey(row), delta: -quantity },
      { account: accountOf(to), asset: ledgerKey(row), delta: quantity },
    ],
    { assetId: id, kind: 'asset.create' },
  );
  return id;
}

/** Moves (part of) an asset. Owner changes need `transfer: true` (trade/loot code), never soulbound. */
export async function moveAsset(
  tx: Tx,
  defs: Defs,
  assetId: number,
  quantity: number,
  to: Where,
  reason: string,
  opts: { transfer?: boolean } = {},
): Promise<number> {
  const row = await getRow(tx, assetId);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > row.quantity)
    throw new AssetError('bad_quantity', 'bad quantity');
  if (row.kind === 'unique' && quantity !== 1) throw new AssetError('bad_quantity', 'bad quantity');
  const from = whereOf(row);
  const ownerChanges = from.ownerType !== to.ownerType || from.ownerId !== to.ownerId;
  if (ownerChanges) {
    if (row.flags.soulbound) throw new AssetError('soulbound', 'that item is soulbound');
    if (!opts.transfer) throw new AssetError('not_yours', 'ownership cannot change this way');
  }
  if (accountOf(from) === accountOf(to)) throw new AssetError('same_place', 'it is already there');
  const t = typeInfo(defs, row.type_id);
  if (row.kind === 'unique' && (t.isShip || t.statSchema === 'container')) {
    const inner = await tx.query(
      `SELECT 1 FROM assets WHERE location_id=$1 AND location_type = ANY($2) LIMIT 1`,
      [row.id, ['ship_hold', 'ship_slot', 'container']],
    );
    if (ownerChanges && inner.rowCount) throw new AssetError('not_empty', 'empty it first');
  }
  await checkPlacement(tx, defs, { id: row.id, type_id: row.type_id, quantity }, to);
  if (row.location_type === 'ship_slot')
    await tx.query('DELETE FROM ship_fittings WHERE module_id=$1', [row.id]);

  let resultId = row.id;
  if (row.kind === 'unique') {
    await tx.query(
      `UPDATE assets SET owner_type=$2, owner_id=$3, location_type=$4, location_id=$5 WHERE id=$1`,
      [row.id, to.ownerType, to.ownerId, to.locType, to.locId],
    );
  } else {
    if (quantity === row.quantity) await tx.query('DELETE FROM assets WHERE id=$1', [row.id]);
    else
      await tx.query('UPDATE assets SET quantity = quantity - $2 WHERE id=$1', [row.id, quantity]);
    const up = await tx.query<{ id: number }>(
      `INSERT INTO assets (kind, type_id, type_version, owner_type, owner_id, location_type, location_id,
                           quantity, attrs, attrs_hash, flags, provenance)
       VALUES ('stack',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (type_id, type_version, attrs_hash, owner_type, owner_id, location_type, location_id)
         WHERE kind='stack' DO UPDATE SET quantity = assets.quantity + EXCLUDED.quantity
       RETURNING id`,
      [
        row.type_id,
        row.type_version,
        to.ownerType,
        to.ownerId,
        to.locType,
        to.locId,
        quantity,
        JSON.stringify(row.attrs),
        row.attrs_hash,
        JSON.stringify(row.flags),
        JSON.stringify(row.provenance),
      ],
    );
    resultId = up.rows[0]!.id;
  }
  const key = ledgerKey(row);
  await postLedger(
    tx,
    reason,
    [
      { account: accountOf(from), asset: key, delta: -quantity },
      { account: accountOf(to), asset: key, delta: quantity },
    ],
    { assetId: row.id, kind: 'asset.move' },
  );
  return resultId;
}

/** Removes quantity from the world (consumed, sold to an NPC, destroyed). The units go to sys:void. */
export async function destroyAsset(tx: Tx, assetId: number, quantity: number, reason: string) {
  const row = await getRow(tx, assetId);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > row.quantity)
    throw new AssetError('bad_quantity', 'bad quantity');
  // A destroyed ship takes its fitted modules with it.
  if (row.kind === 'unique' && row.type_id && row.stats && 'slots' in row.stats) {
    const fitted = await tx.query<{ id: number }>(
      `SELECT id FROM assets WHERE location_type='ship_slot' AND location_id=$1`,
      [row.id],
    );
    for (const m of fitted.rows) await destroyAsset(tx, Number(m.id), 1, reason);
  }
  await postLedger(
    tx,
    reason,
    [
      { account: accountOf(whereOf(row)), asset: ledgerKey(row), delta: -quantity },
      { account: SYS_VOID, asset: ledgerKey(row), delta: quantity },
    ],
    { assetId: row.id, kind: 'asset.destroy' },
  );
  if (row.kind === 'unique' || quantity === row.quantity) {
    if (row.kind === 'unique') await tx.query('DELETE FROM ships WHERE asset_id=$1', [row.id]);
    await tx.query('DELETE FROM assets WHERE id=$1', [row.id]);
  } else
    await tx.query('UPDATE assets SET quantity = quantity - $2 WHERE id=$1', [row.id, quantity]);
}

export async function getAsset(db: Q, id: number): Promise<AssetRow | null> {
  const r = await db.query<AssetRow>('SELECT * FROM assets WHERE id=$1', [id]);
  return r.rows[0] ?? null;
}

export async function ownedAssets(
  db: Q,
  ownerType: OwnerType,
  ownerId: number,
): Promise<AssetRow[]> {
  const r = await db.query<AssetRow>(
    'SELECT * FROM assets WHERE owner_type=$1 AND owner_id=$2 ORDER BY id',
    [ownerType, ownerId],
  );
  return r.rows;
}
