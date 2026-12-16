import type { Db, Tx } from './db';
import { withTx } from './db';
import type { GameEvent, EventBus } from './events';

export interface Job {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  /**
   * The job's LOGICAL time. After downtime a job runs late in wall-clock terms, but time-dependent
   * effects (spawn expiry, decay, influence) must be computed from run_at, not from "now".
   */
  run_at: Date;
  attempts: number;
  priority: number;
  account_id: number | null;
}

/** Logical time for a job's effects; always prefer this over `new Date()` inside handlers. */
export const logicalNow = (job: Job): Date => job.run_at;

export interface RunLimits {
  /** Stop after this many jobs in one pass (small transactional batches). */
  maxJobs?: number;
  /** At most this many jobs per account per pass; the rest wait for the next pass. */
  perAccountMax?: number;
  /** At most this many jobs of one type per pass. */
  perTypeMax?: number;
}

export interface EnqueueOptions {
  /** Higher runs first among jobs due at the same time. */
  priority?: number;
  /** Prevents double-scheduling: enqueueing an existing key returns the existing job's id. */
  uniqueKey?: string;
  /** Owning account; the scheduler rate-limits per account. */
  accountId?: number;
}

export async function enqueueJob(
  tx: Tx,
  type: string,
  payload: Record<string, unknown>,
  runAt: Date,
  opts: EnqueueOptions = {},
): Promise<number> {
  const r = await tx.query<{ id: number }>(
    `INSERT INTO jobs (type, payload, run_at, priority, unique_key, account_id)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (unique_key) WHERE unique_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      type,
      JSON.stringify(payload),
      runAt,
      opts.priority ?? 0,
      opts.uniqueKey ?? null,
      opts.accountId ?? null,
    ],
  );
  if (r.rows[0]) return r.rows[0].id;
  const existing = await tx.query<{ id: number }>('SELECT id FROM jobs WHERE unique_key=$1', [
    opts.uniqueKey,
  ]);
  return existing.rows[0]!.id;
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
  async runDue(limits: RunLimits = {}): Promise<number> {
    const { maxJobs = 500, perAccountMax = 50, perTypeMax = 500 } = limits;
    const perAccount = new Map<number, number>();
    const perType = new Map<string, number>();
    let processed = 0;
    let attempted = 0;
    while (attempted < maxJobs) {
      const blockedAccounts = [...perAccount].filter(([, n]) => n >= perAccountMax).map(([a]) => a);
      const blockedTypes = [...perType].filter(([, n]) => n >= perTypeMax).map(([t]) => t);
      const claimed = await this.claimAndRun(blockedAccounts, blockedTypes, (job) => {
        if (job.account_id !== null)
          perAccount.set(job.account_id, (perAccount.get(job.account_id) ?? 0) + 1);
        perType.set(job.type, (perType.get(job.type) ?? 0) + 1);
      });
      if (claimed === 'none') break;
      attempted++;
      if (claimed === 'ok') processed++;
    }
    return processed;
  }

  private async claimAndRun(
    blockedAccounts: number[],
    blockedTypes: string[],
    onClaim: (job: Job) => void,
  ): Promise<'none' | 'ok' | 'failed'> {
    let failedJob: { id: number; error: string } | null = null;
    let events: GameEvent[] = [];
    let outcome: 'none' | 'ok' | 'failed' = 'none';
    try {
      outcome = await withTx(this.db, async (tx) => {
        const r = await tx.query<Job>(
          `SELECT id, type, payload, run_at, attempts, priority, account_id FROM jobs
            WHERE status='pending' AND run_at <= $1
              AND (account_id IS NULL OR NOT (account_id = ANY($2::bigint[])))
              AND NOT (type = ANY($3::text[]))
            ORDER BY run_at, priority DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [this.now(), blockedAccounts, blockedTypes],
        );
        const job = r.rows[0];
        if (!job) return 'none' as const;
        onClaim(job);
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
