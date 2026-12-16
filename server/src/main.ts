import { loadConfig } from './config';
import { createPool } from './db';
import { migrate } from './migrate';
import { loadContent } from './content';
import { loadGalaxy } from './galaxy';
import { loadDefs } from './defs';
import { Hub } from './events';
import { Scheduler } from './jobs';
import { jobHandlers, scheduleReconcile } from './commands';
import { withTx } from './db';
import { buildApp } from './app';
import type { GameContext } from './pipeline';

const config = loadConfig();
const db = createPool(config.databaseUrl);

console.log('migrations applied:', await migrate(db));
console.log('content loaded:', await loadContent(db));

const hub = new Hub();
const ctx: GameContext = {
  db,
  config,
  galaxy: await loadGalaxy(db),
  defs: await loadDefs(db),
  bus: hub,
  now: () => new Date(),
};

await withTx(db, (tx) => scheduleReconcile(tx, new Date()));

// On boot the scheduler immediately processes jobs that came due while the server was down.
const scheduler = new Scheduler(db, jobHandlers, ctx, hub, ctx.now);
scheduler.start();

const app = buildApp(ctx, hub);
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`server listening on :${config.port} (TIME_SCALE=${config.timeScale})`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    scheduler.stop();
    await app.close();
    await db.end();
    process.exit(0);
  });
}
