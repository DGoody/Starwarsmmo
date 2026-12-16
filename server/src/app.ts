import { loadShipFit } from './fitting';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { CommandType, ServerEvent } from '@swmmo/shared';
import { authenticate, createSession, hashIp, hashPassword, verifyPassword } from './auth';
import { getCharacterView, listCharacterViews } from './characters';
import { RateLimiter } from './ratelimit';
import { inventoryView } from './ships';
import { listNotifications, listPublicEvents } from './notify';
import { allStandings } from './reputation';
import { wrecksAt } from './wrecks';
import { withTx } from './db';
import { commands } from './commands';
import { CommandError, runCommand, type GameContext } from './pipeline';
import type { Hub } from './events';

const credsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(24)
    .regex(/^[A-Za-z0-9_.-]+$/),
  password: z.string().min(8).max(200),
});

export interface AppOptions {
  /** Disable rate limiting (tests that hammer the API). */
  rateLimit?: boolean;
}

export function buildApp(ctx: GameContext, hub: Hub, opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = ctx.db;

  app.register(websocket);

  // Rate limits (2A.17): strict on auth per IP, moderate on commands per account, loose elsewhere.
  const authLimit = new RateLimiter(10, 0.2);
  const cmdLimit = new RateLimiter(20, 10);
  const readLimit = new RateLimiter(60, 30);
  app.addHook('onRequest', async (req, reply) => {
    if (opts.rateLimit === false || !req.url.startsWith('/api/')) return;
    const route = req.url.split('?')[0]!;
    const who = req.headers.authorization ?? req.ip;
    const limiter =
      route === '/api/login' || route === '/api/register'
        ? authLimit
        : route === '/api/command'
          ? cmdLimit
          : readLimit;
    const key = limiter === authLimit ? req.ip : `${who}`;
    if (!limiter.take(key))
      return reply.status(429).send({ error: 'rate_limited', message: 'slow down' });
  });

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof CommandError)
      return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof z.ZodError)
      return reply.status(400).send({ error: 'invalid', message: err.issues[0]?.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500)
      return reply.status(e.statusCode).send({ error: 'bad_request', message: e.message });
    console.error(err);
    return reply.status(500).send({ error: 'internal', message: 'internal error' });
  });

  const bearer = (header: string | undefined) => header?.replace(/^Bearer /, '');
  const wantedCharacter = (h: string | string[] | undefined) => {
    const n = Number(Array.isArray(h) ? h[0] : h);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  async function requireAuth(headers: {
    authorization?: string;
    'x-character-id'?: string | string[];
  }) {
    const a = await authenticate(
      db,
      bearer(headers.authorization),
      wantedCharacter(headers['x-character-id']),
    );
    if (!a) throw new CommandError('unauthorized', 'login required', 401);
    return a;
  }

  app.post('/api/register', async (req, reply) => {
    const { username, password } = credsSchema.parse(req.body);
    try {
      const r = await db.query<{ id: number }>(
        'INSERT INTO accounts (username, password_hash) VALUES ($1,$2) RETURNING id',
        [username, await hashPassword(password)],
      );
      const token = await createSession(db, r.rows[0]!.id, ctx.config.sessionTtlDays);
      return reply.status(201).send({ token });
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new CommandError('username_taken', 'username already taken', 409);
      throw e;
    }
  });

  app.post('/api/login', async (req) => {
    const { username, password } = credsSchema.parse(req.body);
    const r = await db.query<{ id: number; password_hash: string }>(
      'SELECT id, password_hash FROM accounts WHERE lower(username)=lower($1)',
      [username],
    );
    const acct = r.rows[0];
    if (!acct || !(await verifyPassword(password, acct.password_hash)))
      throw new CommandError('bad_credentials', 'wrong username or password', 401);
    return { token: await createSession(db, acct.id, ctx.config.sessionTtlDays) };
  });

  app.get('/api/galaxy', async () => ctx.galaxy);

  // Health + job-queue metrics for uptime monitors and the admin dashboard.
  app.get('/api/health', async (_req, reply) => {
    try {
      const q = await db.query<{
        pending: number;
        overdue: number;
        failed: number;
        lag: number | null;
      }>(
        `SELECT count(*) FILTER (WHERE status='pending')::int AS pending,
                count(*) FILTER (WHERE status='pending' AND run_at < $1)::int AS overdue,
                count(*) FILTER (WHERE status='failed')::int AS failed,
                EXTRACT(EPOCH FROM ($1::timestamptz - min(run_at) FILTER (WHERE status='pending' AND run_at < $1)))::float AS lag
           FROM jobs`,
        [ctx.now()],
      );
      const r = q.rows[0]!;
      return {
        ok: true,
        maintenance: ctx.config.maintenance,
        jobs: {
          pending: r.pending,
          overdue: r.overdue,
          failed: r.failed,
          oldestOverdueSeconds: r.lag,
        },
      };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });

  app.get('/api/me', async (req) => {
    const a = await requireAuth(req.headers);
    return {
      character: a.characterId ? await getCharacterView(db, a.characterId) : null,
      characters: await listCharacterViews(db, a.accountId),
      serverTime: ctx.now().toISOString(),
    };
  });

  // What NPC vendors and shipyards sell (public game data; the client filters by planet).
  app.get('/api/catalog', async () => ({
    items: [...ctx.defs.items.values()]
      .filter((i) => i.basePrice !== undefined && i.vendors.length > 0)
      .map((i) => ({
        id: i.id,
        name: i.name,
        price: i.basePrice!,
        vendors: i.vendors,
        hazard: i.hazard ?? null,
        contraband: i.contraband ?? false,
        mass: i.mass,
        module: i.statSchema === 'module' ? i.defaultStats : null,
      })),
    ships: [...ctx.defs.ships.values()]
      .filter((x) => !x.starter)
      .map((x) => ({ id: x.id, name: x.name, price: x.price, soldAt: x.soldAt, stats: x.stats })),
    refuelPricePerUnit: ctx.defs.balance.refuelPricePerUnit,
    vendorSellRatio: ctx.defs.balance.vendorSellRatio,
  }));

  // A ship's fit: hull, slot layout, fitted modules and the derived stats/budgets (plan 3B.11).
  app.get<{ Params: { id: string } }>('/api/ships/:id/fit', async (req) => {
    const characterId = await needCharacter(req.headers);
    const shipId = Number(req.params.id);
    const own = await db.query(
      `SELECT 1 FROM assets a JOIN ships s ON s.asset_id=a.id
        WHERE a.id=$1 AND a.owner_type='character' AND a.owner_id=$2`,
      [shipId, characterId],
    );
    if (!own.rowCount) throw new CommandError('not_yours', 'that is not your ship', 404);
    const fit = await loadShipFit(db, shipId);
    return {
      shipId,
      hull: fit.hull,
      modules: fit.modules.map((m) => ({
        slotId: m.slotId,
        assetId: m.assetId,
        typeId: m.typeId,
        name: ctx.defs.items.get(m.typeId)?.name ?? m.typeId,
        condition: m.condition,
        stats: m.stats,
      })),
      result: fit.result,
    };
  });

  app.get('/api/inventory', async (req) => {
    const a = await requireAuth(req.headers);
    if (!a.characterId) throw new CommandError('no_character', 'create a character first', 409);
    return inventoryView(db, ctx.defs, a.characterId);
  });

  const needCharacter = async (headers: Parameters<typeof requireAuth>[0]) => {
    const a = await requireAuth(headers);
    if (!a.characterId) throw new CommandError('no_character', 'create a character first', 409);
    return a.characterId;
  };

  app.get<{ Querystring: { since?: string } }>('/api/notifications', async (req) =>
    listNotifications(db, await needCharacter(req.headers), Number(req.query.since ?? 0) || 0),
  );

  app.get('/api/mail', async (req) => {
    const id = await needCharacter(req.headers);
    const r = await db.query(
      `SELECT m.id, c.name AS "from", m.subject, m.body, m.sent_at AS "sentAt", m.read_at IS NOT NULL AS read
         FROM mail m JOIN characters c ON c.id = m.from_character_id
        WHERE m.to_character_id=$1 ORDER BY m.id DESC LIMIT 100`,
      [id],
    );
    return r.rows;
  });

  // Wrecks you know about at your current planet (found by scanning, shared, or your own losses).
  app.get('/api/wrecks', async (req) => {
    const id = await needCharacter(req.headers);
    const c = await db.query<{ planet_id: number | null }>(
      'SELECT planet_id FROM characters WHERE id=$1',
      [id],
    );
    const planetId = c.rows[0]?.planet_id;
    if (!planetId) return [];
    return withTx(db, (tx) => wrecksAt(tx, id, planetId, ctx.now()));
  });

  app.get('/api/contracts', async (req) => {
    const id = await needCharacter(req.headers);
    const r = await db.query(
      `SELECT id, template_id AS "templateId", issuer_id AS "issuerId", assignee_id AS "assigneeId", status,
              terms, reward, deposit, expires_at AS "expiresAt", deadline_at AS "deadlineAt"
         FROM contracts
        WHERE (status='open' AND expires_at > $2) OR issuer_id=$1 OR assignee_id=$1
        ORDER BY id DESC LIMIT 100`,
      [id, ctx.now()],
    );
    return r.rows;
  });

  app.get('/api/reputation', async (req) => allStandings(db, await needCharacter(req.headers)));
  app.get('/api/events/public', async () => listPublicEvents(db, ctx.now()));

  app.post<{ Body: { type: CommandType; payload: unknown } }>('/api/command', async (req) => {
    if (ctx.config.maintenance)
      throw new CommandError('maintenance', 'the galaxy is undergoing maintenance', 503);
    const a = await requireAuth(req.headers);
    const { type, payload } = req.body ?? ({} as never);
    return runCommand(ctx, commands, { ...a, ipHash: hashIp(req.ip) }, type, payload);
  });

  app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, async (socket, req) => {
      const q = new URL(req.url, 'http://x').searchParams;
      const a = await authenticate(
        db,
        q.get('token') ?? undefined,
        wantedCharacter(q.get('character') ?? undefined),
      );
      if (!a) return socket.close(4401, 'unauthorized');
      const send = (m: string) => socket.readyState === socket.OPEN && socket.send(m);
      const hello: ServerEvent = {
        type: 'hello',
        character: a.characterId ? await getCharacterView(db, a.characterId) : null,
      };
      send(JSON.stringify(hello));
      // Clients reconnect after creating a character, so a character-less socket has nothing to stream.
      let unsub = () => undefined as void;
      if (a.characterId) {
        // Subscribe first (buffering) so nothing slips between the replay query and live delivery.
        const since = Number(q.get('since') ?? 0) || 0;
        const buffer: string[] = [];
        let replaying = true;
        unsub = hub.subscribe(a.characterId, (m) => (replaying ? buffer.push(m) : send(m)));
        let last = since;
        if (q.get('since') !== null)
          for (const n of await listNotifications(db, a.characterId, since)) {
            send(
              JSON.stringify({
                type: 'notification',
                seq: n.seq,
                kind: n.kind,
                data: n.data,
              } satisfies ServerEvent),
            );
            last = n.seq;
          }
        replaying = false;
        for (const m of buffer) {
          const e = JSON.parse(m) as ServerEvent;
          if (e.type === 'notification' && e.seq <= last) continue;
          send(m);
        }
      }
      socket.on('close', () => unsub());
    });
  });

  const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (existsSync(dist)) {
    app.register(fastifyStatic, { root: dist });
  }
  return app;
}
