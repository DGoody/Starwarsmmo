import {
  MANDATORY_SLOTS,
  CORE_SLOT_KINDS,
  SLOT_KINDS,
  SLOT_SIZES,
  type EffectStat,
  type HullStats,
  type ModuleStats,
  type SlotKind,
  type SlotSize,
} from './stats';

/**
 * Ship fitting and the derived-stats pipeline (plan 3B). Pure and deterministic: the server validates
 * refits with it, the client previews with it, and simulations reuse it. Nothing here touches I/O.
 */

/** The ship shape the rest of the game consumes (travel, holds, encounters). */
export interface ShipStats {
  hullClass: HullStats['hullClass'];
  cargoMass: number;
  cargoVolume: number;
  fuelCapacity: number;
  burnRate: number;
  sublightSpeed: number;
  hyperdriveClass: number;
  crewSlots: number;
  hazardRated: boolean;
  combat: { attack: number; defense: number; evasion: number; hull: number };
}

export interface SlotDef {
  id: string;
  kind: SlotKind;
  size: SlotSize;
}

export interface FittedModule {
  slotId: string;
  stats: ModuleStats;
  /** 0-1000; missing means pristine. */
  condition?: number | null;
}

/** An extra modifier from outside the fit: skills, crew, the active mode, temporary effects (3B.6 steps 4-7). */
export interface ExtraMod {
  stage: 'skill' | 'crew' | 'mode' | 'temporary';
  stat: EffectStat;
  op: 'add' | 'pct';
  value: number;
  group?: string;
}

export type ViolationCode =
  'unknown_slot' | 'slot_taken' | 'wrong_slot' | 'too_big' | 'pg' | 'cpu' | 'thermal' | 'volume';
export interface Violation {
  code: ViolationCode;
  slotId?: string;
  message: string;
}

export interface DerivedStats {
  pgOutput: number;
  cpuCapacity: number;
  thermalCapacity: number;
  structure: number;
  armor: number;
  shieldHp: number;
  agility: number;
  sublightSpeed: number;
  hyperdriveClass: number;
  hyperdriveMassLimit: number;
  fuelCapacity: number;
  burnRate: number;
  cargoMass: number;
  cargoVolume: number;
  signature: number;
  sensorStrength: number;
  attack: number;
  salvageYield: number;
  hazardRated: boolean;
  crewSlots: number;
  /** total dry mass of hull plus modules */
  mass: number;
}

export interface FitUsage {
  pg: number;
  cpu: number;
  heat: number;
  volume: number;
}

export interface FitResult {
  slots: SlotDef[];
  usage: FitUsage;
  derived: DerivedStats;
  violations: Violation[];
  /** structurally valid: every budget holds and every module sits in a slot that accepts it */
  valid: boolean;
  flightReady: boolean;
  flightBlockers: string[];
  ship: ShipStats;
}

/** Diminishing returns for stacked percentage modifiers in one group, strongest first (3B.4). */
export const STACKING_PENALTY = [1, 0.87, 0.57, 0.28, 0.1, 0.03] as const;

/** Stats whose module contribution is not reduced by wear: a worn reactor must not invalidate a fit. */
const UNWORN: ReadonlySet<EffectStat> = new Set(['pgOutput', 'cpuCapacity', 'thermalCapacity']);

const round = (x: number) => Math.round(x * 1000) / 1000;

/** Expands a hull's slot layout into concrete slots with stable ids (`weapon1`, `internal2`, ...). */
export function slotsOf(hull: HullStats): SlotDef[] {
  const out: SlotDef[] = [];
  // Fixed kind order, so the layout is stable however the hull JSON was stored or re-serialised.
  for (const kind of SLOT_KINDS)
    (hull.slots[kind] ?? []).forEach((size: SlotSize, i: number) =>
      out.push({ id: `${kind}${i + 1}`, kind, size }),
    );
  return out;
}

const sizeRank = (s: SlotSize) => SLOT_SIZES.indexOf(s);

/** Can this module go in this slot? Core slots need an exact size; the rest take up to the slot size. */
export function slotAccepts(slot: SlotDef, m: ModuleStats): Violation | null {
  if (m.slotKind !== slot.kind)
    return {
      code: 'wrong_slot',
      slotId: slot.id,
      message: `a ${m.slotKind} module does not fit a ${slot.kind} slot`,
    };
  const core = (CORE_SLOT_KINDS as readonly string[]).includes(slot.kind);
  if (core ? m.size !== slot.size : sizeRank(m.size) > sizeRank(slot.size))
    return {
      code: 'too_big',
      slotId: slot.id,
      message: core
        ? `${slot.kind} needs a size ${slot.size} module, this is ${m.size}`
        : `a size ${m.size} module does not fit a size ${slot.size} slot`,
    };
  return null;
}

interface Mod {
  stat: EffectStat;
  op: 'add' | 'pct';
  value: number;
  group?: string;
}

/** Applies add effects, then pct effects (stacking-penalised per group) to a base value. */
function apply(base: number, mods: Mod[]): number {
  let v = base;
  for (const m of mods) if (m.op === 'add') v += m.value;
  const grouped = new Map<string, number[]>();
  let factor = 1;
  for (const m of mods) {
    if (m.op !== 'pct') continue;
    if (m.group === undefined) factor *= 1 + m.value;
    else grouped.set(m.group, [...(grouped.get(m.group) ?? []), m.value]);
  }
  for (const vals of grouped.values()) {
    vals.sort((a, b) => Math.abs(b) - Math.abs(a));
    vals.forEach((x, i) => (factor *= 1 + x * (STACKING_PENALTY[i] ?? 0)));
  }
  return v * factor;
}

/**
 * Computes a fit. Order (3B.6): hull base; flat module adds; percentage modifiers with stacking
 * penalties; skill; crew; mode; temporary effects (overweight performance loss lives here); and
 * wear, which scales a module's own contribution (equivalent to a final scale for flat effects).
 */
export function computeFit(
  hull: HullStats,
  fitted: FittedModule[],
  extra: ExtraMod[] = [],
): FitResult {
  const slots = slotsOf(hull);
  const bySlot = new Map(slots.map((s) => [s.id, s]));
  const violations: Violation[] = [];
  const seen = new Set<string>();
  const valid: FittedModule[] = [];
  for (const f of fitted) {
    const slot = bySlot.get(f.slotId);
    if (!slot) {
      violations.push({
        code: 'unknown_slot',
        slotId: f.slotId,
        message: `this hull has no slot ${f.slotId}`,
      });
      continue;
    }
    if (seen.has(f.slotId)) {
      violations.push({
        code: 'slot_taken',
        slotId: f.slotId,
        message: `slot ${f.slotId} already holds a module`,
      });
      continue;
    }
    seen.add(f.slotId);
    const bad = slotAccepts(slot, f.stats);
    if (bad) violations.push(bad);
    else valid.push(f);
  }

  // Steps 1-3: base, flat adds, percentages.
  const mods = new Map<EffectStat, Mod[]>();
  const push = (m: Mod) => mods.set(m.stat, [...(mods.get(m.stat) ?? []), m]);
  const usage: FitUsage = { pg: 0, cpu: 0, heat: 0, volume: 0 };
  let mass = hull.mass;
  let sigAdd = 0;
  for (const f of valid) {
    const wear = 0.5 + (0.5 * (f.condition ?? 1000)) / 1000;
    usage.pg += f.stats.pg;
    usage.cpu += f.stats.cpu;
    usage.heat += f.stats.heat;
    usage.volume += f.stats.volume;
    mass += f.stats.mass;
    sigAdd += f.stats.signature;
    for (const e of f.stats.effects)
      push({
        stat: e.stat,
        op: e.op,
        value: UNWORN.has(e.stat) ? e.value : e.value * wear,
        group: e.group,
      });
  }
  // Steps 4-6: skills, crew, mode (supplied by the caller), applied as ordinary modifiers in stage order.
  for (const stage of ['skill', 'crew', 'mode'] as const)
    for (const x of extra.filter((e) => e.stage === stage)) push(x);

  const base: Record<EffectStat, number> = {
    pgOutput: 0,
    cpuCapacity: 0,
    thermalCapacity: hull.thermalCapacity,
    structure: hull.structure,
    armor: hull.armor,
    shieldHp: 0,
    agility: hull.agility,
    sublightSpeed: 0,
    hyperdriveClass: 0,
    hyperdriveMassLimit: 0,
    fuelCapacity: hull.fuelCapacity,
    burnRate: hull.burnRate,
    cargoMass: hull.cargoMass,
    cargoVolume: hull.cargoVolume,
    signature: hull.signature + sigAdd,
    sensorStrength: 0,
    attack: 0,
    salvageYield: 0,
    hazardRated: 0,
  };
  const d = {} as Record<EffectStat, number>;
  for (const k of Object.keys(base) as EffectStat[]) d[k] = apply(base[k], mods.get(k) ?? []);

  // Step 7: temporary effects, then overweight performance loss.
  for (const x of extra.filter((e) => e.stage === 'temporary')) d[x.stat] = apply(d[x.stat], [x]);
  if (mass > hull.massRating && hull.massRating > 0) {
    const r = hull.massRating / mass;
    d.sublightSpeed *= r;
    d.agility *= r;
    d.burnRate /= r;
  }

  const derived: DerivedStats = {
    pgOutput: round(d.pgOutput),
    cpuCapacity: round(d.cpuCapacity),
    thermalCapacity: round(d.thermalCapacity),
    structure: round(d.structure),
    armor: round(d.armor),
    shieldHp: round(d.shieldHp),
    agility: round(d.agility),
    sublightSpeed: round(d.sublightSpeed),
    hyperdriveClass: round(d.hyperdriveClass),
    hyperdriveMassLimit: round(d.hyperdriveMassLimit),
    fuelCapacity: round(d.fuelCapacity),
    burnRate: round(d.burnRate),
    cargoMass: round(d.cargoMass),
    cargoVolume: round(d.cargoVolume),
    signature: round(d.signature),
    sensorStrength: round(d.sensorStrength),
    attack: round(d.attack),
    salvageYield: round(d.salvageYield),
    hazardRated: d.hazardRated >= 1,
    crewSlots: hull.crewSlots,
    mass: round(mass),
  };

  // Budgets (3B.3) with specific shortfall messages.
  const over = (code: ViolationCode, label: string, used: number, cap: number) => {
    if (used > cap + 1e-9)
      violations.push({ code, message: `Short ${round(used - cap)} ${label}` });
  };
  over('pg', 'power grid', usage.pg, derived.pgOutput);
  over('cpu', 'CPU', usage.cpu, derived.cpuCapacity);
  over('thermal', 'thermal capacity', usage.heat, derived.thermalCapacity);
  over('volume', 'module volume', usage.volume, hull.moduleVolume);

  const flightBlockers: string[] = [];
  for (const k of MANDATORY_SLOTS)
    if (slots.some((s) => s.kind === k) && !valid.some((f) => f.stats.slotKind === k))
      flightBlockers.push(`no ${k.replace('_', ' ')} fitted`);
    else if (!slots.some((s) => s.kind === k)) flightBlockers.push(`hull has no ${k} slot`);
  if (flightBlockers.length === 0 && derived.hyperdriveClass <= 0)
    flightBlockers.push('hyperdrive produces no jump capability');
  if (derived.hyperdriveMassLimit > 0 && mass > derived.hyperdriveMassLimit)
    flightBlockers.push(
      `ship mass ${round(mass)} exceeds the hyperdrive limit of ${derived.hyperdriveMassLimit}`,
    );
  if (violations.length) flightBlockers.push('the fit is invalid');

  const ship: ShipStats = {
    hullClass: hull.hullClass,
    cargoMass: derived.cargoMass,
    cargoVolume: derived.cargoVolume,
    fuelCapacity: derived.fuelCapacity,
    burnRate: derived.burnRate,
    sublightSpeed: derived.sublightSpeed,
    hyperdriveClass: derived.hyperdriveClass,
    crewSlots: derived.crewSlots,
    hazardRated: derived.hazardRated,
    combat: {
      attack: derived.attack,
      defense: round(derived.armor + derived.shieldHp),
      evasion: derived.agility,
      hull: derived.structure,
    },
  };
  return {
    slots,
    usage: {
      pg: round(usage.pg),
      cpu: round(usage.cpu),
      heat: round(usage.heat),
      volume: round(usage.volume),
    },
    derived,
    violations,
    valid: violations.length === 0,
    flightReady: flightBlockers.length === 0,
    flightBlockers,
    ship,
  };
}

/** Checks one candidate refit: the fit as it would be with `module` in `slotId` (or the slot emptied). */
export function previewRefit(
  hull: HullStats,
  fitted: FittedModule[],
  slotId: string,
  module: ModuleStats | null,
  extra: ExtraMod[] = [],
): FitResult {
  const next = fitted.filter((f) => f.slotId !== slotId);
  if (module) next.push({ slotId, stats: module });
  return computeFit(hull, next, extra);
}
