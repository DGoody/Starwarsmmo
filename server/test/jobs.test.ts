import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Scheduler, enqueueJob, logicalNow, type JobHandler } from '../src/jobs';
import { jobHandlers } from '../src/commands';
import { withTx } from '../src/db';
import type { GameContext } from '../src/pipeline';
import { verifyLedger } from '../src/ledger';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

const planetId = (slug: string) => w.ctx.galaxy.planets.find((p) => p.slug === slug)!.id;

async function startTrip() {
  const p = await w.newPlayer();
  await w.cmd({ accountId: p.accountId, characterId: p.characterId }, 'travel.start', {
    planetId: planetId('tatooine'),
  });
  w.advance(100000);
  return p;
}

describe('job processing', () => {
  it('a crash mid-job rolls everything back; a restarted scheduler applies it exactly once', async () => {
    await startTrip();
    // First "process" dies after the handler has mutated state but before commit.
    const crashing: Record<string, JobHandler<GameContext>> = {
      'travel.arrive': async (tx, job, ctx) => {
        await jobHandlers['travel.arrive']!(tx, job, ctx);
        throw new Error('simulated crash');
      },
    };
    const dying = new Scheduler(w.db, crashing, w.ctx, w.hub, w.ctx.now);
    expect(await dying.runDue()).toBe(0);
    let row = (await w.db.query('SELECT status FROM characters')).rows[0];
    expect(row.status).toBe('traveling'); // handler effects rolled back
    expect(
      (await w.db.query('SELECT status, attempts, last_error FROM jobs')).rows[0],
    ).toMatchObject({ status: 'pending', attempts: 1, last_error: 'simulated crash' });
    expect(w.events.some((e) => e.event.type === 'travel.arrived')).toBe(false);

    // Retry is delayed by backoff; "restart" after it elapses.
    w.advance(60);
    const restarted = w.scheduler();
    expect(await restarted.runDue()).toBe(1);
    row = (await w.db.query('SELECT status FROM characters')).rows[0];
    expect(row.status).toBe('idle');
    // Running again, or from yet another scheduler, does nothing.
    expect(await restarted.runDue()).toBe(0);
    expect(await w.scheduler().runDue()).toBe(0);
    expect(w.events.filter((e) => e.event.type === 'travel.arrived')).toHaveLength(1);
  });

  it('jobs that came due while the server was down run on next boot', async () => {
    await startTrip(); // clock jumped far past arrival, nothing was running
    expect(await w.scheduler().runDue()).toBe(1);
    expect((await w.db.query('SELECT status FROM characters')).rows[0].status).toBe('idle');
  });

  it('handler is idempotent if invoked again for an already-processed job', async () => {
    await startTrip();
    await w.scheduler().runDue();
    const job = (await w.db.query('SELECT id, type, payload, run_at, attempts FROM jobs')).rows[0];
    const events = await withTx(w.db, (tx) => jobHandlers['travel.arrive']!(tx, job, w.ctx));
    expect(events).toEqual([]);
  });

  it('concurrent schedulers never double-process a job', async () => {
    await Promise.all(Array.from({ length: 5 }, () => startTrip()));
    const counts = await Promise.all(Array.from({ length: 4 }, () => w.scheduler().runDue()));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(5);
    expect(w.events.filter((e) => e.event.type === 'travel.arrived')).toHaveLength(5);
    expect(
      (await w.db.query(`SELECT count(*)::int n FROM characters WHERE status='idle'`)).rows[0].n,
    ).toBe(5);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('a stale job cannot move a character who has since started another trip', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    await w.cmd(actor, 'travel.start', { planetId: planetId('tatooine') });
    const stale = await withTx(w.db, (tx) =>
      enqueueJob(tx, 'travel.arrive', { characterId: p.characterId }, new Date(w.clock.t)),
    );
    expect(stale).toBeGreaterThan(0);
    expect(await w.scheduler().runDue()).toBe(1); // stale job runs...
    expect((await w.db.query('SELECT status FROM characters')).rows[0].status).toBe('traveling'); // ...but is a no-op
  });

  it('gives up on a permanently failing job after 5 attempts', async () => {
    await withTx(w.db, (tx) => enqueueJob(tx, 'nope', {}, new Date(w.clock.t)));
    const s = w.scheduler();
    for (let i = 0; i < 6; i++) {
      await s.runDue();
      w.advance(3600);
    }
    expect((await w.db.query('SELECT status, attempts FROM jobs')).rows[0]).toMatchObject({
      status: 'failed',
      attempts: 5,
    });
  });
});

describe('scheduler ordering, keys and limits (2A.8)', () => {
  const at = () => new Date(w.clock.t);
  const record = (log: string[]): Record<string, JobHandler<GameContext>> => ({
    t: async (_tx, job) => {
      log.push(`${job.payload.n}`);
      return [];
    },
  });

  it('runs jobs by run_at, then priority', async () => {
    const log: string[] = [];
    await withTx(w.db, async (tx) => {
      await enqueueJob(tx, 't', { n: 'late' }, new Date(w.clock.t + 2000));
      await enqueueJob(tx, 't', { n: 'low' }, at(), { priority: 0 });
      await enqueueJob(tx, 't', { n: 'high' }, at(), { priority: 5 });
      await enqueueJob(tx, 't', { n: 'early' }, new Date(w.clock.t - 5000));
    });
    w.advance(10);
    await new Scheduler(w.db, record(log), w.ctx, w.hub, w.ctx.now).runDue();
    expect(log).toEqual(['early', 'high', 'low', 'late']);
  });

  it('unique keys prevent double-scheduling', async () => {
    const ids = await withTx(w.db, async (tx) => [
      await enqueueJob(tx, 't', { n: 1 }, at(), { uniqueKey: 'nightly:2026-01-01' }),
      await enqueueJob(tx, 't', { n: 2 }, at(), { uniqueKey: 'nightly:2026-01-01' }),
    ]);
    expect(ids[0]).toBe(ids[1]);
    expect((await w.db.query('SELECT count(*)::int n FROM jobs')).rows[0].n).toBe(1);
  });

  it('applies per-account and per-type limits per pass, and the rest run next pass', async () => {
    const log: string[] = [];
    await withTx(w.db, async (tx) => {
      for (let i = 0; i < 5; i++) await enqueueJob(tx, 't', { n: `a${i}` }, at(), { accountId: 1 });
      await enqueueJob(tx, 't', { n: 'b0' }, at(), { accountId: 2 });
    });
    w.advance(1);
    const s = new Scheduler(w.db, record(log), w.ctx, w.hub, w.ctx.now);
    expect(await s.runDue({ perAccountMax: 2 })).toBe(3); // 2 from account 1, 1 from account 2
    expect(await s.runDue({ perAccountMax: 2 })).toBe(2);
    expect(await s.runDue({ perAccountMax: 2 })).toBe(1);
    expect(log).toHaveLength(6);
    expect(await s.runDue({ maxJobs: 1 })).toBe(0);
  });

  it('handlers see logical time (run_at), not wall-clock, after downtime', async () => {
    const seen: number[] = [];
    const handlers: Record<string, JobHandler<GameContext>> = {
      t: async (_tx, job) => {
        seen.push(logicalNow(job).getTime());
        return [];
      },
    };
    const due = w.clock.t + 1000;
    await withTx(w.db, (tx) => enqueueJob(tx, 't', {}, new Date(due)));
    w.advance(3 * 24 * 3600); // three days of downtime
    await new Scheduler(w.db, handlers, w.ctx, w.hub, w.ctx.now).runDue();
    expect(seen).toEqual([due]);
    expect(w.clock.t).toBeGreaterThan(due + 24 * 3600 * 1000);
  });

  it('processes a backlog after downtime in original order', async () => {
    const log: string[] = [];
    await withTx(w.db, async (tx) => {
      for (const [i, off] of [
        [3, 3000],
        [1, 1000],
        [2, 2000],
      ] as const) {
        await enqueueJob(tx, 't', { n: String(i) }, new Date(w.clock.t + off));
      }
    });
    w.advance(86400);
    await new Scheduler(w.db, record(log), w.ctx, w.hub, w.ctx.now).runDue();
    expect(log).toEqual(['1', '2', '3']);
  });
});
