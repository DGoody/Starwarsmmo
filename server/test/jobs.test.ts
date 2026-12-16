import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Scheduler, enqueueJob, type JobHandler } from '../src/jobs';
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
