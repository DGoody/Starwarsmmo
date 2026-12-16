import { z } from 'zod';

/**
 * Typed stat blocks (2A.1). Crafting fills these now; combat reads them later. Defining weapon, armor
 * and ship schemas up front means no later retrofit of what an item "is".
 */
const n = z.number().min(0);

/** Slot taxonomy (3B.2). Core slots are one-each and exact-size; the rest accept modules up to the slot size. */
export const CORE_SLOT_KINDS = [
  'reactor',
  'engine',
  'hyperdrive',
  'life_support',
  'nav',
  'sensor',
  'shield',
] as const;
export const SLOT_KINDS = [
  ...CORE_SLOT_KINDS,
  'weapon',
  'utility',
  'internal',
  'external',
  'rig',
  'software',
] as const;
export const SLOT_SIZES = ['S', 'M', 'L', 'XL'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];
export type SlotSize = (typeof SLOT_SIZES)[number];
/** Required to fly (3B.2). */
export const MANDATORY_SLOTS: SlotKind[] = [
  'reactor',
  'engine',
  'hyperdrive',
  'life_support',
  'nav',
];

/** Stats a module effect may modify; the same keys appear on the derived-stats result (3B.6). */
export const EFFECT_STATS = [
  'pgOutput',
  'cpuCapacity',
  'thermalCapacity',
  'structure',
  'armor',
  'shieldHp',
  'agility',
  'sublightSpeed',
  'hyperdriveClass',
  'hyperdriveMassLimit',
  'fuelCapacity',
  'burnRate',
  'cargoMass',
  'cargoVolume',
  'signature',
  'sensorStrength',
  'attack',
  'salvageYield',
  'hazardRated',
] as const;
export type EffectStat = (typeof EFFECT_STATS)[number];

export const effectSchema = z.object({
  stat: z.enum(EFFECT_STATS),
  op: z.enum(['add', 'pct']),
  value: z.number(),
  /** pct effects in one group diminish when stacked; ungrouped effects never do. */
  group: z.string().optional(),
});
export type Effect = z.infer<typeof effectSchema>;

const slotsSchema = z.partialRecord(z.enum(SLOT_KINDS), z.array(z.enum(SLOT_SIZES)));

/** A fittable module: costs against the hull's budgets plus the effects it has once fitted (3B.4). */
export const moduleStatsSchema = z.object({
  family: z.string().min(1),
  slotKind: z.enum(SLOT_KINDS),
  size: z.enum(SLOT_SIZES),
  tier: z.number().int().min(1).max(5),
  pg: n,
  cpu: n,
  heat: n,
  mass: n,
  volume: n,
  signature: n,
  effects: z.array(effectSchema),
});

/** A hull definition (3B.1): base values, budgets and the slot layout. */
export const hullStatsSchema = z.object({
  hullClass: z.enum(['light', 'medium', 'heavy']),
  role: z.string().min(1),
  mass: n,
  /** Dry mass above this degrades speed/agility and raises fuel burn. */
  massRating: n,
  /** Room for module volume (internal bays). */
  moduleVolume: n,
  thermalCapacity: n,
  structure: n,
  armor: n,
  agility: n,
  signature: n,
  cargoMass: n,
  cargoVolume: n,
  fuelCapacity: n,
  /** fuel units burned per 100 base seconds of hyperspace travel */
  burnRate: n,
  crewSlots: z.number().int().min(1),
  slots: slotsSchema,
});
const resist = z.object({ kinetic: n, energy: n, heat: n });

export const statSchemas = {
  weapon: z.object({
    damage: n,
    rateOfFire: n,
    heatEfficiency: n,
    range: n,
    powerDraw: n,
    weight: n,
  }),
  armor: z.object({ resist, weight: n, mobilityPenalty: n }),
  shield: z.object({ capacity: n, recharge: n, powerDraw: n, weight: n }),
  droid: z.object({ skillCeiling: n, learningRate: n, power: n, durability: n }),
  module: moduleStatsSchema,
  tool: z.object({ kind: z.string().min(1), quality: n, wearPerUse: n }),
  consumable: z.object({ effect: z.string().min(1), potency: n }),
  structure: z.object({ power: n, capacity: n, upkeep: n, footprint: n }),
  container: z.object({ massCap: n, volumeCap: n, hazardRated: z.boolean() }),
  ship: hullStatsSchema,
} as const;

export type StatSchemaName = keyof typeof statSchemas;
export type StatBlock<T extends StatSchemaName> = z.infer<(typeof statSchemas)[T]>;
export type HullStats = StatBlock<'ship'>;
export type ModuleStats = StatBlock<'module'>;
export type ContainerStats = StatBlock<'container'>;

export const SECURITY_LEVELS = ['safe', 'regulated', 'contested', 'lawless'] as const;
export type Security = (typeof SECURITY_LEVELS)[number];
