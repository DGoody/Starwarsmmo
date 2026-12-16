import type { Db, Tx } from './db';

export type RepScope = 'faction' | 'planet' | 'contracts' | 'general';

/** Reputation is append-only (the table rejects UPDATE/DELETE); standing is the sum of deltas. Skills and rep are never lost to destruction. */
export async function addReputation(
  tx: Tx,
  characterId: number,
  scopeType: RepScope,
  scopeId: string,
  delta: number,
  reason: string,
  ref: Record<string, unknown> = {},
): Promise<void> {
  if (delta === 0) return;
  await tx.query(
    `INSERT INTO reputation_ledger (character_id, scope_type, scope_id, delta, reason, ref)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [characterId, scopeType, scopeId, delta, reason, JSON.stringify(ref)],
  );
}

export async function standing(
  db: Db | Tx,
  characterId: number,
  scopeType: RepScope,
  scopeId: string,
): Promise<number> {
  const r = await db.query<{ s: string | null }>(
    `SELECT SUM(delta) AS s FROM reputation_ledger WHERE character_id=$1 AND scope_type=$2 AND scope_id=$3`,
    [characterId, scopeType, scopeId],
  );
  return Number(r.rows[0]?.s ?? 0);
}

export async function allStandings(db: Db | Tx, characterId: number) {
  const r = await db.query<{ scope_type: string; scope_id: string; s: string }>(
    `SELECT scope_type, scope_id, SUM(delta) AS s FROM reputation_ledger
      WHERE character_id=$1 GROUP BY scope_type, scope_id ORDER BY scope_type, scope_id`,
    [characterId],
  );
  return r.rows.map((x) => ({ scope: `${x.scope_type}:${x.scope_id}`, standing: Number(x.s) }));
}
