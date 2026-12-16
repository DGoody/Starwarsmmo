import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../src/db';
import { destroyAsset } from '../src/assets';
import { loadShipFit } from '../src/fitting';
import { charAccount, postLedger, SYS_MINT, verifyLedger } from '../src/ledger';
import { getCharacterView } from '../src/characters';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

const act = (p: { accountId: number; characterId: number }) => ({
  accountId: p.accountId,
  characterId: p.characterId,
});
const grant = async (id: number, amount: number) => {
  await withTx(w.db, (tx) =>
    postLedger(tx, 'test.grant', [
      { account: SYS_MINT, asset: 'credits', delta: -amount },
      { account: charAccount(id), asset: 'credits', delta: amount },
    ]),
  );
};
const shipOf = async (id: number) =>
  Number(
    (await w.db.query('SELECT active_ship_id FROM characters WHERE id=$1', [id])).rows[0]
      .active_ship_id,
  );
const buy = (p: { accountId: number; characterId: number }, itemId: string) =>
  w.cmd(act(p), 'vendor.buy', { itemId, quantity: 1 });
// the newest module of this type carried by the given character
const moduleId = async (type: string, characterId?: number) =>
  Number(
    (
      await w.db.query(
        `SELECT id FROM assets WHERE type_id=$1 AND location_type='inventory'
            AND ($2::bigint IS NULL OR owner_id=$2) ORDER BY id DESC`,
        [type, characterId ?? null],
      )
    ).rows[0].id,
  );

describe('ship fitting', () => {
  it('sells hulls with their stock fit, as modules located in ship slots', async () => {
    const p = await w.newPlayer();
    const ship = await shipOf(p.characterId);
    const fit = await loadShipFit(w.db, ship);
    expect(fit.modules.map((m) => m.slotId)).toEqual([
      'engine1',
      'hyperdrive1',
      'life_support1',
      'nav1',
      'reactor1',
      'weapon1',
    ]);
    expect(fit.result.flightReady).toBe(true);
    const rows = await w.db.query(`SELECT location_type FROM assets WHERE type_id='reactor_s_t1'`);
    expect(rows.rows[0].location_type).toBe('ship_slot');
    expect(await verifyLedger(w.db)).toMatchObject({ ok: true });
  });

  it('rejects a fit that breaks a budget, with the shortfall, then accepts it after a reactor swap', async () => {
    const p = await w.newPlayer();
    await grant(p.characterId, 20000);
    const ship = await shipOf(p.characterId);
    await buy(p, 'shield_gen_s_t1');
    await expect(
      w.cmd(act(p), 'ship.fit', {
        shipId: ship,
        assetId: await moduleId('shield_gen_s_t1'),
        slotId: 'shield1',
      }),
    ).rejects.toMatchObject({
      code: 'bad_fit',
      message: expect.stringContaining('Short 8 power grid'),
    });
    // a stronger reactor is only sold at kuat/nar-shaddaa: put one in directly via the vendor list
    const kuat = await w.newPlayer('Kuat Pilot', 'kuat');
    await grant(kuat.characterId, 20000);
    await buy(kuat, 'reactor_s_t2');
    const ksh = await shipOf(kuat.characterId);
    await buy(kuat, 'shield_gen_s_t1');
    await w.cmd(act(kuat), 'ship.fit', {
      shipId: ksh,
      assetId: await moduleId('reactor_s_t2', kuat.characterId),
      slotId: 'reactor1',
    });
    // the displaced reactor is back in inventory
    expect(
      (
        await w.db.query(
          `SELECT count(*)::int n FROM assets WHERE type_id='reactor_s_t1' AND location_type='inventory'`,
        )
      ).rows[0].n,
    ).toBe(1);
    await w.cmd(act(kuat), 'ship.fit', {
      shipId: ksh,
      assetId: await moduleId('shield_gen_s_t1', kuat.characterId),
      slotId: 'shield1',
    });
    const view = await getCharacterView(w.db, kuat.characterId);
    expect(view!.ship!.fuelCapacity).toBe(150);
    expect((await loadShipFit(w.db, ksh)).result.derived.shieldHp).toBe(40);
    expect(await verifyLedger(w.db)).toMatchObject({ ok: true });
  });

  it('refuses modules in the wrong slot, fitted modules, and unreachable ones', async () => {
    const p = await w.newPlayer();
    await grant(p.characterId, 5000);
    const ship = await shipOf(p.characterId);
    await buy(p, 'armor_plate_s');
    await expect(
      w.cmd(act(p), 'ship.fit', {
        shipId: ship,
        assetId: await moduleId('armor_plate_s'),
        slotId: 'weapon1',
      }),
    ).rejects.toMatchObject({ code: 'bad_fit' });
    await expect(
      w.cmd(act(p), 'ship.fit', {
        shipId: ship,
        assetId: await moduleId('armor_plate_s'),
        slotId: 'nope9',
      }),
    ).rejects.toMatchObject({ code: 'bad_slot' });
    const reactor = Number(
      (await w.db.query(`SELECT id FROM assets WHERE type_id='reactor_s_t1'`)).rows[0].id,
    );
    await expect(
      w.cmd(act(p), 'asset.move', { assetId: reactor, to: { locType: 'inventory' } }),
    ).rejects.toMatchObject({ code: 'unreachable' });
    await expect(
      w.cmd(act(p), 'ship.fit', { shipId: ship, assetId: reactor, slotId: 'reactor1' }),
    ).rejects.toBeTruthy();
  });

  it('refits cargo capacity and refuses to shrink a hold that is in use', async () => {
    const p = await w.newPlayer();
    await grant(p.characterId, 5000);
    const ship = await shipOf(p.characterId);
    await buy(p, 'cargo_expander_s');
    await w.cmd(act(p), 'ship.fit', {
      shipId: ship,
      assetId: await moduleId('cargo_expander_s'),
      slotId: 'internal1',
    });
    expect((await getCharacterView(w.db, p.characterId))!.ship!.cargoMass).toBe(160);
    await w.cmd(act(p), 'vendor.buy', {
      itemId: 'ration_pack',
      quantity: 280,
      to: { locType: 'ship_hold', locId: ship },
    });
    await expect(
      w.cmd(act(p), 'ship.unfit', { shipId: ship, slotId: 'internal1' }),
    ).rejects.toMatchObject({ code: 'hold_full' });
    expect(await verifyLedger(w.db)).toMatchObject({ ok: true });
  });

  it('will not fly without a hyperdrive, and flies again once one is fitted', async () => {
    const p = await w.newPlayer();
    const ship = await shipOf(p.characterId);
    const dest = w.ctx.galaxy.planets.find((x) => x.slug === 'tatooine')!;
    await w.cmd(act(p), 'ship.unfit', { shipId: ship, slotId: 'hyperdrive1' });
    await expect(w.cmd(act(p), 'travel.start', { planetId: dest.id })).rejects.toMatchObject({
      code: 'not_flightworthy',
      message: expect.stringContaining('no hyperdrive fitted'),
    });
    await w.cmd(act(p), 'ship.fit', {
      shipId: ship,
      assetId: await moduleId('hyperdrive_s_c10'),
      slotId: 'hyperdrive1',
    });
    await w.cmd(act(p), 'travel.start', { planetId: dest.id });
  });

  it('destroying a ship destroys its fitted modules and keeps the ledger reconciled', async () => {
    const p = await w.newPlayer();
    const ship = await shipOf(p.characterId);
    await w.db.query('UPDATE characters SET active_ship_id=NULL');
    await withTx(w.db, (tx) => destroyAsset(tx, ship, 1, 'test.destroy'));
    expect(
      (await w.db.query(`SELECT count(*)::int n FROM assets WHERE location_type='ship_slot'`))
        .rows[0].n,
    ).toBe(0);
    expect((await w.db.query('SELECT count(*)::int n FROM ship_fittings')).rows[0].n).toBe(0);
    expect(await verifyLedger(w.db)).toMatchObject({ ok: true });
  });
});
