import { describe, expect, it } from 'vitest';
import { createRng, planTravel, type GalaxyData } from '../src';

describe('rng', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const seq = (s: string) => {
      const r = createRng(s);
      return Array.from({ length: 5 }, () => r.int(1, 1000));
    };
    expect(seq('a')).toEqual(seq('a'));
    expect(seq('a')).not.toEqual(seq('b'));
    expect(seq('a').every((n) => n >= 1 && n <= 1000)).toBe(true);
  });
});

describe('planTravel', () => {
  const galaxy: GalaxyData = {
    systems: [1, 2, 3, 4].map((id) => ({
      id,
      slug: `s${id}`,
      name: `S${id}`,
      x: 0,
      y: 0,
      region: null,
      sector: null,
      grid: null,
    })),
    lanes: [
      { a: 1, b: 2, seconds: 100, route: null, inferred: false },
      { a: 2, b: 3, seconds: 100, route: null, inferred: false },
      { a: 1, b: 3, seconds: 500, route: null, inferred: false },
    ],
    planets: [1, 2, 3, 4].map((id) => ({
      id,
      slug: `p${id}`,
      systemId: id,
      name: `P${id}`,
      kind: '',
      description: '',
      parentId: null,
      playable: true,
      locations: [],
    })),
  };
  it('takes the fastest route', () => {
    expect(planTravel(galaxy, 1, 3)!.systemPath).toEqual([1, 2, 3]);
  });
  it('refuses routes to or from planets that are not playable', () => {
    const g = {
      ...galaxy,
      planets: galaxy.planets.map((p) => (p.id === 3 ? { ...p, playable: false } : p)),
    };
    expect(planTravel(g, 1, 3)).toBeNull();
    expect(planTravel(g, 3, 1)).toBeNull();
  });
  it('returns null for same planet or disconnected systems', () => {
    expect(planTravel(galaxy, 1, 1)).toBeNull();
    expect(planTravel(galaxy, 1, 4)).toBeNull();
  });
});
