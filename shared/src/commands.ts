import { z } from 'zod';

/** Where a player can put things: carried, in a ship hold or container, or stored at the current planet. */
export const destinationSchema = z.object({
  locType: z.enum(['inventory', 'ship_hold', 'container', 'warehouse']),
  locId: z.number().int().positive().optional(),
});
export type Destination = z.infer<typeof destinationSchema>;

/** Every state change is a command. Payload schemas live here so client and server agree. */
export const commandSchemas = {
  'character.create': z.object({
    name: z
      .string()
      .trim()
      .min(3)
      .max(24)
      .regex(/^[A-Za-z][A-Za-z '-]*$/, "letters, spaces, - and ' only"),
    startPlanet: z.string().min(1),
  }),
  'travel.start': z.object({ planetId: z.number().int().positive() }),
  'ship.buy': z.object({ classId: z.string().min(1) }),
  'ship.refuel': z.object({ units: z.number().int().positive().optional() }),
  'ship.select': z.object({ shipId: z.number().int().positive() }),
  'asset.move': z.object({
    assetId: z.number().int().positive(),
    quantity: z.number().int().positive().default(1),
    to: destinationSchema,
  }),
  'vendor.buy': z.object({
    itemId: z.string().min(1),
    quantity: z.number().int().positive().max(10_000).default(1),
    to: destinationSchema.optional(),
  }),
  'ship.fit': z.object({
    shipId: z.number().int().positive(),
    assetId: z.number().int().positive(),
    slotId: z.string().min(1),
  }),
  'ship.unfit': z.object({
    shipId: z.number().int().positive(),
    slotId: z.string().min(1),
    to: destinationSchema.optional(),
  }),
  'ship.repair': z.object({}),
  'ship.insure': z.object({}),
  'contract.create': z.object({
    templateId: z.string().min(1),
    itemType: z.string().min(1),
    quantity: z.number().int().positive().max(10_000),
    toPlanet: z.string().min(1),
    reward: z.number().int().positive(),
  }),
  'contract.accept': z.object({ contractId: z.number().int().positive() }),
  'contract.deliver': z.object({ contractId: z.number().int().positive() }),
  'contract.cancel': z.object({ contractId: z.number().int().positive() }),
  'scan.wrecks': z.object({}),
  'salvage.start': z.object({ wreckId: z.number().int().positive() }),
  'salvage.cancel': z.object({}),
  'wreck.loot': z.object({ wreckId: z.number().int().positive() }),
  'knowledge.share': z.object({
    kind: z.string().min(1),
    key: z.string().min(1),
    toCharacterId: z.number().int().positive(),
  }),
  'mail.send': z.object({
    to: z.string().trim().min(3).max(24),
    subject: z.string().trim().min(1).max(80),
    body: z.string().trim().min(1).max(2000),
  }),
  'mail.read': z.object({ mailId: z.number().int().positive() }),
  'chat.say': z.object({ text: z.string().trim().min(1).max(300) }),
  'social.set': z.object({
    characterId: z.number().int().positive(),
    kind: z.enum(['contact', 'block']),
    on: z.boolean(),
  }),
  'report.create': z.object({
    characterId: z.number().int().positive(),
    reason: z.string().trim().min(3).max(500),
  }),
  'vendor.sell': z.object({
    assetId: z.number().int().positive(),
    quantity: z.number().int().positive().default(1),
  }),
} as const;

export type CommandType = keyof typeof commandSchemas;
export type CommandPayload<T extends CommandType> = z.infer<(typeof commandSchemas)[T]>;

export const STARTING_CREDITS = 5000;

export interface ShipView {
  id: number;
  classId: string;
  name: string;
  fuel: number;
  fuelCapacity: number;
  burnRate: number;
  hyperdriveClass: number;
  cargoMass: number;
  cargoVolume: number;
  status: 'ready' | 'traveling' | 'disabled';
  planetId: number | null;
  hazardRated: boolean;
}

export interface CharacterView {
  id: number;
  name: string;
  credits: number;
  planetId: number | null;
  locationId: number | null;
  status: 'idle' | 'traveling' | 'downed';
  injuredUntil: string | null;
  /** The ship used for travel (null only if the character has none). */
  ship: ShipView | null;
  travel: null | {
    fromPlanetId: number;
    toPlanetId: number;
    startedAt: string;
    arrivesAt: string;
    systemPath: number[];
  };
}

/** Server -> client push messages over WebSocket. */
export type ServerEvent =
  | { type: 'hello'; character: CharacterView | null }
  | { type: 'travel.started'; character: CharacterView }
  | { type: 'travel.arrived'; character: CharacterView; planetName: string }
  | { type: 'inventory.changed' }
  /** A persisted notification (replayable by seq). */
  | { type: 'notification'; seq: number; kind: string; data: Record<string, unknown> }
  | { type: 'chat'; planetId: number; from: string; text: string };
