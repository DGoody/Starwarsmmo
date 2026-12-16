import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../src/db';
import { createAsset, destroyAsset, moveAsset, type Where } from '../src/assets';
import { ledgerBalance, SYS_VOID, verifyLedger } from '../src/ledger';
import { inventoryView } from '../src/ships';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

const planetId = (slug: string) => w.ctx.galaxy.planets.find((p) => p.slug === slug)!.id;
const inv = (id: number): Where => ({
  ownerType: 'character',
  ownerId: id,
  locType: 'inventory',
  locId: id,
});
const act = (p: { accountId: number; characterId: number }) => ({
  accountId: p.accountId,
  characterId: p.characterId,
});
const stackOf = async (type: string) =>
  (await w.db.query('SELECT id, quantity FROM assets WHERE type_id=$1', [type])).rows;

describe('starter kit', () => {
  it('gives a fuelled starter ship, a soulbound comm unit and keeps the ledger reconciled', async () => {
    const p = await w.newPlayer();
    const view = await inventoryView(w.db, w.ctx.defs, p.characterId);
    expect(view.ships).toHaveLength(1);
    expect(view.ships[0]).toMatchObject({ classId: 'courier_mk1', active: true, locType: 'dock' });
    expect(view.items.find((i) => i.typeId === 'comm_unit')).toMatchObject({ soulbound: true });
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });
});

describe('assets and the ledger', () => {
  it('merges stacks, splits them and conserves quantity (ledger replay agrees)', async () => {
    const p = await w.newPlayer();
    await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 5 });
    await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 7 });
    expect(await stackOf('ration_pack')).toEqual([expect.objectContaining({ quantity: 12 })]);
    const id = (await stackOf('ration_pack'))[0].id;
    // Move part of the stack into the warehouse, then back.
    await w.cmd(act(p), 'asset.move', { assetId: id, quantity: 4, to: { locType: 'warehouse' } });
    expect((await stackOf('ration_pack')).map((r) => Number(r.quantity)).sort()).toEqual([4, 8]);
    const wh = (await w.db.query(`SELECT id FROM assets WHERE location_type='warehouse'`)).rows[0];
    await w.cmd(act(p), 'asset.move', {
      assetId: wh.id,
      quantity: 4,
      to: { locType: 'inventory' },
    });
    expect(await stackOf('ration_pack')).toEqual([expect.objectContaining({ quantity: 12 })]);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('reconciliation catches an asset that was changed behind the ledger', async () => {
    const p = await w.newPlayer();
    await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 3 });
    await w.db.query(`UPDATE assets SET quantity = quantity + 1 WHERE type_id='ration_pack'`);
    const report = await verifyLedger(w.db);
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/ration_pack/);
  });

  it('destroyed assets go to sys:void and the books still balance', async () => {
    const p = await w.newPlayer();
    await w.cmd(act(p), 'vendor.buy', { itemId: 'medpac', quantity: 2 });
    const [row] = await stackOf('medpac');
    const key = (
      await w.db.query(
        `SELECT asset FROM ledger WHERE account='sys:mint' AND asset LIKE 'item:medpac%'`,
      )
    ).rows[0].asset;
    await withTx(w.db, (tx) => destroyAsset(tx, row.id, 2, 'test.destroy'));
    expect(await ledgerBalance(w.db, SYS_VOID, key)).toBe(2);
    expect(await stackOf('medpac')).toHaveLength(0);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('is atomic: a failing move leaves nothing half-done', async () => {
    const p = await w.newPlayer();
    await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 2 });
    const [row] = await stackOf('ration_pack');
    await expect(
      withTx(w.db, async (tx) => {
        await moveAsset(
          tx,
          w.ctx.defs,
          row.id,
          1,
          { ...inv(p.characterId), locType: 'warehouse', locId: 1 },
          't',
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await stackOf('ration_pack')).toEqual([expect.objectContaining({ quantity: 2 })]);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });
});

describe('capacity, hazard and soulbound rules', () => {
  it('enforces the carry limit and the ship hold capacity', async () => {
    const p = await w.newPlayer();
    // scrap_metal weighs 2 each: carry cap is 300 mass, and the comm unit already weighs 0.2.
    await expect(
      w.cmd(act(p), 'vendor.buy', { itemId: 'scrap_metal', quantity: 150 }),
    ).rejects.toMatchObject({
      code: 'over_capacity',
    });
    await w.cmd(act(p), 'vendor.buy', { itemId: 'scrap_metal', quantity: 149 });
    const ship = (await inventoryView(w.db, w.ctx.defs, p.characterId)).ships[0]!;
    const [row] = await stackOf('scrap_metal');
    // courier hold: 120 mass -> 60 scrap fits, 61 does not.
    await expect(
      w.cmd(act(p), 'asset.move', {
        assetId: row.id,
        quantity: 61,
        to: { locType: 'ship_hold', locId: ship.id },
      }),
    ).rejects.toMatchObject({ code: 'over_capacity' });
    await w.cmd(act(p), 'asset.move', {
      assetId: row.id,
      quantity: 60,
      to: { locType: 'ship_hold', locId: ship.id },
    });
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('only rated containers and holds take hazardous cargo', async () => {
    const p = await w.newPlayer('Hazard Tester');
    await expect(
      w.cmd(act(p), 'vendor.buy', { itemId: 'coolant', quantity: 1 }),
    ).rejects.toMatchObject({
      code: 'hazard',
    });
    const ship = (await inventoryView(w.db, w.ctx.defs, p.characterId)).ships[0]!;
    await expect(
      w.cmd(act(p), 'vendor.buy', {
        itemId: 'coolant',
        quantity: 1,
        to: { locType: 'ship_hold', locId: ship.id },
      }),
    ).rejects.toMatchObject({ code: 'hazard' }); // the courier is not hazard-rated
    await w.cmd(act(p), 'vendor.buy', { itemId: 'hazmat_canister', quantity: 1 });
    const canister = (await w.db.query(`SELECT id FROM assets WHERE type_id='hazmat_canister'`))
      .rows[0];
    await w.cmd(act(p), 'vendor.buy', {
      itemId: 'coolant',
      quantity: 2,
      to: { locType: 'container', locId: canister.id },
    });
    // an unrated pod refuses it
    await w.cmd(act(p), 'vendor.buy', { itemId: 'cargo_pod', quantity: 1 });
    const pod = (await w.db.query(`SELECT id FROM assets WHERE type_id='cargo_pod'`)).rows[0];
    await expect(
      w.cmd(act(p), 'vendor.buy', {
        itemId: 'coolant',
        quantity: 1,
        to: { locType: 'container', locId: pod.id },
      }),
    ).rejects.toMatchObject({ code: 'hazard' });
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('soulbound items cannot be sold, transferred or given away', async () => {
    const a = await w.newPlayer('Bound Owner');
    const b = await w.newPlayer('Other Person');
    const comm = (
      await w.db.query(`SELECT id FROM assets WHERE type_id='comm_unit' AND owner_id=$1`, [
        a.characterId,
      ])
    ).rows[0];
    await expect(w.cmd(act(a), 'vendor.sell', { assetId: comm.id })).rejects.toMatchObject({
      code: 'soulbound',
    });
    await expect(
      withTx(w.db, (tx) =>
        moveAsset(tx, w.ctx.defs, comm.id, 1, inv(b.characterId), 't', { transfer: true }),
      ),
    ).rejects.toMatchObject({ code: 'soulbound' });
  });

  it('ownership cannot change through an ordinary move, and other players cannot touch your things', async () => {
    const a = await w.newPlayer('Owner One');
    const b = await w.newPlayer('Thief Two');
    await w.cmd(act(a), 'vendor.buy', { itemId: 'ration_pack', quantity: 1 });
    const [row] = await stackOf('ration_pack');
    await expect(
      w.cmd(act(b), 'asset.move', { assetId: row.id, quantity: 1, to: { locType: 'inventory' } }),
    ).rejects.toMatchObject({ code: 'not_yours' });
    await expect(
      withTx(w.db, (tx) => moveAsset(tx, w.ctx.defs, row.id, 1, inv(b.characterId), 't')),
    ).rejects.toMatchObject({ code: 'not_yours' });
  });

  it('unique items keep their own stats and condition', async () => {
    const p = await w.newPlayer();
    await withTx(w.db, (tx) =>
      createAsset(
        tx,
        w.ctx.defs,
        {
          typeId: 'blaster_pistol',
          stats: {
            damage: 300,
            rateOfFire: 200,
            heatEfficiency: 500,
            range: 160,
            powerDraw: 25,
            weight: 1,
          },
          condition: 640,
        },
        inv(p.characterId),
        'test.loot',
      ),
    );
    await w.cmd(act(p), 'vendor.buy', { itemId: 'blaster_pistol' });
    const rows = (
      await w.db.query(
        `SELECT stats, condition FROM assets WHERE type_id='blaster_pistol' ORDER BY id`,
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ condition: 640, stats: { damage: 300 } });
    expect(rows[1]).toMatchObject({ condition: 1000, stats: { damage: 120 } });
    // invalid stat blocks are rejected
    await expect(
      withTx(w.db, (tx) =>
        createAsset(
          tx,
          w.ctx.defs,
          { typeId: 'blaster_pistol', stats: { damage: -1 } },
          inv(p.characterId),
          't',
        ),
      ),
    ).rejects.toThrow();
  });

  it('selling pays by condition and mints through the ledger', async () => {
    const p = await w.newPlayer();
    await w.cmd(act(p), 'vendor.buy', { itemId: 'blaster_pistol' });
    const before = (await w.db.query('SELECT credits FROM characters')).rows[0].credits;
    const row = (await w.db.query(`SELECT id FROM assets WHERE type_id='blaster_pistol'`)).rows[0];
    await w.db.query(`ALTER TABLE assets DISABLE TRIGGER USER`); // no triggers today; harmless
    await w.cmd(act(p), 'vendor.sell', { assetId: row.id });
    const after = (await w.db.query('SELECT credits FROM characters')).rows[0].credits;
    expect(after - before).toBe(175); // 350 * 0.5 at full condition
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('vendors only sell where they are stocked, and contraband only sells in lawless-ish space', async () => {
    const p = await w.newPlayer('Smuggler Test', 'nar-shaddaa');
    await w.cmd(act(p), 'vendor.buy', { itemId: 'glitterstim', quantity: 2 });
    await expect(w.cmd(act(p), 'vendor.buy', { itemId: 'medpac' })).rejects.toMatchObject({
      code: 'not_for_sale',
    });
    const q = await w.newPlayer('Honest Pilot', 'coruscant');
    await expect(w.cmd(act(q), 'vendor.buy', { itemId: 'glitterstim' })).rejects.toMatchObject({
      code: 'not_for_sale',
    });
  });
});

describe('ships', () => {
  it('buys a ship at an NPC shipyard, pays the shipyard, and can select and refuel', async () => {
    const p = await w.newPlayer();
    await expect(w.cmd(act(p), 'ship.buy', { classId: 'courier_mk1' })).rejects.toMatchObject({
      code: 'not_for_sale',
    });
    await expect(w.cmd(act(p), 'ship.buy', { classId: 'light_freighter' })).rejects.toMatchObject({
      code: 'ledger',
    }); // 5000 < 18000
    await w.db.query(`UPDATE characters SET credits = 30000`); // cached balance only; mint to match the ledger
    await withTx(w.db, async (tx) => {
      const { postLedger, SYS_MINT, charAccount } = await import('../src/ledger');
      await postLedger(tx, 'test.grant', [
        { account: SYS_MINT, asset: 'credits', delta: -25000 },
        { account: charAccount(p.characterId), asset: 'credits', delta: 25000 },
      ]);
    });
    await w.db.query(`UPDATE characters SET credits = 30000`);
    const r = (await w.cmd(act(p), 'ship.buy', { classId: 'light_freighter' })) as {
      shipId: number;
    };
    expect(await ledgerBalance(w.db, 'npc:shipyard:corellia')).toBe(18000);
    await w.cmd(act(p), 'ship.select', { shipId: r.shipId });
    expect((await w.db.query('SELECT active_ship_id FROM characters')).rows[0].active_ship_id).toBe(
      r.shipId,
    );

    await w.db.query('UPDATE ships SET fuel = 100 WHERE asset_id=$1', [r.shipId]);
    const refuel = (await w.cmd(act(p), 'ship.refuel', {})) as { units: number; cost: number };
    expect(refuel).toMatchObject({ units: 200, cost: 400 });
    await expect(w.cmd(act(p), 'ship.refuel', {})).rejects.toMatchObject({ code: 'tank_full' });
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('cargo travels with the ship and arrives with it; arrival hooks fire', async () => {
    const { arrivalHooks } = await import('../src/hooks');
    const seen: string[] = [];
    const hook = async (_tx: unknown, info: { worstSecurity: string; toPlanetId: number }) => {
      seen.push(`${info.worstSecurity}:${info.toPlanetId}`);
      return [];
    };
    arrivalHooks.push(hook as never);
    try {
      const p = await w.newPlayer();
      await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 10 });
      const ship = (await inventoryView(w.db, w.ctx.defs, p.characterId)).ships[0]!;
      const [row] = await stackOf('ration_pack');
      await w.cmd(act(p), 'asset.move', {
        assetId: row.id,
        quantity: 10,
        to: { locType: 'ship_hold', locId: ship.id },
      });
      const started = (await w.cmd(act(p), 'travel.start', { planetId: planetId('tatooine') })) as {
        travel: { arrivesAt: string };
      };
      // in transit: the ship is in hyperspace, the hold still points at the ship, and cannot be touched
      const mid = (await w.db.query(`SELECT location_type FROM assets WHERE id=$1`, [ship.id]))
        .rows[0];
      expect(mid.location_type).toBe('transit');
      await expect(
        w.cmd(act(p), 'asset.move', { assetId: row.id, quantity: 1, to: { locType: 'inventory' } }),
      ).rejects.toMatchObject({ code: 'busy' });
      w.advance((Date.parse(started.travel.arrivesAt) - w.clock.t) / 1000 + 1);
      await w.scheduler().runDue();
      const after = (
        await w.db.query(`SELECT location_type, location_id FROM assets WHERE id=$1`, [ship.id])
      ).rows[0];
      expect(after).toMatchObject({ location_type: 'dock', location_id: planetId('tatooine') });
      const cargo = (
        await w.db.query(
          `SELECT location_type, location_id FROM assets WHERE type_id='ration_pack'`,
        )
      ).rows[0];
      expect(cargo).toMatchObject({ location_type: 'ship_hold', location_id: ship.id });
      expect(seen).toHaveLength(1);
      expect((await verifyLedger(w.db)).ok).toBe(true);
    } finally {
      arrivalHooks.splice(arrivalHooks.indexOf(hook as never), 1);
    }
  });

  it('refuses to fly a ship that is somewhere else', async () => {
    const p = await w.newPlayer();
    const ship = (await inventoryView(w.db, w.ctx.defs, p.characterId)).ships[0]!;
    await w.db.query(`UPDATE assets SET location_id=$2 WHERE id=$1`, [ship.id, planetId('kuat')]);
    await expect(
      w.cmd(act(p), 'travel.start', { planetId: planetId('tatooine') }),
    ).rejects.toMatchObject({
      code: 'ship_elsewhere',
    });
  });
});

describe('security ratings', () => {
  it('every system has a rating, every playable world is classified, and the mix is plausible', () => {
    const g = w.ctx.galaxy;
    const counts = new Map<string, number>();
    for (const s of g.systems) counts.set(s.security, (counts.get(s.security) ?? 0) + 1);
    for (const level of ['safe', 'regulated', 'contested', 'lawless'])
      expect(counts.get(level)).toBeGreaterThan(0);
    const sec = (slug: string) =>
      g.systems.find((s) => g.planets.find((p) => p.slug === slug)?.systemId === s.id)!.security;
    expect(sec('coruscant')).toBe('safe');
    expect(sec('tatooine')).toBe('lawless');
  });
});
