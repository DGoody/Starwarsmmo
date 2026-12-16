import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { CommandType, ServerEvent } from '@swmmo/shared';
import { authenticate, createSession, hashPassword, verifyPassword } from './auth';
import { getCharacterViewByAccount } from './characters';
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

export function buildApp(ctx: GameContext, hub: Hub): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = ctx.db;

  app.register(websocket);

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
  async function requireAuth(header: string | undefined) {
    const a = await authenticate(db, bearer(header));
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

  app.get('/api/me', async (req) => {
    const a = await requireAuth(req.headers.authorization);
    return {
      character: await getCharacterViewByAccount(db, a.accountId),
      serverTime: ctx.now().toISOString(),
    };
  });

  app.post<{ Body: { type: CommandType; payload: unknown } }>('/api/command', async (req) => {
    const a = await requireAuth(req.headers.authorization);
    const { type, payload } = req.body ?? ({} as never);
    return runCommand(ctx, commands, a, type, payload);
  });

  app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, async (socket, req) => {
      const token = new URL(req.url, 'http://x').searchParams.get('token') ?? undefined;
      const a = await authenticate(db, token ?? undefined);
      if (!a) return socket.close(4401, 'unauthorized');
      const send = (m: string) => socket.readyState === socket.OPEN && socket.send(m);
      const hello: ServerEvent = {
        type: 'hello',
        character: await getCharacterViewByAccount(db, a.accountId),
      };
      send(JSON.stringify(hello));
      // A character created over REST after connecting is picked up via the 'hello' command event.
      let unsub = a.characterId ? hub.subscribe(a.characterId, send) : () => undefined;
      const poll = a.characterId
        ? null
        : setInterval(async () => {
            const c = await authenticate(db, token ?? undefined);
            if (c?.characterId) {
              unsub = hub.subscribe(c.characterId, send);
              if (poll) clearInterval(poll);
            }
          }, 2000);
      socket.on('close', () => {
        unsub();
        if (poll) clearInterval(poll);
      });
    });
  });

  const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (existsSync(dist)) {
    app.register(fastifyStatic, { root: dist });
  }
  return app;
}
