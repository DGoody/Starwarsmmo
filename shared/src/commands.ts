import { z } from 'zod';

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
} as const;

export type CommandType = keyof typeof commandSchemas;
export type CommandPayload<T extends CommandType> = z.infer<(typeof commandSchemas)[T]>;

export const STARTING_CREDITS = 5000;

export interface CharacterView {
  id: number;
  name: string;
  credits: number;
  planetId: number | null;
  locationId: number | null;
  status: 'idle' | 'traveling';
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
  | { type: 'travel.arrived'; character: CharacterView; planetName: string };
