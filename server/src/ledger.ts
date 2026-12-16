import { randomUUID } from 'node:crypto';
import type { Db, Tx } from './db';

/**
 * The ledger is the only code path allowed to change credit balances or move items.
 * Double-entry: within one posting, each asset's deltas sum to exactly zero.
 * Accounts: `char:<id>` for players, `sys:<name>` for the world (mint, fees, ...).
 */
export interface Entry {
  account: string;
  asset: string; // 'credits' | `item:<type>`
  delta: number; // integer, non-zero
}

export class LedgerError extends Error {}
export class InsufficientFundsError extends LedgerError {
  constructor(public account: string) {
    super(`insufficient credits in ${account}`);
  }
}

export const SYS_MINT = 'sys:mint';
export const SYS_FEES = 'sys:fees';
/** Where destroyed/consumed assets go, so conservation always balances. */
export const SYS_VOID = 'sys:void';
export const charAccount = (id: number) => `char:${id}`;

export async function postLedger(
  tx: Tx,
  reason: string,
  entries: Entry[],
  ref: Record<string, unknown> = {},
): Promise<string> {
  if (entries.length < 2) throw new LedgerError('a posting needs at least two entries');
  const sums = new Map<string, number>();
  for (const e of entries) {
    if (!Number.isSafeInteger(e.delta) || e.delta === 0)
      throw new LedgerError(`bad delta ${e.delta}`);
    sums.set(e.asset, (sums.get(e.asset) ?? 0) + e.delta);
  }
  for (const [asset, sum] of sums)
    if (sum !== 0) throw new LedgerError(`unbalanced ${asset} by ${sum}`);

  // Lock player rows in id order so concurrent postings cannot deadlock or overdraw.
  const credit = new Map<number, number>();
  for (const e of entries) {
    const m = /^char:(\d+)$/.exec(e.account);
    if (m && e.asset === 'credits')
      credit.set(Number(m[1]), (credit.get(Number(m[1])) ?? 0) + e.delta);
  }
  for (const id of [...credit.keys()].sort((a, b) => a - b)) {
    const delta = credit.get(id)!;
    const r = await tx.query<{ credits: number }>(
      'SELECT credits FROM characters WHERE id=$1 FOR UPDATE',
      [id],
    );
    if (r.rowCount === 0) throw new LedgerError(`unknown character ${id}`);
    if (r.rows[0]!.credits + delta < 0) throw new InsufficientFundsError(charAccount(id));
    await tx.query('UPDATE characters SET credits = credits + $2 WHERE id=$1', [id, delta]);
  }

  const txId = randomUUID();
  await tx.query(
    `INSERT INTO ledger (tx_id, account, asset, delta, reason, ref)
     SELECT $1, a, s, d, $5, $6 FROM unnest($2::text[], $3::text[], $4::bigint[]) AS t(a, s, d)`,
    [
      txId,
      entries.map((e) => e.account),
      entries.map((e) => e.asset),
      entries.map((e) => e.delta),
      reason,
      JSON.stringify(ref),
    ],
  );
  return txId;
}

export interface LedgerReport {
  ok: boolean;
  problems: string[];
}

/** Global invariants: every asset sums to zero, and cached balances match the ledger. */
export async function verifyLedger(db: Db | Tx): Promise<LedgerReport> {
  const problems: string[] = [];
  const bad = await db.query(
    `SELECT asset, SUM(delta) AS s FROM ledger GROUP BY asset HAVING SUM(delta) <> 0`,
  );
  for (const r of bad.rows) problems.push(`asset ${r.asset} sums to ${r.s}`);
  const badTx = await db.query(
    `SELECT tx_id, asset FROM ledger GROUP BY tx_id, asset HAVING SUM(delta) <> 0`,
  );
  for (const r of badTx.rows) problems.push(`tx ${r.tx_id} unbalanced for ${r.asset}`);
  const drift = await db.query(
    `SELECT c.id, c.credits, COALESCE(l.s, 0) AS ledger
       FROM characters c
       LEFT JOIN (SELECT account, SUM(delta) AS s FROM ledger WHERE asset='credits' GROUP BY account) l
         ON l.account = 'char:' || c.id
      WHERE c.credits <> COALESCE(l.s, 0)`,
  );
  for (const r of drift.rows)
    problems.push(`char ${r.id}: cached ${r.credits} != ledger ${r.ledger}`);
  // The assets table must agree with the item ledger, position by position.
  const assetDrift = await db.query(
    `WITH l AS (
       SELECT account, asset, SUM(delta)::bigint AS s FROM ledger
        WHERE asset <> 'credits' AND account NOT LIKE 'sys:%' GROUP BY account, asset HAVING SUM(delta) <> 0),
     a AS (
       SELECT owner_type || ':' || owner_id || '@' || location_type || ':' || location_id AS account,
              CASE kind WHEN 'stack' THEN 'item:' || type_id || ':' || attrs_hash ELSE 'unique:' || id END AS asset,
              quantity AS s
         FROM assets)
     SELECT COALESCE(l.account, a.account) AS account, COALESCE(l.asset, a.asset) AS asset,
            COALESCE(l.s, 0) AS ledger, COALESCE(a.s, 0) AS assets
       FROM l FULL JOIN a ON l.account = a.account AND l.asset = a.asset
      WHERE COALESCE(l.s, 0) <> COALESCE(a.s, 0)`,
  );
  for (const r of assetDrift.rows)
    problems.push(`${r.asset} at ${r.account}: ledger ${r.ledger} != assets ${r.assets}`);
  return { ok: problems.length === 0, problems };
}

export async function ledgerBalance(
  db: Db | Tx,
  account: string,
  asset = 'credits',
): Promise<number> {
  const r = await db.query<{ s: number }>(
    'SELECT COALESCE(SUM(delta),0) AS s FROM ledger WHERE account=$1 AND asset=$2',
    [account, asset],
  );
  return Number(r.rows[0]!.s);
}
