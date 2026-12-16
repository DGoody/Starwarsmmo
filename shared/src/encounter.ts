import { createRng } from './rng';

/**
 * Encounter resolver (2A.4): a pure, deterministic, weighted stat contest. Same inputs + same seed
 * always give the same result, so any logged encounter can be replayed and audited. Combat v2 can
 * replace the body of `resolveContest` without touching callers (piracy, inspection, boarding, hazards).
 */
export interface Combatant {
  attack: number;
  defense: number;
  evasion: number;
  hull: number;
}

export interface ContestResult {
  winner: 'attacker' | 'defender';
  /** 0..1: how decisive the win was (|a-d| / max(a,d)). */
  margin: number;
  attackerScore: number;
  defenderScore: number;
}

const strength = (c: Combatant, edge: number) => (edge + c.evasion * 0.5 + c.hull * 0.2) * 1;

export function resolveContest(a: Combatant, d: Combatant, seed: string): ContestResult {
  const rng = createRng(`contest:${seed}`);
  const attackerScore = strength(a, a.attack) * (0.6 + 0.8 * rng.next());
  const defenderScore = strength(d, d.defense) * (0.6 + 0.8 * rng.next());
  const hi = Math.max(attackerScore, defenderScore) || 1;
  return {
    winner: attackerScore > defenderScore ? 'attacker' : 'defender',
    margin: Math.abs(attackerScore - defenderScore) / hi,
    attackerScore: Math.round(attackerScore * 100) / 100,
    defenderScore: Math.round(defenderScore * 100) / 100,
  };
}

/** Condition (0..1000) weakens a ship: 1000 = full strength, 0 = half strength. */
export const conditionFactor = (condition: number) => 0.5 + 0.5 * (condition / 1000);
export const withCondition = (c: Combatant, condition: number): Combatant => {
  const f = conditionFactor(condition);
  return { attack: c.attack * f, defense: c.defense * f, evasion: c.evasion * f, hull: c.hull * f };
};

export type Outcome = 'escaped' | 'robbed' | 'disabled' | 'destroyed';
/** How an ambush ends for the defender, given the contest (2A.6 consequence ladder). */
export function ambushOutcome(r: ContestResult): Outcome {
  if (r.winner === 'defender') return 'escaped';
  if (r.margin < 0.25) return 'robbed';
  if (r.margin < 0.6) return 'disabled';
  return 'destroyed';
}
