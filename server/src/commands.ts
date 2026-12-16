import {
  fuelCost,
  planTravel,
  STARTING_CREDITS,
  tripSeconds,
  worstSecurity,
  type Destination,
} from '@swmmo/shared';
import { accessibleLocation } from './access';
import { createAsset, destroyAsset, getAsset, moveAsset, typeInfo, type Where } from './assets';
import { arrivalHooks } from './hooks';
import { createShip, grantStarterKit } from './ships';
import { MAX_CHARACTERS_PER_ACCOUNT } from './auth';
import type { ShipStats } from '@swmmo/shared';
import type { Tx } from './db';
import { getCharacterView } from './characters';
import { enqueueJob, type JobHandler } from './jobs';
import { charAccount, postLedger, SYS_FEES, SYS_MINT, verifyLedger } from './ledger';
import type { GameEvent } from './events';
import { CommandError, type CommandRegistry, type GameContext } from './pipeline';

export const commands: CommandRegistry = {
  async 'character.create'(tx, input, actor, ctx) {
    const owned = await tx.query<{ n: number }>(
      'SELECT count(*)::int n FROM characters WHERE account_id=$1',
      [actor.accountId],
    );
    if (owned.rows[0]!.n >= MAX_CHARACTERS_PER_ACCOUNT)
      throw new CommandError(
        'character_limit',
        `an account can have at most ${MAX_CHARACTERS_PER_ACCOUNT} characters`,
        409,
      );
    const planet = ctx.galaxy.planets.find((p) => p.slug === input.startPlanet);
    const port = planet?.locations.find((l) => l.kind === 'spaceport');
    if (!planet || !planet.playable || !port)
      throw new CommandError('bad_planet', 'unknown or unavailable start planet');
    let id: number;
    try {
      const r = await tx.query<{ id: number }>(
        'INSERT INTO characters (account_id, name, planet_id, location_id, home_planet_id) VALUES ($1,$2,$3,$4,$3) RETURNING id',
        [actor.accountId, input.name, planet.id, port.id],
      );
      id = r.rows[0]!.id;
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new CommandError('name_taken', 'that name is taken', 409);
      throw e;
    }
    await postLedger(tx, 'character.starting_credits', [
      { account: SYS_MINT, asset: 'credits', delta: -STARTING_CREDITS },
      { account: charAccount(id), asset: 'credits', delta: STARTING_CREDITS },
    ]);
    await grantStarterKit(tx, ctx.defs, id, planet.id);
    const character = await getCharacterView(tx, id);
    return {
      result: character,
      characterId: id,
      events: [{ characterId: id, event: { type: 'hello', character } }],
    };
  },

  async 'travel.start'(tx, input, actor, ctx) {
    const c = await lockCharacter(tx, actor);
    if (c.status !== 'idle' || c.planet_id === null)
      throw new CommandError('busy', 'you are already travelling', 409);
    const dest = ctx.galaxy.planets.find((p) => p.id === input.planetId);
    if (dest && !dest.playable)
      throw new CommandError('closed_world', `${dest.name} is not open to travel yet`);
    const plan = planTravel(ctx.galaxy, c.planet_id, input.planetId);
    if (!plan) throw new CommandError('no_route', 'no route to that planet');
    if (c.active_ship_id === null) throw new CommandError('no_ship', 'you have no ship', 409);
    const ship = await lockShip(tx, c.active_ship_id);
    if (ship.location_type !== 'dock' || Number(ship.location_id) !== c.planet_id)
      throw new CommandError('ship_elsewhere', 'your ship is not here', 409);
    if (ship.status !== 'ready')
      throw new CommandError('ship_unavailable', `your ship is ${ship.status}`, 409);

    // Fuel is the travel sink: burned from the tank, replaced by buying fuel with credits.
    const fuel = fuelCost(plan.baseSeconds, ship.stats.burnRate);
    if (Number(ship.fuel) < fuel)
      throw new CommandError(
        'no_fuel',
        `this trip needs ${fuel} fuel; you have ${Number(ship.fuel)}`,
        409,
      );
    const duration = tripSeconds(
      plan.baseSeconds,
      ship.stats.hyperdriveClass,
      ctx.config.timeScale,
    );
    const startedAt = ctx.now();
    const arrivesAt = new Date(startedAt.getTime() + duration * 1000);

    const jobId = await enqueueJob(
      tx,
      'travel.arrive',
      { characterId: actor.characterId, shipId: ship.id },
      arrivesAt,
    );
    // The ship (and everything in its hold) leaves the dock; the hold's contents keep pointing at the ship.
    await moveAsset(
      tx,
      ctx.defs,
      ship.id,
      1,
      { ownerType: 'character', ownerId: actor.characterId!, locType: 'transit', locId: jobId },
      'travel.depart',
    );
    await tx.query(
      `UPDATE ships SET fuel = fuel - $2, status='traveling', crew_character_id=$3, travel_job_id=$4 WHERE asset_id=$1`,
      [ship.id, fuel, actor.characterId, jobId],
    );
    await tx.query(
      `UPDATE characters SET status='traveling', planet_id=NULL, location_id=NULL,
         travel_from_planet=$2, travel_to_planet=$3, travel_started_at=$4, travel_arrives_at=$5,
         travel_path=$6, travel_job_id=$7 WHERE id=$1`,
      [
        actor.characterId,
        c.planet_id,
        input.planetId,
        startedAt,
        arrivesAt,
        JSON.stringify(plan.systemPath),
        jobId,
      ],
    );
    const character = await getCharacterView(tx, actor.characterId!);
    return {
      result: character,
      events: [
        {
          characterId: actor.characterId!,
          event: { type: 'travel.started', character: character! },
        },
      ],
    };
  },

  async 'ship.buy'(tx, input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    const planet = ctx.galaxy.planets.find((p) => p.id === c.planet_id)!;
    const cls = ctx.defs.ships.get(input.classId);
    if (!cls || cls.starter || !cls.soldAt.includes(planet.slug))
      throw new CommandError('not_for_sale', `no shipyard here sells that`, 409);
    await postLedger(
      tx,
      'ship.buy',
      [
        { account: charAccount(actor.characterId!), asset: 'credits', delta: -cls.price },
        { account: `npc:shipyard:${planet.slug}`, asset: 'credits', delta: cls.price },
      ],
      { classId: cls.id, planet: planet.slug },
    );
    const shipId = await createShip(
      tx,
      ctx.defs,
      actor.characterId!,
      cls.id,
      planet.id,
      'ship.buy',
    );
    if (c.active_ship_id === null)
      await tx.query('UPDATE characters SET active_ship_id=$2 WHERE id=$1', [
        actor.characterId,
        shipId,
      ]);
    return done(tx, actor, { shipId });
  },

  async 'ship.refuel'(tx, input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    if (c.active_ship_id === null) throw new CommandError('no_ship', 'you have no ship', 409);
    const ship = await lockShip(tx, c.active_ship_id);
    if (ship.location_type !== 'dock' || Number(ship.location_id) !== c.planet_id)
      throw new CommandError('ship_elsewhere', 'your ship is not here', 409);
    const room = Math.floor(ship.stats.fuelCapacity - Number(ship.fuel));
    const units = Math.min(input.units ?? room, room);
    if (units < 1) throw new CommandError('tank_full', 'the tank is already full', 409);
    const cost = units * ctx.defs.balance.refuelPricePerUnit;
    await postLedger(
      tx,
      'ship.refuel',
      [
        { account: charAccount(actor.characterId!), asset: 'credits', delta: -cost },
        { account: SYS_FEES, asset: 'credits', delta: cost },
      ],
      { shipId: ship.id, units },
    );
    await tx.query('UPDATE ships SET fuel = fuel + $2 WHERE asset_id=$1', [ship.id, units]);
    return done(tx, actor, { units, cost });
  },

  async 'ship.select'(tx, input, actor) {
    const c = await lockIdle(tx, actor);
    const a = await getAsset(tx, input.shipId);
    if (!a || a.owner_type !== 'character' || Number(a.owner_id) !== actor.characterId)
      throw new CommandError('not_yours', 'that is not your ship', 409);
    const ship = await lockShip(tx, a.id).catch(() => null);
    if (!ship) throw new CommandError('not_yours', 'that is not a ship', 409);
    if (
      ship.location_type !== 'dock' ||
      Number(ship.location_id) !== c.planet_id ||
      ship.status !== 'ready'
    )
      throw new CommandError('ship_elsewhere', 'that ship is not here and ready', 409);
    await tx.query('UPDATE characters SET active_ship_id=$2 WHERE id=$1', [
      actor.characterId,
      a.id,
    ]);
    return done(tx, actor, { shipId: a.id });
  },

  async 'asset.move'(tx, input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    const a = await getAsset(tx, input.assetId);
    if (!a || a.owner_type !== 'character' || Number(a.owner_id) !== actor.characterId)
      throw new CommandError('not_yours', 'that is not yours', 409);
    if (
      !(await accessibleLocation(
        tx,
        actor.characterId!,
        c.planet_id,
        a.location_type,
        Number(a.location_id),
      ))
    )
      throw new CommandError('unreachable', 'you cannot reach that from here', 409);
    const to = await resolveDestination(tx, actor.characterId!, c.planet_id!, input.to);
    await moveAsset(tx, ctx.defs, a.id, input.quantity, to, 'asset.move');
    return done(tx, actor, {});
  },

  async 'vendor.buy'(tx, input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    const planet = ctx.galaxy.planets.find((p) => p.id === c.planet_id)!;
    const def = ctx.defs.items.get(input.itemId);
    if (!def || def.basePrice === undefined || !def.vendors.includes(planet.slug))
      throw new CommandError('not_for_sale', 'nobody here sells that', 409);
    if (def.kind === 'unique' && input.quantity > 10)
      throw new CommandError('too_many', 'buy at most 10 of a unique item at once', 409);
    const to = await resolveDestination(tx, actor.characterId!, c.planet_id!, input.to);
    const cost = def.basePrice * input.quantity;
    await postLedger(
      tx,
      'vendor.buy',
      [
        { account: charAccount(actor.characterId!), asset: 'credits', delta: -cost },
        { account: SYS_FEES, asset: 'credits', delta: cost },
      ],
      { itemId: def.id, quantity: input.quantity, planet: planet.slug },
    );
    if (def.kind === 'stack')
      await createAsset(
        tx,
        ctx.defs,
        { typeId: def.id, quantity: input.quantity },
        to,
        'vendor.buy',
      );
    else
      for (let n = 0; n < input.quantity; n++)
        await createAsset(tx, ctx.defs, { typeId: def.id }, to, 'vendor.buy');
    return done(tx, actor, { cost });
  },

  async 'vendor.sell'(tx, input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    const a = await getAsset(tx, input.assetId);
    if (!a || a.owner_type !== 'character' || Number(a.owner_id) !== actor.characterId)
      throw new CommandError('not_yours', 'that is not yours', 409);
    if (
      !(await accessibleLocation(
        tx,
        actor.characterId!,
        c.planet_id,
        a.location_type,
        Number(a.location_id),
      ))
    )
      throw new CommandError('unreachable', 'you cannot reach that from here', 409);
    if (a.flags.soulbound) throw new CommandError('soulbound', 'that item is soulbound', 409);
    const def = ctx.defs.items.get(a.type_id);
    if (!def || def.basePrice === undefined || typeInfo(ctx.defs, a.type_id).isShip)
      throw new CommandError('no_buyer', 'nobody wants that', 409);
    if (def.contraband) {
      const planet = ctx.galaxy.planets.find((p) => p.id === c.planet_id)!;
      const sec = ctx.galaxy.systems.find((x) => x.id === planet.systemId)!.security;
      if (sec === 'safe' || sec === 'regulated')
        throw new CommandError('contraband', 'nobody here will touch that', 409);
    }
    const qty = Math.min(input.quantity, Number(a.quantity));
    const wear = a.condition === null ? 1 : a.condition / 1000;
    const price = Math.floor(def.basePrice * ctx.defs.balance.vendorSellRatio * qty * wear);
    await destroyAsset(tx, a.id, qty, 'vendor.sell');
    if (price > 0)
      await postLedger(
        tx,
        'vendor.sell',
        [
          { account: SYS_MINT, asset: 'credits', delta: -price },
          { account: charAccount(actor.characterId!), asset: 'credits', delta: price },
        ],
        { itemId: def.id, quantity: qty },
      );
    return done(tx, actor, { price });
  },
};

interface LockedCharacter {
  status: string;
  planet_id: number | null;
  active_ship_id: number | null;
}

async function lockCharacter(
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

async function lockIdle(tx: Tx, actor: { characterId: number | null }): Promise<LockedCharacter> {
  const c = await lockCharacter(tx, actor);
  if (c.status !== 'idle' || c.planet_id === null)
    throw new CommandError('busy', 'you cannot do that while travelling', 409);
  return c;
}

interface LockedShip {
  id: number;
  location_type: string;
  location_id: number;
  status: 'ready' | 'traveling' | 'disabled';
  fuel: string;
  stats: ShipStats;
}

async function lockShip(tx: Tx, shipId: number): Promise<LockedShip> {
  const r = await tx.query<LockedShip>(
    `SELECT a.id, a.location_type, a.location_id, a.stats, s.status, s.fuel
       FROM assets a JOIN ships s ON s.asset_id = a.id WHERE a.id=$1 FOR UPDATE OF a, s`,
    [shipId],
  );
  if (!r.rows[0]) throw new CommandError('no_ship', 'no such ship', 404);
  return r.rows[0];
}

async function resolveDestination(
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

async function done(tx: Tx, actor: { characterId: number | null }, extra: Record<string, unknown>) {
  const character = await getCharacterView(tx, actor.characterId!);
  return {
    result: { character, ...extra },
    events: [
      { characterId: actor.characterId!, event: { type: 'inventory.changed' as const } },
      { characterId: actor.characterId!, event: { type: 'hello' as const, character } },
    ],
  };
}

const DAY_MS = 24 * 3600 * 1000;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Schedules tomorrow's reconciliation (idempotent: one job per UTC day). */
export async function scheduleReconcile(tx: Tx, at: Date): Promise<void> {
  await enqueueJob(tx, 'ledger.reconcile', {}, at, {
    uniqueKey: `ledger.reconcile:${dayKey(at)}`,
    priority: -10,
  });
}

export const jobHandlers: Record<string, JobHandler<GameContext>> = {
  /** Recomputes balances from the ledger and alerts on drift (2A.20). Reschedules itself daily. */
  async 'ledger.reconcile'(tx, job) {
    const report = await verifyLedger(tx);
    if (!report.ok) {
      await tx.query(`INSERT INTO system_alerts (kind, detail) VALUES ('ledger_drift', $1)`, [
        JSON.stringify({ problems: report.problems, at: job.run_at }),
      ]);
      console.error('LEDGER RECONCILIATION FAILED', report.problems);
    }
    await scheduleReconcile(tx, new Date(job.run_at.getTime() + DAY_MS));
    return [];
  },

  /** Idempotent: only acts if this exact job is still the character's active trip. */
  async 'travel.arrive'(tx, job, ctx) {
    const characterId = Number(job.payload.characterId);
    const shipId = Number(job.payload.shipId);
    const r = await tx.query<{
      status: string;
      travel_from_planet: number;
      travel_to_planet: number;
      travel_job_id: number;
      travel_path: number[];
    }>(
      `SELECT status, travel_from_planet, travel_to_planet, travel_job_id, travel_path
         FROM characters WHERE id=$1 FOR UPDATE`,
      [characterId],
    );
    const c = r.rows[0];
    if (!c || c.status !== 'traveling' || c.travel_job_id !== job.id) return [];
    const planet = ctx.galaxy.planets.find((p) => p.id === c.travel_to_planet)!;
    const port = planet.locations.find((l) => l.kind === 'spaceport')!;
    await moveAsset(
      tx,
      ctx.defs,
      shipId,
      1,
      { ownerType: 'character', ownerId: characterId, locType: 'dock', locId: planet.id },
      'travel.arrive',
    );
    await tx.query(
      `UPDATE ships SET status='ready', travel_job_id=NULL, crew_character_id=NULL WHERE asset_id=$1`,
      [shipId],
    );
    await tx.query(
      `UPDATE characters SET status='idle', planet_id=$2, location_id=$3,
         travel_from_planet=NULL, travel_to_planet=NULL, travel_started_at=NULL,
         travel_arrives_at=NULL, travel_path=NULL, travel_job_id=NULL WHERE id=$1`,
      [characterId, planet.id, port.id],
    );
    const events: GameEvent[] = [];
    // Risk hooks (encounters, inspections, hazards) run at the trip's scheduled arrival time.
    for (const hook of arrivalHooks)
      events.push(
        ...(await hook(
          tx,
          {
            characterId,
            shipId,
            fromPlanetId: c.travel_from_planet,
            toPlanetId: planet.id,
            systemPath: c.travel_path,
            worstSecurity: worstSecurity(ctx.galaxy, c.travel_path),
            at: job.run_at,
            jobId: job.id,
          },
          ctx,
        )),
      );
    const character = (await getCharacterView(tx, characterId))!;
    return [
      { characterId, event: { type: 'travel.arrived', character, planetName: planet.name } },
      { characterId, event: { type: 'inventory.changed' } },
      ...events,
    ];
  },
};
