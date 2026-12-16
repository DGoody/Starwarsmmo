import { z } from 'zod';

/**
 * Typed stat blocks (2A.1). Crafting fills these now; combat reads them later. Defining weapon, armor
 * and ship schemas up front means no later retrofit of what an item "is".
 */
const n = z.number().min(0);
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
  shipComponent: z.object({
    slot: z.enum([
      'hyperdrive',
      'sublight',
      'shield',
      'sensor',
      'weapon',
      'power',
      'computer',
      'cargo',
    ]),
    quality: n,
    powerDraw: n,
    mass: n,
  }),
  tool: z.object({ kind: z.string().min(1), quality: n, wearPerUse: n }),
  consumable: z.object({ effect: z.string().min(1), potency: n }),
  structure: z.object({ power: n, capacity: n, upkeep: n, footprint: n }),
  container: z.object({ massCap: n, volumeCap: n, hazardRated: z.boolean() }),
  ship: z.object({
    hullClass: z.enum(['light', 'medium', 'heavy']),
    cargoMass: n,
    cargoVolume: n,
    fuelCapacity: n,
    /** fuel units burned per 100 base seconds of hyperspace travel */
    burnRate: n,
    sublightSpeed: n,
    /** travel-time divisor: 2.0 flies the same route in half the time */
    hyperdriveClass: z.number().min(0.1),
    crewSlots: z.number().int().min(1),
    hardpoints: z.number().int().min(0),
    componentSlots: z.number().int().min(0),
    hazardRated: z.boolean(),
    combat: z.object({ attack: n, defense: n, evasion: n, hull: n }),
  }),
} as const;

export type StatSchemaName = keyof typeof statSchemas;
export type StatBlock<T extends StatSchemaName> = z.infer<(typeof statSchemas)[T]>;
export type ShipStats = StatBlock<'ship'>;
export type ContainerStats = StatBlock<'container'>;

export const SECURITY_LEVELS = ['safe', 'regulated', 'contested', 'lawless'] as const;
export type Security = (typeof SECURITY_LEVELS)[number];
