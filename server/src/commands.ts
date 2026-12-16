import { planTravel, scaledSeconds, STARTING_CREDITS } from '@swmmo/shared';
import { MAX_CHARACTERS_PER_ACCOUNT } from './auth';
import type { Tx } from './db';
import { getCharacterView } from './characters';
import { enqueueJob, type JobHandler } from './jobs';
import { charAccount, postLedger, SYS_FEES, SYS_MINT, verifyLedger } from './ledger';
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
    const character = await getCharacterView(tx, id);
    return {
      result: character,
      characterId: id,
      events: [{ characterId: id, event: { type: 'hello', character } }],
    };
  },

  async 'travel.start'(tx, input, actor, ctx) {
    if (actor.characterId === null)
      throw new CommandError('no_character', 'create a character first', 409);
    // Lock the character row: serialises concurrent travel/credit changes for this player.
    const r = await tx.query<{ status: string; planet_id: number | null }>(
      'SELECT status, planet_id FROM characters WHERE id=$1 FOR UPDATE',
      [actor.characterId],
    );
    const c = r.rows[0]!;
    if (c.status !== 'idle' || c.planet_id === null)
      throw new CommandError('busy', 'you are already travelling', 409);
    const dest = ctx.galaxy.planets.find((p) => p.id === input.planetId);
    if (dest && !dest.playable)
      throw new CommandError('closed_world', `${dest.name} is not open to travel yet`);
    const plan = planTravel(ctx.galaxy, c.planet_id, input.planetId);
    if (!plan) throw new CommandError('no_route', 'no route to that planet');

    const duration = scaledSeconds(plan.baseSeconds, ctx.config.timeScale);
    const startedAt = ctx.now();
    const arrivesAt = new Date(startedAt.getTime() + duration * 1000);

    await postLedger(
      tx,
      'travel.fee',
      [
        { account: charAccount(actor.characterId), asset: 'credits', delta: -plan.fee },
        { account: SYS_FEES, asset: 'credits', delta: plan.fee },
      ],
      { from: c.planet_id, to: input.planetId },
    );
    const jobId = await enqueueJob(
      tx,
      'travel.arrive',
      { characterId: actor.characterId },
      arrivesAt,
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
    const character = await getCharacterView(tx, actor.characterId);
    return {
      result: character,
      events: [
        {
          characterId: actor.characterId,
          event: { type: 'travel.started', character: character! },
        },
      ],
    };
  },
};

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
    const r = await tx.query<{ status: string; travel_to_planet: number; travel_job_id: number }>(
      'SELECT status, travel_to_planet, travel_job_id FROM characters WHERE id=$1 FOR UPDATE',
      [characterId],
    );
    const c = r.rows[0];
    if (!c || c.status !== 'traveling' || c.travel_job_id !== job.id) return [];
    const planet = ctx.galaxy.planets.find((p) => p.id === c.travel_to_planet)!;
    const port = planet.locations.find((l) => l.kind === 'spaceport')!;
    await tx.query(
      `UPDATE characters SET status='idle', planet_id=$2, location_id=$3,
         travel_from_planet=NULL, travel_to_planet=NULL, travel_started_at=NULL,
         travel_arrives_at=NULL, travel_path=NULL, travel_job_id=NULL WHERE id=$1`,
      [characterId, planet.id, port.id],
    );
    const character = (await getCharacterView(tx, characterId))!;
    return [{ characterId, event: { type: 'travel.arrived', character, planetName: planet.name } }];
  },
};
