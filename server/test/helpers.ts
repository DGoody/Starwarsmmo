import { createPool, type Db } from '../src/db';
import { loadGalaxy } from '../src/galaxy';
import { loadDefs } from '../src/defs';
import { Hub, type GameEvent } from '../src/events';
import { Scheduler } from '../src/jobs';
import { commands, jobHandlers } from '../src/commands';
import { runCommand, type GameContext } from '../src/pipeline';
import { hashPassword } from '../src/auth';

export interface World {
  db: Db;
  ctx: GameContext;
  hub: Hub;
  events: GameEvent[];
  clock: { t: number };
  advance(seconds: number): void;
  scheduler(): Scheduler<GameContext>;
  newPlayer(name?: string, planet?: string): Promise<{ accountId: number; characterId: number }>;
  cmd(
    actor: { accountId: number; characterId: number | null },
    type: string,
    payload: unknown,
  ): Promise<unknown>;
}

export async function makeWorld(timeScale = 1): Promise<World> {
  const db = createPool(process.env.TEST_DATABASE_URL!);
  // Test-only reset. The ledger's truncate guard is disabled just for the duration.
  await db.query('ALTER TABLE ledger DISABLE TRIGGER ledger_no_truncate');
  await db.query(
    'TRUNCATE accounts, sessions, characters, assets, ships, jobs, command_log, event_log, ledger RESTART IDENTITY CASCADE',
  );
  await db.query('ALTER TABLE ledger ENABLE TRIGGER ledger_no_truncate');

  const hub = new Hub();
  const events: GameEvent[] = [];
  const realEmit = hub.emit.bind(hub);
  hub.emit = (e) => {
    events.push(...e);
    realEmit(e);
  };
  const clock = { t: Date.parse('2026-01-01T00:00:00Z') };
  const ctx: GameContext = {
    db,
    config: {
      databaseUrl: '',
      port: 0,
      timeScale,
      sessionTtlDays: 1,
      maintenance: false,
      riskScale: 0,
    },
    galaxy: await loadGalaxy(db),
    defs: await loadDefs(db),
    bus: hub,
    now: () => new Date(clock.t),
  };

  let n = 0;
  return {
    db,
    ctx,
    hub,
    events,
    clock,
    advance: (s) => void (clock.t += s * 1000),
    scheduler: () => new Scheduler(db, jobHandlers, ctx, hub, ctx.now),
    async newPlayer(
      name = `Pilot Number${++n}`.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!),
      planet = 'corellia',
    ) {
      const a = await db.query<{ id: number }>(
        'INSERT INTO accounts (username, password_hash) VALUES ($1,$2) RETURNING id',
        [`user${++n}_${Math.random().toString(36).slice(2, 7)}`, await hashPassword('password123')],
      );
      const accountId = a.rows[0]!.id;
      const c = (await runCommand(
        ctx,
        commands,
        { accountId, characterId: null },
        'character.create',
        {
          name,
          startPlanet: planet,
        },
      )) as { id: number };
      return { accountId, characterId: c.id };
    },
    cmd: (actor, type, payload) => runCommand(ctx, commands, actor, type as never, payload),
  };
}
