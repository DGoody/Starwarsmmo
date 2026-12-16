import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { computeFit, statSchemas, type ShipStats } from '@swmmo/shared';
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
  /** slot id -> module item id fitted when the hull is sold (included in the hull price) */
  stockFit: z.record(z.string(), id),
});
const pair = z.tuple([z.number(), z.number()]);
const security = z.object({
  safe: z.number(),
  regulated: z.number(),
  contested: z.number(),
  lawless: z.number(),
});
const combatant = z.object({
  attack: z.number(),
  defense: z.number(),
  evasion: z.number(),
  hull: z.number(),
});
const balanceSchema = z.object({
  id,
  refuelPricePerUnit: z.number().int().min(1),
  vendorSellRatio: z.number().min(0).max(1),
  carryMassCap: z.number().min(1),
  repairPricePerPoint: z.number().int().min(1).default(2),
  /** chance of a pirate ambush on arrival, by the worst security rating on the route */
  piracyChance: security.default({ safe: 0, regulated: 0, contested: 0.15, lawless: 0.35 }),
  pirateStats: z.object({ contested: combatant, lawless: combatant }),
  wreckDecayHours: pair.default([24, 72]),
  salvagePriorityMinutes: z.number().default(15),
  lootWindowMinutes: z.number().default(5),
  salvageSeconds: z.number().default(120),
  respawnSeconds: z.number().default(600),
  medicalFee: z.number().int().default(250),
  injurySeconds: z.number().default(1800),
  insurancePremiumRatio: z.number().default(0.1),
  insurancePayoutRatio: z.number().default(0.6),
  insuranceWaitHours: z.number().default(1),
  insurancePayoutCooldownHours: z.number().default(24),
  shipDestroyChance: z.number().min(0).max(1).default(0.5),
  bodyDropFraction: z.number().min(0).max(1).default(0.25),
  wantedMinutes: z.number().default(60),
  publicLogDelaySeconds: z.number().default(600),
  scrapYield: z.object({ light: z.number(), medium: z.number(), heavy: z.number() }),
});
const contractSchema = z.object({
  id,
  name: z.string().min(1),
  kind: z.enum(['deliver_item']),
  depositRatio: z.number().min(0).max(1),
  offerHours: z.number().positive(),
  deliverHours: z.number().positive(),
  minReward: z.number().int().min(1),
});

export type ItemDef = z.infer<typeof itemSchema>;
export type ShipDef = z.infer<typeof shipSchema>;
export type BalanceDef = z.infer<typeof balanceSchema>;
export type ContractDef = z.infer<typeof contractSchema>;

export interface Defs {
  items: Map<string, ItemDef & { version: number }>;
  ships: Map<string, ShipDef & { version: number }>;
  contracts: Map<string, ContractDef & { version: number }>;
  balance: BalanceDef;
}

export interface RawDefs {
  items: ItemDef[];
  ships: ShipDef[];
  balance: BalanceDef[];
  contracts: ContractDef[];
}

export async function readDefs(dir = CONTENT_DIR): Promise<RawDefs> {
  const read = async (f: string) => JSON.parse(await readFile(path.join(dir, f), 'utf8'));
  const raw = {
    items: z.object({ items: z.array(itemSchema) }).parse(await read('items.json')).items,
    ships: z.object({ ships: z.array(shipSchema) }).parse(await read('ships.json')).ships,
    balance: z.object({ balance: z.array(balanceSchema) }).parse(await read('balance.json'))
      .balance,
    contracts: z.object({ contracts: z.array(contractSchema) }).parse(await read('contracts.json'))
      .contracts,
  };
  const seen = new Set<string>();
  for (const d of [...raw.items, ...raw.ships, ...raw.contracts]) {
    if (seen.has(d.id)) throw new Error(`duplicate definition id ${d.id}`);
    seen.add(d.id);
  }
  for (const it of raw.items) {
    if (it.statSchema) statSchemas[it.statSchema].parse(it.defaultStats);
    if (it.kind === 'unique' && !it.statSchema)
      throw new Error(`unique item ${it.id} needs a statSchema`);
  }
  const itemById = new Map(raw.items.map((i) => [i.id, i]));
  for (const sh of raw.ships) {
    const fitted = Object.entries(sh.stockFit).map(([slotId, mid]) => {
      const m = itemById.get(mid);
      if (!m || m.statSchema !== 'module')
        throw new Error(`ship ${sh.id}: stock fit item ${mid} is not a module`);
      return { slotId, stats: statSchemas.module.parse(m.defaultStats) };
    });
    const fit = computeFit(sh.stats, fitted);
    if (!fit.flightReady)
      throw new Error(
        `ship ${sh.id}: stock fit is not flightworthy: ${fit.flightBlockers.join('; ')} ${fit.violations.map((v) => v.message).join('; ')}`,
      );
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
  const cv = await syncDefs(db, 'contract', raw.contracts);
  return {
    items: new Map(raw.items.map((d) => [d.id, { ...d, version: iv.get(d.id)! }])),
    ships: new Map(raw.ships.map((d) => [d.id, { ...d, version: sv.get(d.id)! }])),
    contracts: new Map(raw.contracts.map((d) => [d.id, { ...d, version: cv.get(d.id)! }])),
    balance: raw.balance.find((b) => b.id === 'economy')!,
  };
}

export const starterShip = (defs: Defs) => [...defs.ships.values()].find((s) => s.starter)!;
export type { ShipStats };
