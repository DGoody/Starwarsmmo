import {
  ambushOutcome,
  createRng,
  resolveContest,
  withCondition,
  type Combatant,
  type ContestResult,
  type Security,
} from '@swmmo/shared';
import { createAsset } from './assets';
import { loadShipFit } from './fitting';
import { applyAmbush } from './consequences';
import type { Tx } from './db';
import type { GameEvent } from './events';
import { addReputation } from './reputation';
import { notify } from './notify';
import type { ArrivalHook } from './hooks';
import { createWreck, wreckWhere } from './wrecks';

/**
 * Encounter callers (2A.4). `logEncounter` records seed + inputs + result so every encounter can be
 * replayed with `resolveContest` and audited. Piracy is the first caller; inspection, boarding and
 * hazards plug into the same resolver.
 */
export async function logEncounter(
  tx: Tx,
  e: {
    kind: string;
    seed: string;
    characterId: number;
    jobId: number | null;
    planetId: number;
    security: Security;
    inputs: Record<string, unknown>;
    result: Record<string, unknown>;
    at: Date;
  },
): Promise<number> {
  const r = await tx.query<{ id: number }>(
    `INSERT INTO encounters (kind, seed, character_id, job_id, planet_id, security, inputs, result, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [
      e.kind,
      e.seed,
      e.characterId,
      e.jobId,
      e.planetId,
      e.security,
      JSON.stringify(e.inputs),
      JSON.stringify(e.result),
      e.at,
    ],
  );
  return Number(r.rows[0]!.id);
}

/** Replays a logged encounter from its stored inputs: used by audits and tests. */
export const replayContest = (
  inputs: { attacker: Combatant; defender: Combatant },
  seed: string,
): ContestResult => resolveContest(inputs.attacker, inputs.defender, seed);

/** Roll for a pirate ambush on arrival. Only contested and lawless routes are ever dangerous. */
export const piracyHook: ArrivalHook = async (tx, info, ctx): Promise<GameEvent[]> => {
  const b = ctx.defs.balance;
  const chance = b.piracyChance[info.worstSecurity] * ctx.config.riskScale;
  if (chance <= 0) return [];
  const seed = `piracy:${info.jobId}`;
  if (createRng(seed).next() >= chance) return [];
  const sec = info.worstSecurity === 'lawless' ? 'lawless' : 'contested';
  const ship = (
    await tx.query<{ condition: number }>('SELECT condition FROM assets WHERE id=$1', [info.shipId])
  ).rows[0]!;
  const fitStats = (await loadShipFit(tx, info.shipId)).result.ship;
  const attacker = b.pirateStats[sec];
  const defender = withCondition(fitStats.combat, ship.condition);
  const result = resolveContest(attacker, defender, seed);
  const outcome = ambushOutcome(result);
  const events: GameEvent[] = [];
  await logEncounter(tx, {
    kind: 'piracy',
    seed,
    characterId: info.characterId,
    jobId: info.jobId,
    planetId: info.toPlanetId,
    security: info.worstSecurity,
    inputs: { attacker, defender },
    result: { ...result, outcome },
    at: info.at,
  });
  if (outcome === 'escaped') {
    // Beating the pirates leaves a disabled hulk to board, with the victor's loot window.
    const rng = createRng(`${seed}:loot`);
    const hulk = await createWreck(tx, ctx, info.at, {
      kind: 'hulk',
      planetId: info.toPlanetId,
      label: 'Disabled pirate raider',
      priorityCharacterId: info.characterId,
      seed: `${seed}:hulk`,
    });
    const where = wreckWhere(hulk);
    await createAsset(
      tx,
      ctx.defs,
      { typeId: 'scrap_metal', quantity: rng.int(10, 40) },
      where,
      'pirate.loot',
    );
    if (rng.next() < 0.5)
      await createAsset(
        tx,
        ctx.defs,
        { typeId: 'medpac', quantity: rng.int(1, 3) },
        where,
        'pirate.loot',
      );
    await addReputation(tx, info.characterId, 'general', 'pirate_hunter', 1, 'repelled pirates', {
      jobId: info.jobId,
    });
    events.push(
      await notify(tx, info.characterId, 'ambush', {
        outcome,
        wreckId: hulk,
        text: 'Raiders jumped you on approach, and you drove them off. Their crippled ship drifts nearby: you can board it.',
      }),
    );
    return events;
  }
  events.push(
    ...(await applyAmbush(tx, ctx, {
      characterId: info.characterId,
      shipId: info.shipId,
      planetId: info.toPlanetId,
      outcome,
      seed,
      at: info.at,
      attacker: sec === 'lawless' ? 'Raiders' : 'Pirates',
    })),
  );
  return events;
};
