import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { fuelCost, planTravel } from '@swmmo/shared';
import { ledgerBalance, SYS_FEES, verifyLedger } from '../src/ledger';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

const planetId = (slug: string) => w.ctx.galaxy.planets.find((p) => p.slug === slug)!.id;

describe('travel command', () => {
  it('every pair of playable planets has a route', () => {
    const open = w.ctx.galaxy.planets.filter((p) => p.playable);
    expect(open.length).toBeGreaterThanOrEqual(13);
    for (const a of open)
      for (const b of open) {
        if (a.id !== b.id)
          expect(planTravel(w.ctx.galaxy, a.id, b.id), `${a.slug}->${b.slug}`).not.toBeNull();
      }
  });

  it('burns fuel (not credits), schedules a job, and arrives on time', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    const started = (await w.cmd(actor, 'travel.start', { planetId: planetId('tatooine') })) as {
      status: string;
      credits: number;
      ship: { fuel: number; fuelCapacity: number } | null;
      travel: { arrivesAt: string };
    };
    expect(started.status).toBe('traveling');
    expect(started.credits).toBe(5000); // fuel is the sink now, not a credit fee
    expect(started.ship!.fuel).toBeLessThan(started.ship!.fuelCapacity);
    expect(await ledgerBalance(w.db, SYS_FEES)).toBe(0);

    const eta = Date.parse(started.travel.arrivesAt) - w.clock.t;
    expect(eta).toBeGreaterThan(0);

    const s = w.scheduler();
    w.advance(eta / 1000 - 1);
    expect(await s.runDue()).toBe(0); // not due yet
    w.advance(2);
    expect(await s.runDue()).toBe(1);

    const row = (await w.db.query('SELECT status, planet_id FROM characters')).rows[0];
    expect(row).toMatchObject({ status: 'idle', planet_id: planetId('tatooine') });
    expect(w.events.map((e) => e.event.type)).toEqual([
      'hello',
      'travel.started',
      'travel.arrived',
      'inventory.changed',
    ]);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('refuses travel to worlds that are not open yet, and bad start planets', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    await expect(
      w.cmd(actor, 'travel.start', { planetId: planetId('hoth') }),
    ).rejects.toMatchObject({ code: 'closed_world' });
    await expect(w.newPlayer('Closed World', 'hoth')).rejects.toMatchObject({
      code: 'bad_planet',
    });
  });

  it('rejects travel while already travelling, same-planet, unknown planet and bad payloads', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    await expect(
      w.cmd(actor, 'travel.start', { planetId: planetId('corellia') }),
    ).rejects.toMatchObject({ code: 'no_route' });
    await expect(w.cmd(actor, 'travel.start', { planetId: 9999 })).rejects.toMatchObject({
      code: 'no_route',
    });
    await expect(w.cmd(actor, 'travel.start', { planetId: 'x' })).rejects.toMatchObject({
      code: 'invalid_payload',
    });
    await w.cmd(actor, 'travel.start', { planetId: planetId('nar-shaddaa') });
    await expect(
      w.cmd(actor, 'travel.start', { planetId: planetId('tatooine') }),
    ).rejects.toMatchObject({ code: 'busy' });
  });

  it('rejects travel without enough fuel, with no side effects', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    await w.db.query('UPDATE ships SET fuel = 1');
    await expect(
      w.cmd(actor, 'travel.start', { planetId: planetId('tatooine') }),
    ).rejects.toMatchObject({ code: 'no_fuel' });
    expect((await w.db.query('SELECT status FROM characters')).rows[0].status).toBe('idle');
    expect((await w.db.query('SELECT count(*)::int n FROM jobs')).rows[0].n).toBe(0);
  });

  it('enforces unique names', async () => {
    await w.newPlayer('Han Soloway');
    await expect(w.newPlayer('han soloway')).rejects.toMatchObject({ code: 'name_taken' });
  });

  it('concurrent travel commands from one character start exactly one trip', async () => {
    const p = await w.newPlayer();
    const actor = { accountId: p.accountId, characterId: p.characterId };
    const rs = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        w.cmd(actor, 'travel.start', { planetId: planetId('tatooine') }),
      ),
    );
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await w.db.query('SELECT count(*)::int n FROM jobs')).rows[0].n).toBe(1);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });
});

describe('fuel', () => {
  it('every ship class can fly every playable route on one tank', () => {
    const open = w.ctx.galaxy.planets.filter((p) => p.playable);
    for (const [id, cls] of w.ctx.defs.ships)
      for (const a of open)
        for (const b of open) {
          if (a.id === b.id) continue;
          const plan = planTravel(w.ctx.galaxy, a.id, b.id)!;
          expect(
            fuelCost(plan.baseSeconds, cls.stats.burnRate),
            `${id} ${a.slug}->${b.slug}`,
          ).toBeLessThanOrEqual(cls.stats.fuelCapacity);
        }
  });
});
