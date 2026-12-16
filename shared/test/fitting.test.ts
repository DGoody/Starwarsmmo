import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeFit,
  previewRefit,
  slotsOf,
  statSchemas,
  STACKING_PENALTY,
  type FittedModule,
  type HullStats,
  type ModuleStats,
} from '../src';

const content = (f: string) =>
  JSON.parse(readFileSync(path.join(__dirname, '../../content', f), 'utf8'));
const ships: {
  id: string;
  stats: unknown;
  stockFit: Record<string, string>;
}[] = content('ships.json').ships;
const items: { id: string; defaultStats: unknown }[] = content('items.json').items;
const mod = (id: string): ModuleStats =>
  statSchemas.module.parse(items.find((i) => i.id === id)!.defaultStats);
const hullOf = (id: string): HullStats =>
  statSchemas.ship.parse(ships.find((s) => s.id === id)!.stats);
const stock = (id: string): FittedModule[] =>
  Object.entries(ships.find((s) => s.id === id)!.stockFit).map(([slotId, m]) => ({
    slotId,
    stats: mod(m),
  }));
const fit = (id: string, extra: FittedModule[] = [], drop: string[] = []) =>
  computeFit(hullOf(id), [...stock(id).filter((f) => !drop.includes(f.slotId)), ...extra]);

describe('stock fits (golden)', () => {
  // Golden values: the derived ship stats for each hull's stock fit. They deliberately reproduce
  // the flat ship numbers the game used before fitting existed, so travel and combat balance hold.
  it.each([
    [
      'courier_mk1',
      {
        cargoMass: 120,
        cargoVolume: 120,
        fuelCapacity: 150,
        burnRate: 1,
        sublightSpeed: 100,
        hyperdriveClass: 1,
        hazardRated: false,
        combat: { attack: 60, defense: 60, evasion: 120, hull: 300 },
      },
      { pg: 48, cpu: 18, heat: 17, volume: 20 },
    ],
    [
      'light_freighter',
      {
        cargoMass: 600,
        cargoVolume: 600,
        fuelCapacity: 300,
        burnRate: 1.2,
        sublightSpeed: 90,
        hyperdriveClass: 1,
        hazardRated: false,
        combat: { attack: 100, defense: 140, evasion: 70, hull: 700 },
      },
      { pg: 85, cpu: 28, heat: 28, volume: 42 },
    ],
    [
      'hazmat_hauler',
      {
        cargoMass: 500,
        cargoVolume: 500,
        fuelCapacity: 300,
        burnRate: 1.5,
        sublightSpeed: 80,
        hyperdriveClass: 0.9,
        hazardRated: true,
        combat: { attack: 60, defense: 160, evasion: 50, hull: 800 },
      },
      { pg: 68, cpu: 20, heat: 18, volume: 54 },
    ],
    [
      'interceptor_mk1',
      {
        cargoMass: 80,
        cargoVolume: 80,
        fuelCapacity: 200,
        burnRate: 1.5,
        sublightSpeed: 160,
        hyperdriveClass: 1.6,
        hazardRated: false,
        combat: { attack: 180, defense: 90, evasion: 200, hull: 400 },
      },
      { pg: 98, cpu: 39, heat: 46, volume: 27 },
    ],
  ])('%s', (id, ship, usage) => {
    const r = fit(id);
    expect(r.violations).toEqual([]);
    expect(r.flightReady).toBe(true);
    expect(r.ship).toMatchObject(ship);
    expect(r.usage).toEqual(usage);
  });

  it('is deterministic: the same inputs give identical output', () => {
    expect(JSON.stringify(fit('courier_mk1'))).toBe(JSON.stringify(fit('courier_mk1')));
  });
});

describe('slots', () => {
  it('expands a layout into stable slot ids', () => {
    expect(slotsOf(hullOf('interceptor_mk1')).map((s) => s.id)).toEqual(
      expect.arrayContaining(['reactor1', 'weapon1', 'weapon2', 'weapon3', 'internal2']),
    );
  });
  it('rejects the wrong kind, and a module too big for the slot', () => {
    const wrong = fit('courier_mk1', [{ slotId: 'external1', stats: mod('laser_s_t1') }]);
    expect(wrong.violations.map((v) => v.code)).toContain('wrong_slot');
    const big = fit('courier_mk1', [{ slotId: 'internal1', stats: mod('cargo_expander_m') }]);
    expect(big.violations.map((v) => v.code)).toContain('too_big');
    const core = fit('courier_mk1', [{ slotId: 'shield1', stats: mod('shield_gen_m_t1') }]);
    expect(core.violations.map((v) => v.code)).toContain('too_big');
  });
  it('rejects unknown slots and two modules in one slot', () => {
    expect(
      fit('courier_mk1', [{ slotId: 'nope1', stats: mod('laser_s_t1') }]).violations[0]!.code,
    ).toBe('unknown_slot');
    expect(
      fit('courier_mk1', [{ slotId: 'weapon1', stats: mod('laser_s_t1') }]).violations[0]!.code,
    ).toBe('slot_taken');
  });
});

describe('budgets', () => {
  it('reports the exact shortfall when power runs out', () => {
    // courier stock draws 48 of 60 PG; a shield generator adds 20.
    const r = fit('courier_mk1', [{ slotId: 'shield1', stats: mod('shield_gen_s_t1') }]);
    expect(r.valid).toBe(false);
    expect(r.violations.map((v) => v.message)).toContain('Short 8 power grid');
    expect(r.flightReady).toBe(false);
  });
  it('lets a bigger reactor pay for it', () => {
    const r = fit(
      'courier_mk1',
      [{ slotId: 'shield1', stats: mod('shield_gen_s_t1') }],
      ['reactor1'],
    );
    expect(r.valid).toBe(false); // no reactor at all: no power
    const ok = computeFit(hullOf('courier_mk1'), [
      ...stock('courier_mk1').filter((f) => f.slotId !== 'reactor1'),
      { slotId: 'reactor1', stats: mod('reactor_s_t2') },
      { slotId: 'shield1', stats: mod('shield_gen_s_t1') },
    ]);
    expect(ok.violations).toEqual([]);
    expect(ok.derived.shieldHp).toBe(40);
  });
  it('enforces CPU, thermal and module volume', () => {
    const cpu = fit('courier_mk1', [
      { slotId: 'sensor1', stats: mod('sensor_s_t1') },
      { slotId: 'utility1', stats: mod('signature_dampener_s') },
    ]);
    expect(cpu.violations.map((v) => v.code)).toContain('cpu');
    const heat = fit('courier_mk1', [
      { slotId: 'shield1', stats: mod('shield_gen_s_t1') },
      { slotId: 'internal1', stats: mod('shield_booster_s') },
    ]);
    expect(heat.violations.map((v) => v.code)).toContain('thermal');
  });
});

describe('flight readiness', () => {
  it('needs every mandatory core component', () => {
    const r = fit('courier_mk1', [], ['hyperdrive1']);
    expect(r.flightReady).toBe(false);
    expect(r.flightBlockers).toContain('no hyperdrive fitted');
  });
  it('blocks a ship too heavy for its hyperdrive', () => {
    // 78 dry mass + 15 armour = 93 > the class 1.0 small drive limit of 90
    const r = fit('courier_mk1', [{ slotId: 'external1', stats: mod('armor_plate_s') }]);
    expect(r.valid).toBe(true);
    expect(r.flightReady).toBe(false);
    expect(r.flightBlockers[0]).toMatch(/exceeds the hyperdrive limit of 90/);
  });
});

describe('pipeline', () => {
  it('applies flat adds before percentages, and wear scales a module', () => {
    const base = fit('courier_mk1');
    const armored = computeFit(hullOf('courier_mk1'), [
      ...stock('courier_mk1').filter((f) => f.slotId !== 'engine1'),
      { slotId: 'engine1', stats: mod('engine_s_t2') },
    ]);
    expect(armored.derived.sublightSpeed).toBeGreaterThan(base.derived.sublightSpeed);
    const worn = computeFit(hullOf('courier_mk1'), [
      ...stock('courier_mk1').filter((f) => f.slotId !== 'weapon1'),
      { slotId: 'weapon1', stats: mod('laser_s_t1'), condition: 0 },
    ]);
    expect(worn.derived.attack).toBe(30); // wear floors a module at half output
  });
  it('diminishes stacked percentage modifiers in one group', () => {
    // freighter: two shield boosters on a shield generator
    const hull = hullOf('light_freighter');
    const withShield = (n: number) =>
      computeFit(hull, [
        ...stock('light_freighter'),
        { slotId: 'shield1', stats: mod('shield_gen_m_t1') },
        ...Array.from({ length: n }, (_, i) => ({
          slotId: `internal${i + 1}`,
          stats: mod('shield_booster_s'),
        })),
      ]).derived.shieldHp;
    expect(withShield(0)).toBe(120);
    expect(withShield(1)).toBe(144);
    expect(withShield(2)).toBeCloseTo(120 * 1.2 * (1 + 0.2 * STACKING_PENALTY[1]), 5);
  });
  it('degrades speed and raises burn when over the hull mass rating', () => {
    const hull = { ...hullOf('courier_mk1'), massRating: 39 };
    const r = computeFit(hull, stock('courier_mk1'));
    expect(r.derived.sublightSpeed).toBeLessThan(100);
    expect(r.derived.burnRate).toBeGreaterThan(1);
  });
  it('applies external modifiers by stage (skill, mode, temporary)', () => {
    const r = computeFit(hullOf('courier_mk1'), stock('courier_mk1'), [
      { stage: 'skill', stat: 'sublightSpeed', op: 'pct', value: 0.1 },
      { stage: 'mode', stat: 'signature', op: 'pct', value: -0.5 },
    ]);
    expect(r.derived.sublightSpeed).toBeCloseTo(110, 5);
    expect(r.derived.signature).toBeLessThan(fit('courier_mk1').derived.signature);
  });
  it('previews a refit without mutating the inputs', () => {
    const fitted = stock('courier_mk1');
    const before = JSON.stringify(fitted);
    const p = previewRefit(hullOf('courier_mk1'), fitted, 'internal1', mod('cargo_expander_s'));
    expect(p.derived.cargoMass).toBe(160);
    expect(JSON.stringify(fitted)).toBe(before);
  });
});
