/** Galaxy graph types and pure pathfinding / travel formulas shared by client and server. */

export interface SystemInfo {
  id: number;
  slug: string;
  name: string;
  x: number;
  y: number;
  region: string | null; // e.g. 'Core Worlds', 'Outer Rim'
  sector: string | null; // e.g. 'Arkanis sector'
  grid: string | null; // Standard Galactic Grid cell, e.g. 'R-16'
  security: 'safe' | 'regulated' | 'contested' | 'lawless';
}
export interface LaneInfo {
  a: number; // system id
  b: number; // system id
  seconds: number; // base travel time in seconds (before TIME_SCALE)
  route: string | null; // named hyperspace route this leg belongs to, if canon
  inferred: boolean; // true when the lane is a placeholder link, not a documented route leg
}
export interface LocationInfo {
  id: number;
  slug: string;
  kind: string;
  name: string;
  description: string;
}
export interface PlanetInfo {
  id: number;
  slug: string;
  systemId: number;
  name: string;
  kind: string;
  description: string;
  parentId: number | null; // set for moons
  playable: boolean; // has locations and can be travelled to
  locations: LocationInfo[];
}
export interface GalaxyData {
  systems: SystemInfo[];
  lanes: LaneInfo[];
  planets: PlanetInfo[];
}

/** Time to hop between planets inside the same system, in base seconds. */
export const INTRA_SYSTEM_SECONDS = 90;

export interface TravelPlan {
  systemPath: number[]; // system ids, inclusive of both ends
  baseSeconds: number;
}

/** Dijkstra over hyperlanes between two planets. Returns null if unreachable or same planet. */
export function planTravel(
  galaxy: GalaxyData,
  fromPlanetId: number,
  toPlanetId: number,
): TravelPlan | null {
  if (fromPlanetId === toPlanetId) return null;
  const from = galaxy.planets.find((p) => p.id === fromPlanetId);
  const to = galaxy.planets.find((p) => p.id === toPlanetId);
  if (!from || !to || !from.playable || !to.playable) return null;

  let systemPath: number[];
  let baseSeconds: number;
  if (from.systemId === to.systemId) {
    systemPath = [from.systemId];
    baseSeconds = INTRA_SYSTEM_SECONDS;
  } else {
    const adj = new Map<number, { to: number; seconds: number }[]>();
    const add = (x: number, y: number, seconds: number) => {
      const list = adj.get(x) ?? [];
      list.push({ to: y, seconds });
      adj.set(x, list);
    };
    for (const l of galaxy.lanes) {
      add(l.a, l.b, l.seconds);
      add(l.b, l.a, l.seconds);
    }
    const dist = new Map<number, number>([[from.systemId, 0]]);
    const prev = new Map<number, number>();
    const done = new Set<number>();
    // Galaxy is ~200 nodes; a linear-scan Dijkstra is plenty.
    for (;;) {
      let u: number | null = null;
      let best = Infinity;
      for (const [id, d] of dist) {
        if (!done.has(id) && d < best) {
          best = d;
          u = id;
        }
      }
      if (u === null || u === to.systemId) break;
      done.add(u);
      for (const e of adj.get(u) ?? []) {
        const nd = best + e.seconds;
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, u);
        }
      }
    }
    const total = dist.get(to.systemId);
    if (total === undefined) return null;
    systemPath = [to.systemId];
    while (systemPath[0] !== from.systemId) systemPath.unshift(prev.get(systemPath[0]!)!);
    baseSeconds = total + INTRA_SYSTEM_SECONDS; // launch + landing overhead
  }
  return { systemPath, baseSeconds };
}

/** Real-time duration of a trip given the server's TIME_SCALE (>=1 speeds things up). */
export function scaledSeconds(baseSeconds: number, timeScale: number): number {
  return Math.max(1, Math.round(baseSeconds / timeScale));
}

/** Fuel units for a trip: burnRate is units per 100 base seconds of hyperspace time. */
export function fuelCost(baseSeconds: number, burnRate: number): number {
  return Math.ceil((baseSeconds / 100) * burnRate);
}

/** Real duration of a trip: the ship's hyperdrive class divides route time, then the server time scale. */
export function tripSeconds(
  baseSeconds: number,
  hyperdriveClass: number,
  timeScale: number,
): number {
  return scaledSeconds(baseSeconds / hyperdriveClass, timeScale);
}

const SECURITY_RANK = { safe: 0, regulated: 1, contested: 2, lawless: 3 } as const;
/** The most dangerous security level on a route (risk hooks key off this). */
export function worstSecurity(galaxy: GalaxyData, systemPath: number[]): SystemInfo['security'] {
  let worst: SystemInfo['security'] = 'safe';
  for (const id of systemPath) {
    const s = galaxy.systems.find((x) => x.id === id);
    if (s && SECURITY_RANK[s.security] > SECURITY_RANK[worst]) worst = s.security;
  }
  return worst;
}
