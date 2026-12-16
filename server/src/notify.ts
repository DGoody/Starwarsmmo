import type { Db, Tx } from './db';
import type { GameEvent } from './events';

/**
 * Persisted notifications (2A.12). Each gets a per-database sequence number; the WebSocket replays
 * everything after the client's last-seen seq on reconnect, so nothing is lost while offline.
 * Delivery channels beyond the in-app feed (web push, email) hang off this table later.
 */
export async function notify(
  tx: Tx,
  characterId: number,
  kind: string,
  data: Record<string, unknown> = {},
): Promise<GameEvent> {
  const r = await tx.query<{ seq: number }>(
    'INSERT INTO player_events (character_id, kind, data) VALUES ($1,$2,$3) RETURNING seq',
    [characterId, kind, JSON.stringify(data)],
  );
  return { characterId, event: { type: 'notification', seq: Number(r.rows[0]!.seq), kind, data } };
}

export interface StoredNotification {
  seq: number;
  kind: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export async function listNotifications(
  db: Db | Tx,
  characterId: number,
  since = 0,
  limit = 200,
): Promise<StoredNotification[]> {
  const r = await db.query<{
    seq: number;
    kind: string;
    data: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT seq, kind, data, created_at FROM player_events
      WHERE character_id=$1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [characterId, since, limit],
  );
  return r.rows.map((x) => ({
    seq: Number(x.seq),
    kind: x.kind,
    data: x.data,
    createdAt: x.created_at.toISOString(),
  }));
}

/** Public event log (2A.13): world happenings, shown only once `visible_at` has passed. */
export async function publicEvent(
  tx: Tx,
  kind: string,
  text: string,
  data: Record<string, unknown>,
  visibleAt: Date,
  createdAt: Date,
): Promise<void> {
  await tx.query(
    'INSERT INTO event_log (kind, text, data, created_at, visible_at) VALUES ($1,$2,$3,$4,$5)',
    [kind, text, JSON.stringify(data), createdAt, visibleAt],
  );
}

export async function listPublicEvents(db: Db | Tx, now: Date, limit = 50) {
  const r = await db.query<{ id: number; kind: string; text: string; created_at: Date }>(
    'SELECT id, kind, text, created_at FROM event_log WHERE visible_at <= $1 ORDER BY id DESC LIMIT $2',
    [now, limit],
  );
  return r.rows.map((e) => ({
    id: Number(e.id),
    kind: e.kind,
    text: e.text,
    at: e.created_at.toISOString(),
  }));
}
