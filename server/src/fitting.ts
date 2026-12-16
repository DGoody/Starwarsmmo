import {
  computeFit,
  statSchemas,
  type ExtraMod,
  type FitResult,
  type FittedModule,
  type HullStats,
  type ModuleStats,
} from '@swmmo/shared';
import type { Db, Tx } from './db';

export interface LoadedFit {
  hull: HullStats;
  /** fitted modules with their asset ids, in slot order */
  modules: (FittedModule & { assetId: number; typeId: string })[];
  result: FitResult;
}

/**
 * Reads a ship's hull snapshot and fitted modules straight from the asset rows (both are
 * self-contained stat snapshots) and runs the shared derived-stats pipeline over them.
 */
export async function loadShipFit(
  db: Db | Tx,
  shipId: number,
  extra: ExtraMod[] = [],
): Promise<LoadedFit> {
  const s = await db.query<{ stats: unknown }>('SELECT stats FROM assets WHERE id=$1', [shipId]);
  if (!s.rows[0]) throw new Error(`no ship ${shipId}`);
  const hull = statSchemas.ship.parse(s.rows[0].stats);
  const rows = await db.query<{
    slot_id: string;
    id: number;
    type_id: string;
    stats: unknown;
    condition: number | null;
  }>(
    `SELECT f.slot_id, a.id, a.type_id, a.stats, a.condition
       FROM ship_fittings f JOIN assets a ON a.id = f.module_id
      WHERE f.ship_id=$1 ORDER BY f.slot_id`,
    [shipId],
  );
  const modules = rows.rows.map((r) => ({
    slotId: r.slot_id,
    assetId: Number(r.id),
    typeId: r.type_id,
    stats: statSchemas.module.parse(r.stats) as ModuleStats,
    condition: r.condition,
  }));
  return { hull, modules, result: computeFit(hull, modules, extra) };
}
