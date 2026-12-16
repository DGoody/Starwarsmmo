import type { Db, Tx } from './db';

/**
 * The knowledge layer (2A.8): what a character *knows* (a wreck's location, later recipes and survey
 * data) is data, separate from items, and can be shared. Actions that depend on knowledge check it.
 */
export async function learn(
  tx: Tx,
  characterId: number,
  kind: string,
  key: string,
  data: Record<string, unknown>,
  source: string,
  at: Date,
  expiresAt: Date | null = null,
): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO knowledge (character_id, kind, key, data, source, learned_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (character_id, kind, key) DO NOTHING`,
    [characterId, kind, key, JSON.stringify(data), source, at, expiresAt],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function knows(
  db: Db | Tx,
  characterId: number,
  kind: string,
  key: string,
  at: Date,
): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM knowledge WHERE character_id=$1 AND kind=$2 AND key=$3
        AND (expires_at IS NULL OR expires_at > $4)`,
    [characterId, kind, key, at],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function listKnowledge(db: Db | Tx, characterId: number, kind: string, at: Date) {
  const r = await db.query<{ key: string; data: Record<string, unknown>; source: string }>(
    `SELECT key, data, source FROM knowledge WHERE character_id=$1 AND kind=$2
        AND (expires_at IS NULL OR expires_at > $3) ORDER BY learned_at DESC`,
    [characterId, kind, at],
  );
  return r.rows;
}
