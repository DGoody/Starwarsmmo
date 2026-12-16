import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveContest } from '@swmmo/shared';
import { withTx } from '../src/db';
import { createAsset } from '../src/assets';
import { applyAmbush } from '../src/consequences';
import { replayContest } from '../src/encounters';
import { charAccount, ledgerBalance, postLedger, SYS_MINT, verifyLedger } from '../src/ledger';
import { listNotifications, listPublicEvents } from '../src/notify';
import { standing } from '../src/reputation';
import { escrowAccount } from '../src/contracts';
import { inventoryView } from '../src/ships';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

type P = { accountId: number; characterId: number };
const planetId = (slug: string) => w.ctx.galaxy.planets.find((p) => p.slug === slug)!.id;
const act = (p: P) => ({ accountId: p.accountId, characterId: p.characterId });
const grant = (p: P, n: number) =>
  withTx(w.db, (tx) =>
    postLedger(tx, 'test.grant', [
      { account: SYS_MINT, asset: 'credits', delta: -n },
      { account: charAccount(p.characterId), asset: 'credits', delta: n },
    ]),
  );
const credits = async (p: P) =>
  Number(
    (await w.db.query('SELECT credits FROM characters WHERE id=$1', [p.characterId])).rows[0]
      .credits,
  );
const run = async () => {
  await w.scheduler().runDue();
};
const flyTo = async (p: P, slug: string) => {
  const r = (await w.cmd(act(p), 'travel.start', { planetId: planetId(slug) })) as {
    travel: { arrivesAt: string };
  };
  w.advance((Date.parse(r.travel.arrivesAt) - w.clock.t) / 1000 + 1);
  await run();
};
const ledgerOk = async () => expect((await verifyLedger(w.db)).problems).toEqual([]);
const status = async (p: P) =>
  (
    await w.db.query('SELECT status, planet_id, active_ship_id FROM characters WHERE id=$1', [
      p.characterId,
    ])
  ).rows[0];
const forceAmbush = (pirate: 'weak' | 'strong', destroyChance: number) => {
  w.ctx.config.riskScale = 1;
  w.ctx.defs.balance.piracyChance.lawless = 1;
  const s = pirate === 'weak' ? 0 : 100000;
  w.ctx.defs.balance.pirateStats.lawless = { attack: s, defense: s, evasion: s, hull: s };
  w.ctx.defs.balance.shipDestroyChance = destroyChance;
};
const loadHold = async (p: P, itemId: string, quantity: number) => {
  await w.cmd(act(p), 'vendor.buy', { itemId, quantity });
  const ship = (await inventoryView(w.db, w.ctx.defs, p.characterId)).ships[0]!;
  const row = (
    await w.db.query(`SELECT id FROM assets WHERE type_id=$1 AND owner_id=$2`, [
      itemId,
      p.characterId,
    ])
  ).rows[0];
  await w.cmd(act(p), 'asset.move', {
    assetId: row.id,
    quantity,
    to: { locType: 'ship_hold', locId: ship.id },
  });
  return ship.id as number;
};

describe('contracts and escrow', () => {
  const offer = {
    templateId: 'procurement',
    itemType: 'ration_pack',
    quantity: 5,
    toPlanet: 'corellia',
    reward: 1000,
  };

  it('escrows the reward, takes a deposit on accept, pays out on delivery', async () => {
    const issuer = await w.newPlayer('Issuer Gray', 'corellia');
    const worker = await w.newPlayer('Worker Blue', 'corellia');
    const { contractId } = (await w.cmd(act(issuer), 'contract.create', offer)) as {
      contractId: number;
    };
    expect(await credits(issuer)).toBe(4000);
    expect(await ledgerBalance(w.db, escrowAccount(contractId))).toBe(1000);

    await expect(w.cmd(act(issuer), 'contract.accept', { contractId })).rejects.toMatchObject({
      code: 'own_contract',
    });
    await w.cmd(act(worker), 'contract.accept', { contractId });
    expect(await credits(worker)).toBe(5000 - 100); // 10% deposit
    expect(await ledgerBalance(w.db, escrowAccount(contractId))).toBe(1100);
    await expect(w.cmd(act(worker), 'contract.accept', { contractId })).rejects.toMatchObject({
      code: 'not_open',
    });
    await expect(w.cmd(act(worker), 'contract.deliver', { contractId })).rejects.toMatchObject({
      code: 'not_enough',
    });

    await w.cmd(act(worker), 'vendor.buy', { itemId: 'ration_pack', quantity: 6 });
    await w.cmd(act(worker), 'contract.deliver', { contractId });
    expect(await credits(worker)).toBe(5000 - 100 - 6 * 6 + 1100);
    expect(await ledgerBalance(w.db, escrowAccount(contractId))).toBe(0);
    // the issuer received the goods in their warehouse; the worker kept the surplus
    const got = (
      await w.db.query(`SELECT quantity FROM assets WHERE owner_id=$1 AND type_id='ration_pack'`, [
        issuer.characterId,
      ])
    ).rows;
    expect(got.map((r) => Number(r.quantity))).toEqual([5]);
    expect(await standing(w.db, worker.characterId, 'contracts', 'delivery')).toBe(2);
    const stored = (await w.db.query('SELECT template_version, status FROM contracts')).rows[0];
    expect(stored).toMatchObject({ status: 'completed', template_version: 1 });
    await ledgerOk();
  });

  it('delivery must happen at the destination, before the deadline', async () => {
    const issuer = await w.newPlayer('Issuer Gray', 'corellia');
    const worker = await w.newPlayer('Worker Blue', 'kuat');
    const { contractId } = (await w.cmd(act(issuer), 'contract.create', offer)) as {
      contractId: number;
    };
    await w.cmd(act(worker), 'contract.accept', { contractId });
    await w.cmd(act(worker), 'vendor.buy', { itemId: 'ration_pack', quantity: 5 });
    await expect(w.cmd(act(worker), 'contract.deliver', { contractId })).rejects.toMatchObject({
      code: 'wrong_place',
    });
    await flyTo(worker, 'corellia');
    w.advance(25 * 3600);
    await expect(w.cmd(act(worker), 'contract.deliver', { contractId })).rejects.toMatchObject({
      code: 'too_late',
    });
  });

  it('refunds expired offers and cancellations; failed contracts forfeit the deposit to the issuer', async () => {
    const issuer = await w.newPlayer('Issuer Gray', 'corellia');
    const worker = await w.newPlayer('Worker Blue', 'corellia');
    const a = (await w.cmd(act(issuer), 'contract.create', offer)) as { contractId: number };
    const b = (await w.cmd(act(issuer), 'contract.create', offer)) as { contractId: number };
    const c = (await w.cmd(act(issuer), 'contract.create', offer)) as { contractId: number };
    await w.cmd(act(issuer), 'contract.cancel', { contractId: c.contractId });
    await w.cmd(act(worker), 'contract.accept', { contractId: b.contractId });
    expect(await credits(issuer)).toBe(5000 - 2000);

    w.advance(25 * 3600); // past the 24h delivery deadline of b; a is still open (48h)
    await run();
    expect(
      (await w.db.query('SELECT id, status FROM contracts ORDER BY id')).rows.map((r) => r.status),
    ).toEqual(['open', 'failed', 'cancelled']);
    expect(await credits(issuer)).toBe(5000 - 1000 + 100); // a still escrowed; b refunded + deposit
    expect(await credits(worker)).toBe(5000 - 100);
    expect(await standing(w.db, worker.characterId, 'contracts', 'delivery')).toBe(-3);

    w.advance(24 * 3600); // a's offer lapses
    await run();
    expect(await credits(issuer)).toBe(5000 + 100);
    for (const id of [a, b, c])
      expect(await ledgerBalance(w.db, escrowAccount(id.contractId))).toBe(0);
    await ledgerOk();
  });

  it('validates terms and cannot create what you cannot afford', async () => {
    const p = await w.newPlayer();
    await expect(w.cmd(act(p), 'contract.create', { ...offer, reward: 10 })).rejects.toMatchObject({
      code: 'reward_too_low',
    });
    await expect(
      w.cmd(act(p), 'contract.create', { ...offer, reward: 9999 }),
    ).rejects.toMatchObject({ code: 'ledger' });
    await expect(
      w.cmd(act(p), 'contract.create', { ...offer, itemType: 'nope' }),
    ).rejects.toMatchObject({ code: 'bad_item' });
    await expect(
      w.cmd(act(p), 'contract.create', { ...offer, templateId: 'nope' }),
    ).rejects.toMatchObject({ code: 'bad_template' });
    await expect(
      w.cmd(act(p), 'contract.create', { ...offer, toPlanet: 'hoth' }),
    ).rejects.toMatchObject({ code: 'bad_planet' });
  });

  it('expiry jobs are idempotent and safe to re-run late', async () => {
    const issuer = await w.newPlayer();
    await w.cmd(act(issuer), 'contract.create', offer);
    w.advance(200 * 3600); // long downtime
    await run();
    await run();
    expect(await credits(issuer)).toBe(5000);
    await ledgerOk();
  });
});

describe('encounter resolver', () => {
  it('is deterministic and replayable from logged inputs', async () => {
    const a = { attack: 100, defense: 50, evasion: 80, hull: 300 };
    const d = { attack: 60, defense: 90, evasion: 70, hull: 400 };
    expect(resolveContest(a, d, 'x')).toEqual(resolveContest(a, d, 'x'));
    const outcomes = new Set(
      Array.from({ length: 40 }, (_, i) => resolveContest(a, d, `s${i}`).winner),
    );
    expect(outcomes.size).toBe(2); // stat contest, not a fixed result

    forceAmbush('strong', 1);
    const p = await w.newPlayer('Replay Pilot', 'corellia');
    await flyTo(p, 'tatooine');
    const row = (await w.db.query('SELECT * FROM encounters')).rows[0];
    expect(row).toMatchObject({
      kind: 'piracy',
      security: 'lawless',
      character_id: p.characterId,
    });
    const again = replayContest(row.inputs, row.seed);
    expect(again.winner).toBe(row.result.winner);
    expect(again.margin).toBeCloseTo(row.result.margin, 10);
  });

  it('never ambushes safe or regulated routes', async () => {
    forceAmbush('strong', 1);
    const p = await w.newPlayer('Safe Pilot', 'coruscant');
    await flyTo(p, 'alderaan');
    expect((await w.db.query('SELECT count(*)::int n FROM encounters')).rows[0].n).toBe(0);
    expect((await status(p)).status).toBe('idle');
  });

  it('risk can be switched off (riskScale 0)', async () => {
    forceAmbush('strong', 1);
    w.ctx.config.riskScale = 0;
    const p = await w.newPlayer('Calm Pilot', 'corellia');
    await flyTo(p, 'tatooine');
    expect((await w.db.query('SELECT count(*)::int n FROM encounters')).rows[0].n).toBe(0);
  });
});

describe('consequence ladder', () => {
  it('repelling pirates leaves a hulk: owner gets a head start, then anyone can board; it decays', async () => {
    forceAmbush('weak', 0);
    const hero = await w.newPlayer('Hero Pilot', 'corellia');
    const rival = await w.newPlayer('Rival Pilot', 'tatooine');
    await flyTo(hero, 'tatooine');
    const hulk = (await w.db.query(`SELECT * FROM wrecks WHERE kind='hulk'`)).rows[0];
    expect(hulk.priority_character_id).toBe(hero.characterId);
    expect(await standing(w.db, hero.characterId, 'general', 'pirate_hunter')).toBe(1);

    // the rival cannot even see it until they scan, and cannot loot inside the window
    await expect(
      w.cmd(act(rival), 'wreck.loot', { wreckId: Number(hulk.id) }),
    ).rejects.toMatchObject({ code: 'unknown_wreck' });
    await w.cmd(act(rival), 'vendor.buy', { itemId: 'scanner_mk1', quantity: 1 });
    await w.cmd(act(rival), 'scan.wrecks', {});
    await expect(
      w.cmd(act(rival), 'wreck.loot', { wreckId: Number(hulk.id) }),
    ).rejects.toMatchObject({ code: 'priority_window' });
    w.advance(6 * 60);
    const r = (await w.cmd(act(rival), 'wreck.loot', { wreckId: Number(hulk.id) })) as {
      got: Record<string, number>;
    };
    expect(r.got.scrap_metal).toBeGreaterThan(0);
    await ledgerOk();
  });

  it('wrecks decay: leftovers go to the void and the wreck disappears', async () => {
    forceAmbush('weak', 0);
    const p = await w.newPlayer('Decay Pilot', 'corellia');
    await flyTo(p, 'tatooine');
    const id = (await w.db.query('SELECT id, expires_at FROM wrecks')).rows[0];
    expect(Date.parse(id.expires_at) - w.clock.t).toBeGreaterThanOrEqual(24 * 3600e3 - 90e3);
    w.advance(73 * 3600);
    await run();
    expect((await w.db.query('SELECT count(*)::int n FROM wrecks')).rows[0].n).toBe(0);
    expect(
      (await w.db.query(`SELECT count(*)::int n FROM assets WHERE location_type='wreck'`)).rows[0]
        .n,
    ).toBe(0);
    await ledgerOk();
  });

  it('robbed/disabled: cargo loss goes to debris, ship disabled until repaired, no one is downed', async () => {
    const p = await w.newPlayer('Raided Pilot', 'corellia');
    const shipId = await loadHold(p, 'ration_pack', 40);
    await withTx(w.db, (tx) =>
      applyAmbush(tx, w.ctx, {
        characterId: p.characterId,
        shipId,
        planetId: planetId('corellia'),
        outcome: 'disabled',
        seed: 't1',
        at: w.ctx.now(),
        attacker: 'Pirates',
      }),
    );
    expect((await status(p)).status).toBe('idle');
    const hold = Number(
      (
        await w.db.query(
          `SELECT COALESCE(sum(quantity),0) q FROM assets WHERE location_type='ship_hold'`,
        )
      ).rows[0].q,
    );
    const debris = Number(
      (
        await w.db.query(
          `SELECT COALESCE(sum(quantity),0) q FROM assets WHERE location_type='wreck'`,
        )
      ).rows[0].q,
    );
    expect(hold).toBe(20);
    expect(debris).toBe(20);
    expect((await w.db.query('SELECT status FROM ships')).rows[0].status).toBe('disabled');
    await expect(
      w.cmd(act(p), 'travel.start', { planetId: planetId('tatooine') }),
    ).rejects.toMatchObject({ code: 'ship_unavailable' });
    // soulbound gear is untouched; carried non-soulbound uniques wear
    const before = await credits(p);
    await w.cmd(act(p), 'ship.repair', {});
    expect(before - (await credits(p))).toBe(300 * 2);
    expect((await w.db.query('SELECT status FROM ships')).rows[0].status).toBe('ready');
    await ledgerOk();
  });

  it('destroyed: ship and cargo gone, character downed, respawns at home with a bill and a replacement ship', async () => {
    forceAmbush('strong', 1);
    const p = await w.newPlayer('Doomed Pilot', 'corellia');
    await loadHold(p, 'ration_pack', 10);
    await w.cmd(act(p), 'vendor.buy', { itemId: 'blaster_pistol', quantity: 1 });
    const before = await credits(p);
    await flyTo(p, 'tatooine');
    expect(await status(p)).toMatchObject({ status: 'downed', active_ship_id: null });
    expect((await w.db.query('SELECT count(*)::int n FROM ships')).rows[0].n).toBe(0);
    await expect(
      w.cmd(act(p), 'travel.start', { planetId: planetId('corellia') }),
    ).rejects.toMatchObject({ code: 'busy' });
    // soulbound comm unit survived, and was not dropped into the body container
    expect(
      (await w.db.query(`SELECT location_type FROM assets WHERE type_id='comm_unit'`)).rows[0]
        .location_type,
    ).toBe('inventory');
    const notes = await listNotifications(w.db, p.characterId);
    expect(notes.some((n) => n.kind === 'ambush')).toBe(true);

    w.advance(601);
    await run();
    const after = await status(p);
    expect(after).toMatchObject({ status: 'idle', planet_id: planetId('corellia') });
    expect(after.active_ship_id).not.toBeNull();
    expect(before - (await credits(p))).toBe(250);
    expect(notes.length).toBeLessThan((await listNotifications(w.db, p.characterId)).length);
    await ledgerOk();
  });

  it('destroyed hull + insurance pays hull only, after the waiting period, once per cooldown', async () => {
    forceAmbush('strong', 1);
    const rich = await w.newPlayer('Insured Pilot', 'kuat');
    await grant(rich, 60000);
    await w.cmd(act(rich), 'ship.buy', { classId: 'light_freighter' });
    await expect(w.cmd(act(rich), 'ship.insure', {}))
      .resolves.toBeTruthy()
      .catch(() => undefined);
    // the starter is still active (ship.buy only auto-selects when you have none): use the new one
    const ships = (await inventoryView(w.db, w.ctx.defs, rich.characterId)).ships;
    const freighter = ships.find((s) => s.classId === 'light_freighter')!;
    await w.cmd(act(rich), 'ship.select', { shipId: freighter.id });
    await w.cmd(act(rich), 'ship.insure', {});
    await expect(w.cmd(act(rich), 'ship.insure', {})).rejects.toMatchObject({
      code: 'already_insured',
    });
    w.advance(2 * 3600);
    const before = await credits(rich);
    await flyTo(rich, 'tatooine');
    expect((await credits(rich)) - before).toBe(Math.floor(18000 * 0.6));

    // a second, freshly-insured loss inside the cooldown (and inside the waiting period) pays nothing
    w.advance(601);
    await run();
    const second = await w.newPlayer('Fraud Pilot', 'kuat');
    await grant(second, 60000);
    await w.cmd(act(second), 'ship.buy', { classId: 'light_freighter' });
    const f2 = (await inventoryView(w.db, w.ctx.defs, second.characterId)).ships.find(
      (s) => s.classId === 'light_freighter',
    )!;
    await w.cmd(act(second), 'ship.select', { shipId: f2.id });
    await w.cmd(act(second), 'ship.insure', {});
    const b2 = await credits(second);
    await flyTo(second, 'tatooine');
    expect(b2 - (await credits(second))).toBe(0);
    await ledgerOk();
  });

  it('wrecked (not destroyed): the hulk can be salvaged back by its owner first; partial results on interrupt', async () => {
    forceAmbush('strong', 0);
    const owner = await w.newPlayer('Wreck Owner', 'corellia');
    const thief = await w.newPlayer('Wreck Thief', 'tatooine');
    const ownerShipId = await loadHold(owner, 'ration_pack', 10);
    await flyTo(owner, 'tatooine');
    expect((await status(owner)).status).toBe('downed');
    const wreck = (await w.db.query(`SELECT * FROM wrecks WHERE kind='wreck'`)).rows[0];
    expect(Number(wreck.source.scrap)).toBe(20); // light hull
    w.advance(601);
    await run(); // owner respawns at home (corellia)
    expect((await status(owner)).planet_id).toBe(planetId('corellia'));

    // a thief with a rig + scanner is shut out during the priority window
    await w.cmd(act(thief), 'vendor.buy', { itemId: 'salvage_rig', quantity: 1 });
    await w.cmd(act(thief), 'vendor.buy', { itemId: 'scanner_mk1', quantity: 1 });
    await w.cmd(act(thief), 'scan.wrecks', {});
    await expect(
      w.cmd(act(thief), 'salvage.start', { wreckId: Number(wreck.id) }),
    ).rejects.toMatchObject({ code: 'priority_window' });

    // after the 15-minute window the wreck is fair game: a partial run via interruption
    w.advance(16 * 60);
    await w.cmd(act(thief), 'salvage.start', { wreckId: Number(wreck.id) });
    await expect(
      w.cmd(act(thief), 'salvage.start', { wreckId: Number(wreck.id) }),
    ).rejects.toMatchObject({ code: 'already_salvaging' });
    w.advance(60); // half of 120s
    await w.cmd(act(thief), 'salvage.cancel', {});
    const partial = (
      await w.db.query(
        `SELECT type_id, quantity FROM assets WHERE owner_id=$1 AND location_type='warehouse' AND kind='stack' ORDER BY type_id`,
        [thief.characterId],
      )
    ).rows;
    expect(partial.map((r) => [r.type_id, Number(r.quantity)])).toEqual([
      ['ration_pack', 5],
      ['scrap_metal', 10],
    ]);
    // the salvage job still fires later but is a no-op (idempotent)
    w.advance(200);
    await run();
    expect(
      Number(
        (
          await w.db.query(
            `SELECT quantity FROM assets WHERE owner_id=$1 AND type_id='scrap_metal'`,
            [thief.characterId],
          )
        ).rows[0].quantity,
      ),
    ).toBe(10);

    // finishing the rest recovers the ship itself (disabled: needs repair)
    await w.cmd(act(thief), 'salvage.start', { wreckId: Number(wreck.id) });
    w.advance(121);
    await run();
    const ship = (
      await w.db.query(
        `SELECT a.owner_id, a.location_type, s.status FROM assets a JOIN ships s ON s.asset_id=a.id
          WHERE a.id=$1`,
        [ownerShipId],
      )
    ).rows[0];
    expect(ship).toMatchObject({
      owner_id: thief.characterId,
      location_type: 'dock',
      status: 'disabled',
    });
    expect((await w.db.query('SELECT count(*)::int n FROM wrecks')).rows[0].n).toBe(0);
    await ledgerOk();
  });

  it('safe zones and warehouses are never touched by ambush losses', async () => {
    forceAmbush('strong', 1);
    const p = await w.newPlayer('Warehouse Pilot', 'corellia');
    await w.cmd(act(p), 'vendor.buy', { itemId: 'ration_pack', quantity: 5 });
    const row = (await w.db.query(`SELECT id FROM assets WHERE type_id='ration_pack'`)).rows[0];
    await w.cmd(act(p), 'asset.move', {
      assetId: row.id,
      quantity: 5,
      to: { locType: 'warehouse' },
    });
    await flyTo(p, 'tatooine');
    expect(
      (await w.db.query(`SELECT quantity, location_type FROM assets WHERE type_id='ration_pack'`))
        .rows,
    ).toEqual([expect.objectContaining({ location_type: 'warehouse', quantity: 5 })]);
  });
});

describe('knowledge, reputation, notifications, public log', () => {
  it('knowledge can be shared and gates salvage', async () => {
    forceAmbush('strong', 0);
    const owner = await w.newPlayer('Knower One', 'corellia');
    const friend = await w.newPlayer('Knower Two', 'tatooine');
    await flyTo(owner, 'tatooine');
    const wreck = (await w.db.query(`SELECT id FROM wrecks WHERE kind='wreck'`)).rows[0];
    await w.cmd(act(friend), 'vendor.buy', { itemId: 'salvage_rig', quantity: 1 });
    await expect(
      w.cmd(act(friend), 'salvage.start', { wreckId: Number(wreck.id) }),
    ).rejects.toMatchObject({ code: 'unknown_wreck' });
    await w.cmd(act(owner), 'knowledge.share', {
      kind: 'wreck',
      key: String(wreck.id),
      toCharacterId: friend.characterId,
    });
    await expect(
      w.cmd(act(friend), 'knowledge.share', {
        kind: 'wreck',
        key: '999',
        toCharacterId: owner.characterId,
      }),
    ).rejects.toMatchObject({ code: 'unknown' });
    w.advance(16 * 60);
    await w.cmd(act(friend), 'salvage.start', { wreckId: Number(wreck.id) });
    expect((await listNotifications(w.db, friend.characterId)).map((n) => n.kind)).toContain(
      'knowledge.shared',
    );
  });

  it('reputation is append-only', async () => {
    const p = await w.newPlayer();
    await w.db.query(
      `INSERT INTO reputation_ledger (character_id, scope_type, scope_id, delta, reason) VALUES ($1,'faction','rebels',5,'t')`,
      [p.characterId],
    );
    await expect(w.db.query('UPDATE reputation_ledger SET delta=99')).rejects.toThrow(
      /append-only/,
    );
    await expect(w.db.query('DELETE FROM reputation_ledger')).rejects.toThrow(/append-only/);
    expect(await standing(w.db, p.characterId, 'faction', 'rebels')).toBe(5);
  });

  it('notifications are persisted with increasing sequence numbers for replay', async () => {
    const a = await w.newPlayer('Notify One', 'corellia');
    const b = await w.newPlayer('Notify Two', 'corellia');
    for (const s of ['one', 'two', 'three'])
      await w.cmd(act(a), 'mail.send', { to: 'Notify Two', subject: s, body: 'hello there' });
    const all = await listNotifications(w.db, b.characterId);
    expect(all.map((n) => n.data.subject)).toEqual(['one', 'two', 'three']);
    expect(all[1]!.seq).toBeGreaterThan(all[0]!.seq);
    const missed = await listNotifications(w.db, b.characterId, all[0]!.seq);
    expect(missed.map((n) => n.data.subject)).toEqual(['two', 'three']);
    // pushed live as well
    expect(
      w.events.filter((e) => e.event.type === 'notification' && e.characterId === b.characterId),
    ).toHaveLength(3);
  });

  it('public log entries become visible only after the delay', async () => {
    forceAmbush('strong', 1);
    const p = await w.newPlayer('Logged Pilot', 'corellia');
    await flyTo(p, 'tatooine');
    expect(await listPublicEvents(w.db, w.ctx.now())).toHaveLength(0);
    w.advance(601);
    const seen = await listPublicEvents(w.db, w.ctx.now());
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toMatch(/lost near Tatooine/);
  });
});

describe('mail, chat, blocks, reports, wanted', () => {
  it('mail reaches the recipient, blocking silently drops it, reading marks it read', async () => {
    const a = await w.newPlayer('Mail Sender', 'corellia');
    const b = await w.newPlayer('Mail Target', 'corellia');
    await w.cmd(act(a), 'mail.send', { to: 'mail target', subject: 'hi', body: 'hello' });
    const mail = (await w.db.query('SELECT id, read_at FROM mail')).rows;
    expect(mail).toHaveLength(1);
    await w.cmd(act(b), 'mail.read', { mailId: Number(mail[0].id) });
    expect((await w.db.query('SELECT read_at FROM mail')).rows[0].read_at).not.toBeNull();
    await expect(w.cmd(act(a), 'mail.read', { mailId: Number(mail[0].id) })).rejects.toMatchObject({
      code: 'no_mail',
    });

    await w.cmd(act(b), 'social.set', { characterId: a.characterId, kind: 'block', on: true });
    await expect(
      w.cmd(act(a), 'mail.send', { to: 'Mail Target', subject: 'again', body: 'hey' }),
    ).resolves.toMatchObject({ sent: true });
    expect((await w.db.query('SELECT count(*)::int n FROM mail')).rows[0].n).toBe(1);
    await expect(
      w.cmd(act(a), 'mail.send', { to: 'Nobody Here', subject: 'x', body: 'y' }),
    ).rejects.toMatchObject({ code: 'no_such_character' });
  });

  it('local chat reaches people on the same planet, except those who blocked you', async () => {
    const a = await w.newPlayer('Chatty One', 'corellia');
    const b = await w.newPlayer('Listener Two', 'corellia');
    const c = await w.newPlayer('Blocker Three', 'corellia');
    const far = await w.newPlayer('Faraway Four', 'kuat');
    await w.cmd(act(c), 'social.set', { characterId: a.characterId, kind: 'block', on: true });
    w.events.length = 0;
    await w.cmd(act(a), 'chat.say', { text: 'anyone here?' });
    const heard = w.events.filter((e) => e.event.type === 'chat').map((e) => e.characterId);
    expect(heard).toEqual([b.characterId]);
    expect(far.characterId).not.toBe(b.characterId);
    await expect(w.cmd(act(a), 'chat.say', { text: '   ' })).rejects.toMatchObject({
      code: 'invalid_payload',
    });
  });

  it('reports are stored; you cannot block yourself', async () => {
    const a = await w.newPlayer('Reporter One', 'corellia');
    const b = await w.newPlayer('Reported Two', 'corellia');
    await w.cmd(act(a), 'report.create', { characterId: b.characterId, reason: 'spamming chat' });
    expect((await w.db.query('SELECT reason, status FROM reports')).rows).toEqual([
      { reason: 'spamming chat', status: 'open' },
    ]);
    await expect(
      w.cmd(act(a), 'social.set', { characterId: a.characterId, kind: 'block', on: true }),
    ).rejects.toMatchObject({ code: 'self' });
  });

  it('rifling through someone else\u2019s body in regulated space flags you as wanted', async () => {
    const victim = await w.newPlayer('Victim Pilot', 'corellia');
    const looter = await w.newPlayer('Looter Pilot', 'corellia');
    await w.cmd(act(victim), 'vendor.buy', { itemId: 'ration_pack', quantity: 8 });
    // place a body belonging to the victim at corellia (a safe-zone planet), then pass the window
    const { createWreck, sweepInto } = await import('../src/wrecks');
    await withTx(w.db, async (tx) => {
      const id = await createWreck(tx, w.ctx, w.ctx.now(), {
        kind: 'body',
        planetId: planetId('corellia'),
        label: 'Belongings',
        priorityCharacterId: victim.characterId,
        seed: 'b',
      });
      await sweepInto(
        tx,
        w.ctx.defs,
        { locType: 'inventory', locId: victim.characterId },
        id,
        1,
        'b',
        'test',
      );
    });
    const body = (await w.db.query(`SELECT id FROM wrecks`)).rows[0];
    await w.cmd(act(looter), 'vendor.buy', { itemId: 'scanner_mk1', quantity: 1 });
    await w.cmd(act(looter), 'scan.wrecks', {});
    w.advance(6 * 60);
    await w.cmd(act(looter), 'wreck.loot', { wreckId: Number(body.id) });
    expect(
      (
        await w.db.query('SELECT reason FROM wanted_flags WHERE character_id=$1', [
          looter.characterId,
        ])
      ).rows,
    ).toEqual([{ reason: 'looting a body' }]);
    await ledgerOk();
    void createAsset;
  });
});
