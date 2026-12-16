import { createRng, type Outcome } from '@swmmo/shared';
import { destroyAsset, moveAsset } from './assets';
import { lockShip } from './cmdutil';
import type { Tx } from './db';
import type { GameEvent } from './events';
import { enqueueJob } from './jobs';
import { charAccount, postLedger, SYS_FEES, SYS_MINT } from './ledger';
import { notify, publicEvent } from './notify';
import type { GameContext } from './pipeline';
import { createWreck, interruptSalvage, sweepInto, wreckWhere } from './wrecks';
import { createShip } from './ships';
import { starterShip } from './defs';

/**
 * The consequence ladder (2A.6). Lowest to highest: item wear, injury, cargo loss, ship disabled,
 * ship lost (destroyed, or left as a recoverable wreck), character downed. Hard limits:
 *  - cargo and ships are only ever at risk in contested/lawless space (the caller enforces that
 *    through the encounter's security rating); safe zones and warehouses are never touched;
 *  - soulbound items, skills and reputation are never lost;
 *  - insurance pays out for the hull only, never the cargo.
 */
export type LossOutcome = Exclude<Outcome, 'escaped'>;

export async function applyAmbush(
  tx: Tx,
  ctx: GameContext,
  p: {
    characterId: number;
    shipId: number;
    planetId: number;
    outcome: LossOutcome;
    seed: string;
    at: Date;
    attacker: string;
  },
): Promise<GameEvent[]> {
  const b = ctx.defs.balance;
  const events: GameEvent[] = [];
  const ship = await lockShip(tx, p.shipId);
  const planet = ctx.galaxy.planets.find((x) => x.id === p.planetId)!;
  const cls = ctx.defs.ships.get(
    (await tx.query<{ type_id: string }>('SELECT type_id FROM assets WHERE id=$1', [p.shipId]))
      .rows[0]!.type_id,
  )!;
  const holdCount = async () =>
    Number(
      (
        await tx.query(
          `SELECT count(*)::int n FROM assets WHERE location_type='ship_hold' AND location_id=$1`,
          [p.shipId],
        )
      ).rows[0]!.n,
    );

  // Level 1, always: wear on the ship and on carried gear.
  await tx.query('UPDATE assets SET condition = GREATEST(0, condition - $2) WHERE id=$1', [
    p.shipId,
    p.outcome === 'robbed' ? 100 : 300,
  ]);
  await tx.query(
    `UPDATE assets SET condition = GREATEST(0, condition - 30)
      WHERE owner_type='character' AND owner_id=$1 AND location_type='inventory' AND kind='unique'
        AND condition IS NOT NULL AND NOT (flags ? 'soulbound')`,
    [p.characterId],
  );

  let lostCargo: number;
  const lose = async (fraction: number, label: string) => {
    if ((await holdCount()) === 0) return 0;
    const id = await createWreck(tx, ctx, p.at, {
      kind: 'debris',
      planetId: p.planetId,
      label,
      priorityCharacterId: p.characterId,
      seed: p.seed + ':debris',
    });
    const n = await sweepInto(
      tx,
      ctx.defs,
      { locType: 'ship_hold', locId: p.shipId },
      id,
      fraction,
      p.seed + ':cargo',
      'ambush.cargo_loss',
    );
    if (n === 0) await tx.query('DELETE FROM wrecks WHERE id=$1', [id]);
    return n;
  };

  let headline: string;
  let downed = false;
  if (p.outcome === 'robbed') {
    lostCargo = await lose(0.25, `Scattered cargo from a raided ${cls.name}`);
    headline = `${p.attacker} stripped part of your cargo near ${planet.name}.`;
  } else if (p.outcome === 'disabled') {
    lostCargo = await lose(0.5, `Debris from a crippled ${cls.name}`);
    await tx.query(`UPDATE ships SET status='disabled' WHERE asset_id=$1`, [p.shipId]);
    await injure(tx, p.characterId, p.at, b.injurySeconds);
    headline = `${p.attacker} crippled your ship near ${planet.name}. It needs repairs.`;
  } else {
    downed = true;
    const destroyed = createRng(`destroy:${p.seed}`).next() < b.shipDestroyChance;
    await tx.query('UPDATE characters SET active_ship_id=NULL WHERE id=$1 AND active_ship_id=$2', [
      p.characterId,
      p.shipId,
    ]);
    if (destroyed) {
      lostCargo = await lose(1, `Wreckage of a destroyed ${cls.name}`);
      lostCargo += await scatterModules(tx, ctx, p, `Components from a destroyed ${cls.name}`);
      await destroyAsset(tx, p.shipId, 1, 'ambush.ship_destroyed');
      events.push(
        ...(await payInsurance(
          tx,
          ctx,
          p.characterId,
          cls.id,
          cls.price,
          p.shipId,
          ship.insured ? ship.insured_at : null,
          p.at,
        )),
      );
      headline = `${p.attacker} destroyed your ${cls.name} near ${planet.name}.`;
    } else {
      const wreckId = await createWreck(tx, ctx, p.at, {
        kind: 'wreck',
        planetId: p.planetId,
        label: `Hulk of a ${cls.name}`,
        source: { scrap: ctx.defs.balance.scrapYield[cls.stats.hullClass], shipClass: cls.id },
        priorityCharacterId: p.characterId,
        seed: p.seed + ':hulk',
      });
      lostCargo = await sweepInto(
        tx,
        ctx.defs,
        { locType: 'ship_hold', locId: p.shipId },
        wreckId,
        1,
        p.seed + ':cargo',
        'ambush.cargo_loss',
      );
      // Fitted modules each survive into the hulk (or not); the hull is recovered stripped of the rest.
      await sweepInto(
        tx,
        ctx.defs,
        { locType: 'ship_slot', locId: p.shipId },
        wreckId,
        0.5,
        p.seed + ':fit',
        'ambush.module_loss',
      );
      const rest = await tx.query<{ id: number }>(
        `SELECT id FROM assets WHERE location_type='ship_slot' AND location_id=$1`,
        [p.shipId],
      );
      for (const m of rest.rows) await destroyAsset(tx, Number(m.id), 1, 'ambush.module_loss');
      await tx.query(`UPDATE ships SET status='disabled' WHERE asset_id=$1`, [p.shipId]);
      await moveAsset(tx, ctx.defs, p.shipId, 1, wreckWhere(wreckId), 'ambush.ship_wrecked', {
        transfer: true,
      });
      headline = `${p.attacker} wrecked your ${cls.name} near ${planet.name}. The hulk is still out there: salvage it before someone else does.`;
    }
    events.push(...(await down(tx, ctx, p.characterId, p.planetId, p.seed, p.at)));
  }
  await publicEvent(
    tx,
    'ambush',
    `A ${cls.name} was ${downed ? 'lost' : 'attacked'} near ${planet.name}.`,
    { planet: planet.slug, outcome: p.outcome },
    new Date(p.at.getTime() + b.publicLogDelaySeconds * 1000),
    p.at,
  );
  events.push(
    await notify(tx, p.characterId, 'ambush', {
      outcome: p.outcome,
      planetId: p.planetId,
      text: headline,
      cargoLost: lostCargo,
    }),
  );
  return events;
}

/** Destroyed ship: each fitted module independently survives into debris or is lost with the hull. */
async function scatterModules(
  tx: Tx,
  ctx: GameContext,
  p: { planetId: number; characterId: number; shipId: number; seed: string; at: Date },
  label: string,
): Promise<number> {
  const id = await createWreck(tx, ctx, p.at, {
    kind: 'debris',
    planetId: p.planetId,
    label,
    priorityCharacterId: p.characterId,
    seed: p.seed + ':modules',
  });
  const n = await sweepInto(
    tx,
    ctx.defs,
    { locType: 'ship_slot', locId: p.shipId },
    id,
    ctx.defs.balance.shipDestroyChance,
    p.seed + ':fit',
    'ambush.module_loss',
  );
  if (n === 0) await tx.query('DELETE FROM wrecks WHERE id=$1', [id]);
  return n;
}

async function injure(tx: Tx, characterId: number, at: Date, seconds: number) {
  await tx.query('UPDATE characters SET injured_until = $2 WHERE id=$1', [
    characterId,
    new Date(at.getTime() + seconds * 1000),
  ]);
}

/** Downs a character: out of action until the respawn job, with their carried loose gear partly dropped. */
async function down(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  planetId: number,
  seed: string,
  at: Date,
): Promise<GameEvent[]> {
  const b = ctx.defs.balance;
  await interruptSalvage(tx, ctx, characterId, at);
  const body = await createWreck(tx, ctx, at, {
    kind: 'body',
    planetId,
    label: 'Belongings left behind',
    priorityCharacterId: characterId,
    seed: seed + ':body',
  });
  const n = await sweepInto(
    tx,
    ctx.defs,
    { locType: 'inventory', locId: characterId },
    body,
    b.bodyDropFraction,
    seed + ':body',
    'downed.drop',
  );
  if (n === 0) await tx.query('DELETE FROM wrecks WHERE id=$1', [body]);
  await injure(tx, characterId, at, b.injurySeconds);
  const jobId = await enqueueJob(
    tx,
    'character.respawn',
    { characterId },
    new Date(at.getTime() + b.respawnSeconds * 1000),
    {
      uniqueKey: `respawn:${characterId}:${at.getTime()}`,
    },
  );
  await tx.query(`UPDATE characters SET status='downed', respawn_job_id=$2 WHERE id=$1`, [
    characterId,
    jobId,
  ]);
  return [];
}

/** Idempotent: acts only for the character's current downed state. */
export async function respawn(
  tx: Tx,
  ctx: GameContext,
  jobId: number,
  characterId: number,
  at: Date,
): Promise<GameEvent[]> {
  const r = await tx.query<{
    status: string;
    respawn_job_id: number | null;
    home_planet_id: number;
    credits: number;
  }>(
    'SELECT status, respawn_job_id, home_planet_id, credits FROM characters WHERE id=$1 FOR UPDATE',
    [characterId],
  );
  const c = r.rows[0];
  if (!c || c.status !== 'downed' || Number(c.respawn_job_id) !== jobId) return [];
  const home = ctx.galaxy.planets.find((p) => p.id === c.home_planet_id)!;
  const port = home.locations.find((l) => l.kind === 'spaceport')!;
  // The clinic bill is a credit sink; if you cannot pay it all you are not turned away.
  const fee = Math.min(Number(c.credits), ctx.defs.balance.medicalFee);
  if (fee > 0)
    await postLedger(tx, 'respawn.medical_fee', [
      { account: charAccount(characterId), asset: 'credits', delta: -fee },
      { account: SYS_FEES, asset: 'credits', delta: fee },
    ]);
  await tx.query(
    `UPDATE characters SET status='idle', planet_id=$2, location_id=$3, respawn_job_id=NULL WHERE id=$1`,
    [characterId, home.id, port.id],
  );
  // Never strand a player without a ship: a destroyed fleet is replaced with a basic one.
  const ships = await tx.query(
    `SELECT 1 FROM assets a JOIN ships s ON s.asset_id=a.id WHERE a.owner_type='character' AND a.owner_id=$1 LIMIT 1`,
    [characterId],
  );
  let granted = false;
  if (!ships.rowCount) {
    const id = await createShip(
      tx,
      ctx.defs,
      characterId,
      starterShip(ctx.defs).id,
      home.id,
      'respawn.replacement_ship',
    );
    await tx.query('UPDATE characters SET active_ship_id=$2 WHERE id=$1', [characterId, id]);
    granted = true;
  } else {
    await tx.query(
      `UPDATE characters SET active_ship_id = (SELECT a.id FROM assets a JOIN ships s ON s.asset_id=a.id
          WHERE a.owner_type='character' AND a.owner_id=$1 ORDER BY a.id LIMIT 1) WHERE id=$1 AND active_ship_id IS NULL`,
      [characterId],
    );
  }
  void at;
  return [
    await notify(tx, characterId, 'respawn', {
      planetId: home.id,
      fee,
      replacementShip: granted,
      text: `You wake in a clinic on ${home.name}. The bill: ${fee} credits.`,
    }),
    { characterId, event: { type: 'inventory.changed' } },
  ];
}

/** Hull-only insurance with a waiting period and a payout cooldown against fraud (2A.6). */
async function payInsurance(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  _classId: string,
  price: number,
  _shipId: number,
  insuredAt: Date | null,
  at: Date,
): Promise<GameEvent[]> {
  const b = ctx.defs.balance;
  if (!insuredAt || price <= 0) return [];
  if (insuredAt.getTime() > at.getTime() - b.insuranceWaitHours * 3600_000) return [];
  const c = (
    await tx.query<{ last_insurance_payout: Date | null }>(
      'SELECT last_insurance_payout FROM characters WHERE id=$1 FOR UPDATE',
      [characterId],
    )
  ).rows[0]!;
  if (
    c.last_insurance_payout &&
    c.last_insurance_payout.getTime() > at.getTime() - b.insurancePayoutCooldownHours * 3600_000
  )
    return [];
  const payout = Math.floor(price * b.insurancePayoutRatio);
  if (payout <= 0) return [];
  await postLedger(tx, 'insurance.payout', [
    { account: SYS_MINT, asset: 'credits', delta: -payout },
    { account: charAccount(characterId), asset: 'credits', delta: payout },
  ]);
  await tx.query('UPDATE characters SET last_insurance_payout=$2 WHERE id=$1', [characterId, at]);
  return [
    await notify(tx, characterId, 'insurance.payout', {
      payout,
      text: `Your insurer paid ${payout} credits for the lost hull.`,
    }),
  ];
}
