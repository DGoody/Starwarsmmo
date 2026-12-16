import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { statSchemas, type ShipStats } from '@swmmo/shared';
import type { Db } from './db';
import { CONTENT_DIR } from './content';
import { syncDefs } from './versions';

/**
 * Data-driven definitions (2A.9/2A.14): item types, ship classes and balance numbers live in /content
 * as JSON, are validated here, and are versioned by content hash. Instances store the version they
 * were created under.
 */
const id = z.string().regex(/^[a-z0-9]+(_[a-z0-9]+)*$/);
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const itemSchema = z.object({
  id,
  name: z.string().min(1),
  kind: z.enum(['stack', 'unique']),
  statSchema: z.enum(Object.keys(statSchemas) as [keyof typeof statSchemas]).optional(),
  defaultStats: z.record(z.string(), z.unknown()).optional(),
  mass: z.number().min(0),
  volume: z.number().min(0),
  hazard: z.string().optional(),
  contraband: z.boolean().optional(),
  soulbound: z.boolean().optional(),
  basePrice: z.number().int().min(0).optional(),
  vendors: z.array(slug).default([]),
});
const shipSchema = z.object({
  id,
  name: z.string().min(1),
  price: z.number().int().min(0),
  starter: z.boolean().optional(),
  soldAt: z.array(slug).default([]),
  stats: statSchemas.ship,
});
const balanceSchema = z.object({
  id,
  refuelPricePerUnit: z.number().int().min(1),
  vendorSellRatio: z.number().min(0).max(1),
  carryMassCap: z.number().min(1),
});

export type ItemDef = z.infer<typeof itemSchema>;
export type ShipDef = z.infer<typeof shipSchema>;
export type BalanceDef = z.infer<typeof balanceSchema>;

export interface Defs {
  items: Map<string, ItemDef & { version: number }>;
  ships: Map<string, ShipDef & { version: number }>;
  balance: BalanceDef;
}

export interface RawDefs {
  items: ItemDef[];
  ships: ShipDef[];
  balance: BalanceDef[];
}

export async function readDefs(dir = CONTENT_DIR): Promise<RawDefs> {
  const read = async (f: string) => JSON.parse(await readFile(path.join(dir, f), 'utf8'));
  const raw = {
    items: z.object({ items: z.array(itemSchema) }).parse(await read('items.json')).items,
    ships: z.object({ ships: z.array(shipSchema) }).parse(await read('ships.json')).ships,
    balance: z.object({ balance: z.array(balanceSchema) }).parse(await read('balance.json'))
      .balance,
  };
  const seen = new Set<string>();
  for (const d of [...raw.items, ...raw.ships]) {
    if (seen.has(d.id)) throw new Error(`duplicate definition id ${d.id}`);
    seen.add(d.id);
  }
  for (const it of raw.items) {
    if (it.statSchema) statSchemas[it.statSchema].parse(it.defaultStats);
    if (it.kind === 'unique' && !it.statSchema)
      throw new Error(`unique item ${it.id} needs a statSchema`);
  }
  if (!raw.balance.some((b) => b.id === 'economy'))
    throw new Error('balance.json needs an "economy" entry');
  if (!raw.ships.some((s) => s.starter)) throw new Error('ships.json needs a starter ship');
  return raw;
}

/** Validates content, records new versions, returns the live registry. */
export async function loadDefs(db: Db, dir = CONTENT_DIR): Promise<Defs> {
  const raw = await readDefs(dir);
  const iv = await syncDefs(db, 'item', raw.items);
  const sv = await syncDefs(db, 'ship', raw.ships);
  await syncDefs(db, 'balance', raw.balance);
  return {
    items: new Map(raw.items.map((d) => [d.id, { ...d, version: iv.get(d.id)! }])),
    ships: new Map(raw.ships.map((d) => [d.id, { ...d, version: sv.get(d.id)! }])),
    balance: raw.balance.find((b) => b.id === 'economy')!,
  };
}

export const starterShip = (defs: Defs) => [...defs.ships.values()].find((s) => s.starter)!;
export type { ShipStats };
