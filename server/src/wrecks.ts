import { createRng } from '@swmmo/shared';
import {
  createAsset,
  destroyAsset,
  moveAsset,
  typeInfo,
  type AssetRow,
  type Where,
} from './assets';
import type { Tx } from './db';
import type { Defs } from './defs';
import type { GameEvent } from './events';
import { enqueueJob } from './jobs';
import { knows, learn } from './knowledge';
import { notify } from './notify';
import { CommandError, type GameContext } from './pipeline';

/**
 * Wrecks, debris fields, disabled hulks and bodies (2A.7). All are containers at a planet's orbit that
 * hold ordinary assets (owner 'system') and DECAY: when the timer fires whatever is left goes to
 * sys:void, so abandoned loot cannot accumulate forever.
 */
export type WreckKind = 'wreck' | 'debris' | 'hulk' | 'body';
export const WRECK_OWNER = { ownerType: 'system', ownerId: 0 } as const;
const MIN = 60_000;

export const wreckWhere = (wreckId: number): Where => ({
  ...WRECK_OWNER,
  locType: 'wreck',
  locId: wreckId,
});

export interface WreckRow {
  id: number;
  kind: WreckKind;
  planet_id: number;
  label: string;
  source: { scrap?: number; shipClass?: string; [k: string]: unknown };
  priority_character_id: number | null;
  priority_until: Date | null;
  created_at: Date;
  expires_at: Date;
}

export async function createWreck(
  tx: Tx,
  ctx: Pick<GameContext, 'defs'>,
  at: Date,
  spec: {
    kind: WreckKind;
    planetId: number;
    label: string;
    source?: Record<string, unknown>;
    priorityCharacterId?: number | null;
    seed: string;
  },
): Promise<number> {
  const b = ctx.defs.balance;
  const hours = createRng(`decay:${spec.seed}`).int(b.wreckDecayHours[0], b.wreckDecayHours[1]);
  const expires = new Date(at.getTime() + hours * 3600_000);
  const window =
    spec.kind === 'hulk' || spec.kind === 'body' ? b.lootWindowMinutes : b.salvagePriorityMinutes;
  const priorityUntil = spec.priorityCharacterId ? new Date(at.getTime() + window * MIN) : null;
  const r = await tx.query<{ id: number }>(
    `INSERT INTO wrecks (kind, planet_id, label, source, priority_character_id, priority_until, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      spec.kind,
      spec.planetId,
      spec.label,
      JSON.stringify(spec.source ?? {}),
      spec.priorityCharacterId ?? null,
      priorityUntil,
      at,
      expires,
    ],
  );
  const id = Number(r.rows[0]!.id);
  await enqueueJob(tx, 'wreck.decay', { wreckId: id }, expires, {
    uniqueKey: `wreck.decay:${id}`,
    priority: -5,
  });
  if (spec.priorityCharacterId)
    await learn(
      tx,
      spec.priorityCharacterId,
      'wreck',
      String(id),
      { planetId: spec.planetId, kind: spec.kind, label: spec.label },
      'own',
      at,
      expires,
    );
  return id;
}

/** Moves (a fraction of) everything in a location into a wreck. Soulbound items are never moved. */
export async function sweepInto(
  tx: Tx,
  defs: Defs,
  from: { locType: AssetRow['location_type']; locId: number },
  wreckId: number,
  fraction: number,
  seed: string,
  reason: string,
  only?: (r: AssetRow) => boolean,
): Promise<number> {
  const rng = createRng(`sweep:${seed}`);
  const rows = await tx.query<AssetRow>(
    'SELECT * FROM assets WHERE location_type=$1 AND location_id=$2 ORDER BY id FOR UPDATE',
    [from.locType, from.locId],
  );
  let moved = 0;
  for (const r of rows.rows) {
    if (r.flags.soulbound || (only && !only(r)) || typeInfo(defs, r.type_id).isShip) continue;
    let qty: number;
    if (r.kind === 'stack')
      qty = Math.min(Number(r.quantity), Math.ceil(Number(r.quantity) * fraction));
    else qty = fraction >= 1 || rng.next() < fraction ? 1 : 0;
    if (qty < 1) continue;
    // Ownership passes to "the world": whoever salvages or loots it takes it from there.
    await moveAsset(tx, defs, Number(r.id), qty, wreckWhere(wreckId), reason, { transfer: true });
    moved += qty;
  }
  return moved;
}

/** Idempotent: removes whatever is left in a wreck and the wreck itself. */
export async function decayWreck(tx: Tx, wreckId: number, at: Date): Promise<void> {
  const w = await tx.query<WreckRow>('SELECT * FROM wrecks WHERE id=$1 FOR UPDATE', [wreckId]);
  if (!w.rows[0] || w.rows[0].expires_at > at) return;
  const rows = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE location_type='wreck' AND location_id=$1 ORDER BY id`,
    [wreckId],
  );
  for (const a of rows.rows)
    await destroyAsset(tx, Number(a.id), Number(a.quantity), 'wreck.decay');
  await tx.query('DELETE FROM wrecks WHERE id=$1', [wreckId]);
}

async function loadWreck(tx: Tx, wreckId: number): Promise<WreckRow> {
  const r = await tx.query<WreckRow>('SELECT * FROM wrecks WHERE id=$1 FOR UPDATE', [wreckId]);
  if (!r.rows[0]) throw new CommandError('no_wreck', 'there is nothing like that here', 404);
  return r.rows[0];
}

async function characterPlanet(tx: Tx, characterId: number): Promise<number> {
  const c = await tx.query<{ planet_id: number | null; status: string }>(
    'SELECT planet_id, status FROM characters WHERE id=$1 FOR UPDATE',
    [characterId],
  );
  const row = c.rows[0]!;
  if (row.status !== 'idle' || row.planet_id === null)
    throw new CommandError('busy', 'you cannot do that right now', 409);
  return row.planet_id;
}

function checkAccess(w: WreckRow, characterId: number, at: Date) {
  if (w.priority_until && w.priority_until > at && w.priority_character_id !== characterId)
    throw new CommandError('priority_window', 'someone else has first claim on that for now', 409);
}

async function findTool(tx: Tx, characterId: number, kind: string): Promise<AssetRow | null> {
  const r = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE owner_type='character' AND owner_id=$1 AND location_type='inventory'
        AND location_id=$1 AND kind='unique' AND stats->>'kind' = $2 AND condition > 0
      ORDER BY condition DESC LIMIT 1 FOR UPDATE`,
    [characterId, kind],
  );
  return r.rows[0] ?? null;
}

async function wearTool(tx: Tx, tool: AssetRow) {
  const wear = Number((tool.stats as { wearPerUse?: number }).wearPerUse ?? 0);
  await tx.query('UPDATE assets SET condition = GREATEST(0, condition - $2) WHERE id=$1', [
    tool.id,
    wear,
  ]);
}

/** Scanning reveals the wrecks in your current system (as knowledge you can then share). */
export async function scanWrecks(tx: Tx, ctx: GameContext, characterId: number, at: Date) {
  const planetId = await characterPlanet(tx, characterId);
  const tool = await findTool(tx, characterId, 'scanner');
  if (!tool) throw new CommandError('no_tool', 'you need a scanner', 409);
  await wearTool(tx, tool);
  const here = ctx.galaxy.planets.find((p) => p.id === planetId)!;
  const ids = ctx.galaxy.planets.filter((p) => p.systemId === here.systemId).map((p) => p.id);
  const r = await tx.query<WreckRow>(
    'SELECT * FROM wrecks WHERE planet_id = ANY($1) AND expires_at > $2',
    [ids, at],
  );
  let fresh = 0;
  for (const w of r.rows)
    if (
      await learn(
        tx,
        characterId,
        'wreck',
        String(w.id),
        { planetId: w.planet_id, kind: w.kind, label: w.label },
        'scan',
        at,
        w.expires_at,
      )
    )
      fresh++;
  return { found: r.rows.length, fresh };
}

export async function startSalvage(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  wreckId: number,
  at: Date,
) {
  const planetId = await characterPlanet(tx, characterId);
  const w = await loadWreck(tx, wreckId);
  if (w.kind !== 'wreck' && w.kind !== 'debris')
    throw new CommandError('not_salvageable', 'use loot for hulks and bodies', 409);
  if (w.planet_id !== planetId)
    throw new CommandError('not_here', 'that is not at this planet', 409);
  if (!(await knows(tx, characterId, 'wreck', String(wreckId), at)))
    throw new CommandError(
      'unknown_wreck',
      'you do not know where that is: scan for it first',
      409,
    );
  checkAccess(w, characterId, at);
  const tool = await findTool(tx, characterId, 'salvage');
  if (!tool) throw new CommandError('no_tool', 'you need a working salvage rig', 409);
  const ends = new Date(at.getTime() + ctx.defs.balance.salvageSeconds * 1000);
  let opId: number;
  try {
    const r = await tx.query<{ id: number }>(
      `INSERT INTO salvage_ops (character_id, wreck_id, started_at, ends_at) VALUES ($1,$2,$3,$4) RETURNING id`,
      [characterId, wreckId, at, ends],
    );
    opId = Number(r.rows[0]!.id);
  } catch (e) {
    if ((e as { code?: string }).code === '23505')
      throw new CommandError('already_salvaging', 'you are already salvaging', 409);
    throw e;
  }
  await wearTool(tx, tool);
  const jobId = await enqueueJob(tx, 'salvage.finish', { opId }, ends, {
    uniqueKey: `salvage:${opId}`,
  });
  await tx.query('UPDATE salvage_ops SET job_id=$2 WHERE id=$1', [opId, jobId]);
  return { opId, endsAt: ends.toISOString() };
}

/** Awards `fraction` of the wreck's contents to the salvager. Partial results on interrupt (2A.7). */
export async function finishSalvage(
  tx: Tx,
  ctx: GameContext,
  opId: number,
  fraction: number,
  at: Date,
): Promise<GameEvent[]> {
  const o = await tx.query<{ character_id: number; wreck_id: number; state: string }>(
    'SELECT character_id, wreck_id, state FROM salvage_ops WHERE id=$1 FOR UPDATE',
    [opId],
  );
  const op = o.rows[0];
  if (!op || op.state !== 'active') return [];
  const characterId = Number(op.character_id);
  const w = (await tx.query<WreckRow>('SELECT * FROM wrecks WHERE id=$1 FOR UPDATE', [op.wreck_id]))
    .rows[0];
  const state = fraction >= 1 ? 'done' : 'interrupted';
  await tx.query('UPDATE salvage_ops SET state=$2 WHERE id=$1', [opId, state]);
  if (!w) return [];
  const planetWhere: Where = {
    ownerType: 'character',
    ownerId: characterId,
    locType: 'warehouse',
    locId: w.planet_id,
  };
  const dockWhere: Where = {
    ownerType: 'character',
    ownerId: characterId,
    locType: 'dock',
    locId: w.planet_id,
  };
  const rng = createRng(`salvage:${opId}`);
  const got: Record<string, number> = {};
  const rows = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE location_type='wreck' AND location_id=$1 ORDER BY id FOR UPDATE`,
    [w.id],
  );
  for (const a of rows.rows) {
    const t = typeInfo(ctx.defs, a.type_id);
    let qty: number;
    if (t.isShip)
      qty = fraction >= 1 ? 1 : 0; // a hulk is only recovered by finishing the job
    else if (a.kind === 'stack')
      qty = Math.min(Number(a.quantity), Math.floor(Number(a.quantity) * fraction));
    else qty = fraction >= 1 || rng.next() < fraction ? 1 : 0;
    if (qty < 1) continue;
    await moveAsset(
      tx,
      ctx.defs,
      Number(a.id),
      qty,
      t.isShip ? dockWhere : planetWhere,
      'salvage',
      { transfer: true },
    );
    got[a.type_id] = (got[a.type_id] ?? 0) + qty;
  }
  const scrap = Math.floor((w.source.scrap ?? 0) * fraction);
  if (scrap > 0) {
    await createAsset(
      tx,
      ctx.defs,
      { typeId: 'scrap_metal', quantity: scrap, provenance: { salvagedFrom: w.id } },
      planetWhere,
      'salvage.scrap',
    );
    await tx.query(
      `UPDATE wrecks SET source = jsonb_set(source, '{scrap}', to_jsonb($2::int)) WHERE id=$1`,
      [w.id, (w.source.scrap ?? 0) - scrap],
    );
    got.scrap_metal = (got.scrap_metal ?? 0) + scrap;
  }
  await removeIfEmpty(tx, w.id);
  void at;
  const ev = await notify(tx, characterId, 'salvage.result', {
    complete: fraction >= 1,
    fraction: Math.round(fraction * 100) / 100,
    got,
    wreckId: w.id,
  });
  return [ev, { characterId, event: { type: 'inventory.changed' } }];
}

async function removeIfEmpty(tx: Tx, wreckId: number) {
  const left = await tx.query(
    `SELECT 1 FROM assets WHERE location_type='wreck' AND location_id=$1 LIMIT 1`,
    [wreckId],
  );
  const w = (await tx.query<WreckRow>('SELECT source FROM wrecks WHERE id=$1', [wreckId])).rows[0];
  if (!left.rowCount && (w?.source.scrap ?? 0) <= 0)
    await tx.query('DELETE FROM wrecks WHERE id=$1', [wreckId]);
}

export async function interruptSalvage(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  at: Date,
): Promise<GameEvent[]> {
  const r = await tx.query<{ id: number; started_at: Date; ends_at: Date }>(
    `SELECT id, started_at, ends_at FROM salvage_ops WHERE character_id=$1 AND state='active' FOR UPDATE`,
    [characterId],
  );
  const op = r.rows[0];
  if (!op) return [];
  const span = op.ends_at.getTime() - op.started_at.getTime();
  const fraction = Math.max(0, Math.min(1, (at.getTime() - op.started_at.getTime()) / span));
  return finishSalvage(tx, ctx, Number(op.id), fraction >= 1 ? 0.999999 : fraction, at);
}

/** Boarding a hulk or searching a body: instant, no tool, but the victor/owner gets a short head start. */
export async function lootWreck(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  wreckId: number,
  at: Date,
) {
  const planetId = await characterPlanet(tx, characterId);
  const w = await loadWreck(tx, wreckId);
  if (w.kind !== 'hulk' && w.kind !== 'body')
    throw new CommandError('not_lootable', 'salvage that one instead', 409);
  if (w.planet_id !== planetId)
    throw new CommandError('not_here', 'that is not at this planet', 409);
  if (!(await knows(tx, characterId, 'wreck', String(wreckId), at)))
    throw new CommandError(
      'unknown_wreck',
      'you do not know where that is: scan for it first',
      409,
    );
  checkAccess(w, characterId, at);
  const to: Where = {
    ownerType: 'character',
    ownerId: characterId,
    locType: 'warehouse',
    locId: planetId,
  };
  const rows = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE location_type='wreck' AND location_id=$1 ORDER BY id FOR UPDATE`,
    [wreckId],
  );
  const got: Record<string, number> = {};
  for (const a of rows.rows) {
    await moveAsset(tx, ctx.defs, Number(a.id), Number(a.quantity), to, 'wreck.loot', {
      transfer: true,
    });
    got[a.type_id] = (got[a.type_id] ?? 0) + Number(a.quantity);
  }
  // Rifling through someone else's body in lawful space is a crime (hook for law enforcement later).
  if (w.kind === 'body' && w.priority_character_id !== characterId) {
    const system = ctx.galaxy.systems.find(
      (s) => s.id === ctx.galaxy.planets.find((p) => p.id === planetId)!.systemId,
    )!;
    if (system.security === 'safe' || system.security === 'regulated')
      await flagWanted(tx, ctx, characterId, planetId, 'looting a body', at);
  }
  await tx.query('DELETE FROM wrecks WHERE id=$1', [wreckId]);
  return got;
}

export async function flagWanted(
  tx: Tx,
  ctx: Pick<GameContext, 'defs'>,
  characterId: number,
  planetId: number,
  reason: string,
  at: Date,
) {
  await tx.query(
    'INSERT INTO wanted_flags (character_id, planet_id, reason, created_at, expires_at) VALUES ($1,$2,$3,$4,$5)',
    [
      characterId,
      planetId,
      reason,
      at,
      new Date(at.getTime() + ctx.defs.balance.wantedMinutes * MIN),
    ],
  );
}

export async function isWanted(
  tx: Tx,
  characterId: number,
  planetId: number,
  at: Date,
): Promise<boolean> {
  const r = await tx.query(
    'SELECT 1 FROM wanted_flags WHERE character_id=$1 AND planet_id=$2 AND expires_at > $3',
    [characterId, planetId, at],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function wrecksAt(tx: Tx, characterId: number, planetId: number, at: Date) {
  const r = await tx.query<WreckRow & { n: number }>(
    `SELECT w.*, (SELECT count(*)::int FROM assets a WHERE a.location_type='wreck' AND a.location_id=w.id) AS n
       FROM wrecks w
       JOIN knowledge k ON k.character_id=$1 AND k.kind='wreck' AND k.key = w.id::text
                       AND (k.expires_at IS NULL OR k.expires_at > $3)
      WHERE w.planet_id=$2 AND w.expires_at > $3 ORDER BY w.id`,
    [characterId, planetId, at],
  );
  return r.rows.map((w) => ({
    id: Number(w.id),
    kind: w.kind,
    label: w.label,
    items: w.n,
    expiresAt: w.expires_at.toISOString(),
    priorityUntil: w.priority_until?.toISOString() ?? null,
    yours: w.priority_character_id === characterId,
  }));
}
