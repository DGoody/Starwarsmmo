import { createHash } from 'node:crypto';
import { withTx, type Db, type Tx } from './db';

/**
 * Content versioning (2A.9). Every definition (item type, ship class, contract template, ...) has a
 * stable `id`. Its content hash decides its version: unchanged -> same version, changed -> version+1.
 * Instances (assets, contracts, jobs) store the version they were created under, so a balance change
 * never silently rewrites existing things. Definitions removed from content are *retired*: they stop
 * being offered, but existing instances keep resolving against the version they were made with.
 */
export interface VersionedDef {
  id: string;
  [k: string]: unknown;
}

export interface DefChange {
  kind: string;
  id: string;
  action: 'add' | 'update' | 'retire' | 'revive' | 'unchanged';
  fromVersion: number | null;
  toVersion: number | null;
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : val,
  );
export const hashDef = (def: unknown) =>
  createHash('sha256').update(stable(def)).digest('hex').slice(0, 16);

interface Row {
  id: string;
  version: number;
  hash: string;
  retired: boolean;
}

async function latest(tx: Tx | Db, kind: string): Promise<Map<string, Row>> {
  const r = await tx.query<Row>(
    `SELECT DISTINCT ON (id) id, version, hash, retired FROM content_versions
      WHERE kind=$1 ORDER BY id, version DESC`,
    [kind],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}

/** What `syncDefs` would do, without writing anything (the migration dry-run report). */
export async function planDefs(
  db: Db | Tx,
  kind: string,
  defs: VersionedDef[],
): Promise<DefChange[]> {
  const have = await latest(db, kind);
  const changes: DefChange[] = [];
  const ids = new Set(defs.map((d) => d.id));
  for (const d of defs) {
    const row = have.get(d.id);
    const hash = hashDef(d);
    if (!row) changes.push({ kind, id: d.id, action: 'add', fromVersion: null, toVersion: 1 });
    else if (row.hash !== hash)
      changes.push({
        kind,
        id: d.id,
        action: 'update',
        fromVersion: row.version,
        toVersion: row.version + 1,
      });
    else if (row.retired)
      changes.push({
        kind,
        id: d.id,
        action: 'revive',
        fromVersion: row.version,
        toVersion: row.version,
      });
    else
      changes.push({
        kind,
        id: d.id,
        action: 'unchanged',
        fromVersion: row.version,
        toVersion: row.version,
      });
  }
  for (const [id, row] of have) {
    if (!ids.has(id) && !row.retired)
      changes.push({
        kind,
        id,
        action: 'retire',
        fromVersion: row.version,
        toVersion: row.version,
      });
  }
  return changes;
}

/** Idempotent. Returns the current version of every live definition. */
export async function syncDefs(
  db: Db,
  kind: string,
  defs: VersionedDef[],
): Promise<Map<string, number>> {
  return withTx(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(727002)');
    const changes = await planDefs(tx, kind, defs);
    const byId = new Map(defs.map((d) => [d.id, d]));
    for (const c of changes) {
      if (c.action === 'add' || c.action === 'update') {
        const d = byId.get(c.id)!;
        await tx.query(
          'INSERT INTO content_versions (kind, id, version, hash, data) VALUES ($1,$2,$3,$4,$5)',
          [kind, c.id, c.toVersion, hashDef(d), JSON.stringify(d)],
        );
      } else if (c.action === 'retire' || c.action === 'revive') {
        await tx.query(
          'UPDATE content_versions SET retired=$4 WHERE kind=$1 AND id=$2 AND version=$3',
          [kind, c.id, c.fromVersion, c.action === 'retire'],
        );
      }
    }
    const live = await latest(tx, kind);
    return new Map([...live].filter(([, r]) => !r.retired).map(([id, r]) => [id, r.version]));
  });
}

/** Resolve any (possibly old or retired) version of a definition. */
export async function getDefVersion<T>(
  db: Db | Tx,
  kind: string,
  id: string,
  version: number,
): Promise<T | null> {
  const r = await db.query<{ data: T }>(
    'SELECT data FROM content_versions WHERE kind=$1 AND id=$2 AND version=$3',
    [kind, id, version],
  );
  return r.rows[0]?.data ?? null;
}
