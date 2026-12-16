import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { RateLimiter } from '../src/ratelimit';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

async function register(app: ReturnType<typeof buildApp>, name = 'pilot1') {
  const r = await app.inject({
    method: 'POST',
    url: '/api/register',
    payload: { username: name, password: 'password123' },
  });
  expect(r.statusCode).toBe(201);
  return r.json().token as string;
}
const command = (
  app: ReturnType<typeof buildApp>,
  token: string,
  type: string,
  payload: unknown,
  character?: number,
) =>
  app.inject({
    method: 'POST',
    url: '/api/command',
    headers: {
      authorization: `Bearer ${token}`,
      ...(character ? { 'x-character-id': String(character) } : {}),
    },
    payload: { type, payload },
  });

describe('accounts and characters (2A.7)', () => {
  it('allows 3 characters per account, each with its own wallet, and refuses a 4th', async () => {
    const app = buildApp(w.ctx, w.hub, { rateLimit: false });
    const token = await register(app);
    const ids: number[] = [];
    for (const name of ['Alpha One', 'Beta Two', 'Gamma Three']) {
      const r = await command(app, token, 'character.create', { name, startPlanet: 'corellia' });
      expect(r.statusCode).toBe(200);
      ids.push(r.json().id);
    }
    const fourth = await command(app, token, 'character.create', {
      name: 'Delta Four',
      startPlanet: 'corellia',
    });
    expect(fourth.statusCode).toBe(409);
    expect(fourth.json().error).toBe('character_limit');

    const me = (
      await app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { authorization: `Bearer ${token}`, 'x-character-id': String(ids[1]) },
      })
    ).json();
    expect(me.characters).toHaveLength(3);
    expect(me.character.id).toBe(ids[1]); // header selects the active character
    expect(me.characters.every((c: { credits: number }) => c.credits === 5000)).toBe(true); // separate wallets
  });

  it("cannot act as, or select, another account's character", async () => {
    const app = buildApp(w.ctx, w.hub, { rateLimit: false });
    const t1 = await register(app, 'pilot1');
    const t2 = await register(app, 'pilot2');
    const mine = (
      await command(app, t1, 'character.create', { name: 'Mine Only', startPlanet: 'corellia' })
    ).json().id;
    const theirs = (
      await command(app, t2, 'character.create', { name: 'Theirs Only', startPlanet: 'corellia' })
    ).json().id;
    const me = (
      await app.inject({
        method: 'GET',
        url: '/api/me',
        headers: { authorization: `Bearer ${t1}`, 'x-character-id': String(theirs) },
      })
    ).json();
    expect(me.character.id).toBe(mine); // foreign id ignored, falls back to own
  });
});

describe('audit trail and rate limits (2A.17)', () => {
  it('logs every command with a hashed IP, never the raw address', async () => {
    const app = buildApp(w.ctx, w.hub, { rateLimit: false });
    const token = await register(app);
    await command(app, token, 'character.create', { name: 'Audited One', startPlanet: 'corellia' });
    const row = (await w.db.query('SELECT type, payload, ip_hash FROM command_log')).rows[0];
    expect(row.type).toBe('character.create');
    expect(row.ip_hash).toMatch(/^[0-9a-f]{24}$/);
    expect(JSON.stringify(row)).not.toContain('127.0.0.1');
  });

  it('rate-limits the command endpoint per account', async () => {
    const app = buildApp(w.ctx, w.hub);
    const token = await register(app);
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await command(app, token, 'nonsense', {})).statusCode);
    expect(codes).toContain(429);
    expect(codes[0]).not.toBe(429);
  });

  it('rate-limits registration per IP', async () => {
    const app = buildApp(w.ctx, w.hub);
    const codes: number[] = [];
    for (let i = 0; i < 14; i++)
      codes.push(
        (
          await app.inject({
            method: 'POST',
            url: '/api/register',
            payload: { username: `user${i}x`, password: 'password123' },
          })
        ).statusCode,
      );
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
  });

  it('token bucket refills over time', () => {
    let t = 0;
    const l = new RateLimiter(2, 1, () => t);
    expect([l.take('a'), l.take('a'), l.take('a')]).toEqual([true, true, false]);
    t = 1500;
    expect(l.take('a')).toBe(true);
    expect(l.take('b')).toBe(true); // keys are independent
  });
});

describe('operations (2A.20)', () => {
  it('reports health and job-queue metrics', async () => {
    const app = buildApp(w.ctx, w.hub, { rateLimit: false });
    const p = await w.newPlayer();
    await w.cmd(p, 'travel.start', {
      planetId: w.ctx.galaxy.planets.find((x) => x.slug === 'tatooine')!.id,
    });
    w.advance(100000);
    const h = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(h).toMatchObject({
      ok: true,
      maintenance: false,
      jobs: { pending: 1, overdue: 1, failed: 0 },
    });
    expect(h.jobs.oldestOverdueSeconds).toBeGreaterThan(0);
  });

  it('maintenance mode refuses commands but keeps reads and health up', async () => {
    w.ctx.config.maintenance = true;
    const app = buildApp(w.ctx, w.hub, { rateLimit: false });
    const token = await register(app);
    const r = await command(app, token, 'character.create', {
      name: 'Blocked One',
      startPlanet: 'corellia',
    });
    expect(r.statusCode).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/galaxy' })).statusCode).toBe(200);
  });
});
