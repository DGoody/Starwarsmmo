import type { Db, Tx } from './db';
import { withTx } from './db';
import type { GameEvent, EventBus } from './events';

export interface Job {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  run_at: Date;
  attempts: number;
}

export async function enqueueJob(
  tx: Tx,
  type: string,
  payload: Record<string, unknown>,
  runAt: Date,
): Promise<number> {
  const r = await tx.query<{ id: number }>(
    'INSERT INTO jobs (type, payload, run_at) VALUES ($1,$2,$3) RETURNING id',
    [type, JSON.stringify(payload), runAt],
  );
  return r.rows[0]!.id;
}

/**
 * A handler runs inside the same transaction that marks the job done. It must also be
 * idempotent on its own (re-check state) so that manual re-runs are harmless.
 */
export type JobHandler<Ctx> = (tx: Tx, job: Job, ctx: Ctx) => Promise<GameEvent[]>;

const MAX_ATTEMPTS = 5;

export class Scheduler<Ctx> {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private db: Db,
    private handlers: Record<string, JobHandler<Ctx>>,
    private ctx: Ctx,
    private bus: EventBus,
    private now: () => Date = () => new Date(),
  ) {}

  /**
   * Process every due job. Each job is claimed with FOR UPDATE SKIP LOCKED inside its own
   * transaction, so several schedulers (or a crash mid-job) can never apply a job twice
   * or lose one: a rollback leaves the row pending for the next pass.
   */
  async runDue(): Promise<number> {
    let processed = 0;
    for (;;) {
      const claimed = await this.claimAndRun();
      if (claimed === 'none') break;
      if (claimed === 'ok') processed++;
    }
    return processed;
  }

  private async claimAndRun(): Promise<'none' | 'ok' | 'failed'> {
    let failedJob: { id: number; error: string } | null = null;
    let events: GameEvent[] = [];
    let outcome: 'none' | 'ok' | 'failed' = 'none';
    try {
      outcome = await withTx(this.db, async (tx) => {
        const r = await tx.query<Job>(
          `SELECT id, type, payload, run_at, attempts FROM jobs
            WHERE status='pending' AND run_at <= $1
            ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [this.now()],
        );
        const job = r.rows[0];
        if (!job) return 'none' as const;
        const handler = this.handlers[job.type];
        if (!handler) throw new JobFailure(job.id, `no handler for job type ${job.type}`);
        try {
          events = await handler(tx, job, this.ctx);
        } catch (err) {
          // Throwing rolls back the whole transaction, handler effects included.
          throw new JobFailure(job.id, err instanceof Error ? err.message : String(err));
        }
        await tx.query(
          `UPDATE jobs SET status='done', done_at=$2, attempts=attempts+1 WHERE id=$1`,
          [job.id, this.now()],
        );
        return 'ok' as const;
      });
    } catch (err) {
      if (!(err instanceof JobFailure)) throw err;
      failedJob = { id: err.jobId, error: err.message };
    }
    if (failedJob) {
      // Back off and retry later; give up after MAX_ATTEMPTS.
      await this.db.query(
        `UPDATE jobs SET attempts = attempts + 1, last_error = $2,
                status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END,
                run_at = $4::timestamptz + (interval '5 seconds' * power(2, attempts))
          WHERE id = $1`,
        [failedJob.id, failedJob.error, MAX_ATTEMPTS, this.now()],
      );
      console.error(`job ${failedJob.id} failed: ${failedJob.error}`);
      return 'failed';
    }
    if (outcome === 'ok') this.bus.emit(events);
    return outcome;
  }

  start(intervalMs = 500): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.runDue()
        .catch((e) => console.error('scheduler error', e))
        .finally(() => (this.running = false));
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

class JobFailure extends Error {
  constructor(
    public jobId: number,
    message: string,
  ) {
    super(message);
  }
}
