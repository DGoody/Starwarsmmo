import { computeFit, slotsOf, statSchemas, type FitResult } from '@swmmo/shared';
import { accessibleLocation } from './access';
import { contentMass, getAsset, moveAsset, typeInfo } from './assets';
import { done, lockIdle, lockShip, resolveDestination } from './cmdutil';
import { loadShipFit } from './fitting';
import { CommandError, type CommandRegistry } from './pipeline';
import type { Tx } from './db';
import type { Defs } from './defs';

/** Refits happen docked, at the character's planet, on a ready ship they own (3B.12). */
async function dockedShip(tx: Tx, actor: { characterId: number | null }, shipId: number) {
  const c = await lockIdle(tx, actor);
  const a = await getAsset(tx, shipId);
  if (!a || a.owner_type !== 'character' || Number(a.owner_id) !== actor.characterId)
    throw new CommandError('not_yours', 'that is not your ship', 409);
  const ship = await lockShip(tx, a.id).catch(() => null);
  if (!ship) throw new CommandError('not_yours', 'that is not a ship', 409);
  if (
    ship.location_type !== 'dock' ||
    Number(ship.location_id) !== c.planet_id ||
    ship.status !== 'ready'
  )
    throw new CommandError('ship_elsewhere', 'that ship is not docked here and ready', 409);
  return { c, ship };
}

/** After a refit: fuel and hold contents must still fit what the ship now is. */
async function checkAfterRefit(tx: Tx, defs: Defs, shipId: number, result: FitResult) {
  const need = await contentMass(tx, defs, 'ship_hold', shipId);
  if (need.mass > result.ship.cargoMass + 1e-9 || need.volume > result.ship.cargoVolume + 1e-9)
    throw new CommandError('hold_full', 'empty some cargo first: the hold would be too small', 409);
  const hold = await tx.query<{ type_id: string }>(
    `SELECT DISTINCT type_id FROM assets WHERE location_type='ship_hold' AND location_id=$1`,
    [shipId],
  );
  if (!result.ship.hazardRated && hold.rows.some((r) => typeInfo(defs, r.type_id).hazard))
    throw new CommandError(
      'hazard',
      'unload the hazardous cargo first: the hold would lose its rating',
      409,
    );
  await tx.query('UPDATE ships SET fuel = LEAST(fuel, $2) WHERE asset_id=$1', [
    shipId,
    result.derived.fuelCapacity,
  ]);
}

export const fittingCommands: Pick<CommandRegistry, 'ship.fit' | 'ship.unfit'> = {
  async 'ship.fit'(tx, input, actor, ctx) {
    const { c, ship } = await dockedShip(tx, actor, input.shipId);
    const m = await getAsset(tx, input.assetId);
    if (!m || m.owner_type !== 'character' || Number(m.owner_id) !== actor.characterId)
      throw new CommandError('not_yours', 'that is not yours', 409);
    if (typeInfo(ctx.defs, m.type_id).statSchema !== 'module')
      throw new CommandError('not_a_module', 'that cannot be fitted to a ship', 409);
    if (
      !(await accessibleLocation(
        tx,
        actor.characterId!,
        c.planet_id,
        m.location_type,
        Number(m.location_id),
      ))
    )
      throw new CommandError('unreachable', 'you cannot reach that from here', 409);
    if (m.location_type === 'ship_slot') throw new CommandError('fitted', 'unfit it first', 409);
    const current = await loadShipFit(tx, ship.id);
    if (!slotsOf(current.hull).some((s) => s.id === input.slotId))
      throw new CommandError('bad_slot', `this hull has no slot ${input.slotId}`, 409);
    const incoming = statSchemas.module.parse(m.stats);
    const occupant = current.modules.find((x) => x.slotId === input.slotId);
    const next = computeFit(current.hull, [
      ...current.modules.filter((x) => x.slotId !== input.slotId),
      { slotId: input.slotId, stats: incoming, condition: m.condition },
    ]);
    if (!next.valid)
      throw new CommandError('bad_fit', next.violations.map((v) => v.message).join('; '), 409);
    if (occupant)
      await moveAsset(
        tx,
        ctx.defs,
        occupant.assetId,
        1,
        {
          ownerType: 'character',
          ownerId: actor.characterId!,
          locType: 'inventory',
          locId: actor.characterId!,
        },
        'ship.refit',
      );
    await moveAsset(
      tx,
      ctx.defs,
      m.id,
      1,
      { ownerType: 'character', ownerId: actor.characterId!, locType: 'ship_slot', locId: ship.id },
      'ship.refit',
    );
    await tx.query('INSERT INTO ship_fittings (ship_id, slot_id, module_id) VALUES ($1,$2,$3)', [
      ship.id,
      input.slotId,
      m.id,
    ]);
    await checkAfterRefit(tx, ctx.defs, ship.id, next);
    return done(tx, actor, { shipId: ship.id });
  },

  async 'ship.unfit'(tx, input, actor, ctx) {
    const { c, ship } = await dockedShip(tx, actor, input.shipId);
    const current = await loadShipFit(tx, ship.id);
    const occupant = current.modules.find((x) => x.slotId === input.slotId);
    if (!occupant) throw new CommandError('empty_slot', 'nothing is fitted there', 409);
    const next = computeFit(
      current.hull,
      current.modules.filter((x) => x.slotId !== input.slotId),
    );
    const to = await resolveDestination(tx, actor.characterId!, c.planet_id!, input.to);
    await moveAsset(tx, ctx.defs, occupant.assetId, 1, to, 'ship.refit');
    await checkAfterRefit(tx, ctx.defs, ship.id, next);
    return done(tx, actor, { shipId: ship.id });
  },
};
