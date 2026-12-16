import type { ZodType } from 'zod';
import {
  commandSchemas,
  type CommandPayload,
  type CommandType,
  type GalaxyData,
} from '@swmmo/shared';
import { AssetError } from './assets';
import type { Config } from './config';
import type { Defs } from './defs';
import { withTx, type Db, type Tx } from './db';
import type { EventBus, GameEvent } from './events';
import { LedgerError } from './ledger';

export class CommandError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export interface Actor {
  accountId: number;
  characterId: number | null;
  /** The account's character ids (an account may own up to 3). */
  characterIds?: number[];
  ipHash?: string;
}

export interface GameContext {
  db: Db;
  config: Config;
  galaxy: GalaxyData;
  defs: Defs;
  bus: EventBus;
  now: () => Date;
}

export interface CommandOutput<R = unknown> {
  result: R;
  events?: GameEvent[];
  /** Set when the command creates/changes the actor's character (for the audit log). */
  characterId?: number;
}

export type CommandHandler<T extends CommandType> = (
  tx: Tx,
  input: CommandPayload<T>,
  actor: Actor,
  ctx: GameContext,
) => Promise<CommandOutput>;

export type CommandRegistry = { [T in CommandType]: CommandHandler<T> };

/**
 * The single entry point for state changes: validate -> apply in ONE transaction (which
 * includes ledger postings and job enqueues) -> audit-log -> commit -> emit events.
 */
export async function runCommand<T extends CommandType>(
  ctx: GameContext,
  registry: CommandRegistry,
  actor: Actor,
  type: T,
  rawPayload: unknown,
): Promise<unknown> {
  const schema = (Object.hasOwn(commandSchemas, type)
    ? commandSchemas[type]
    : undefined) as unknown as ZodType<CommandPayload<T>> | undefined;
  if (!schema) throw new CommandError('unknown_command', `unknown command ${String(type)}`, 404);
  const parsed = schema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new CommandError(
      'invalid_payload',
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
  }
  let out: CommandOutput;
  try {
    out = await withTx(ctx.db, async (tx) => {
      const handler = registry[type] as CommandHandler<T>;
      const o = await handler(tx, parsed.data, actor, ctx);
      await tx.query(
        'INSERT INTO command_log (character_id, account_id, type, payload, ip_hash) VALUES ($1,$2,$3,$4,$5)',
        [
          o.characterId ?? actor.characterId,
          actor.accountId,
          type,
          JSON.stringify(parsed.data),
          actor.ipHash ?? null,
        ],
      );
      return o;
    });
  } catch (err) {
    if (err instanceof LedgerError) throw new CommandError('ledger', err.message, 409);
    if (err instanceof AssetError) throw new CommandError(err.code, err.message, 409);
    throw err;
  }
  ctx.bus.emit(out.events ?? []);
  return out.result;
}
