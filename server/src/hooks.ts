import type { Security } from '@swmmo/shared';
import type { Tx } from './db';
import type { GameEvent } from './events';
import type { GameContext } from './pipeline';

/**
 * Extension points. M1b ships them empty; M1c registers the encounter resolver here, so travel never
 * needs to change to gain piracy/inspection/hazard events (2A.2 risk hooks).
 */
export interface ArrivalInfo {
  characterId: number;
  shipId: number;
  fromPlanetId: number;
  toPlanetId: number;
  systemPath: number[];
  /** Most dangerous security rating on the route. */
  worstSecurity: Security;
  /** The job's scheduled time: hooks must use this, not the wall clock, for catch-up correctness. */
  at: Date;
  jobId: number;
}
export type ArrivalHook = (tx: Tx, info: ArrivalInfo, ctx: GameContext) => Promise<GameEvent[]>;
export const arrivalHooks: ArrivalHook[] = [];
