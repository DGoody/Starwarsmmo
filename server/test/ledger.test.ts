import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createRng } from '@swmmo/shared';
import { withTx } from '../src/db';
import {
  charAccount,
  InsufficientFundsError,
  ledgerBalance,
  postLedger,
  SYS_FEES,
  SYS_MINT,
  verifyLedger,
} from '../src/ledger';
import { makeWorld, type World } from './helpers';

let w: World;
beforeEach(async () => {
  await w?.db.end();
  w = await makeWorld();
});
afterAll(() => w.db.end());

const transfer = (from: string, to: string, amount: number, asset = 'credits') =>
  withTx(w.db, (tx) =>
    postLedger(tx, 'test.transfer', [
      { account: from, asset, delta: -amount },
      { account: to, asset, delta: amount },
    ]),
  );

describe('ledger', () => {
  it('starting credits are minted through the ledger and match the cached balance', async () => {
    const p = await w.newPlayer();
    expect(await ledgerBalance(w.db, charAccount(p.characterId))).toBe(5000);
    expect(await ledgerBalance(w.db, SYS_MINT)).toBe(-5000);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('rejects unbalanced postings in the app layer', async () => {
    const p = await w.newPlayer();
    await expect(
      withTx(w.db, (tx) =>
        postLedger(tx, 'cheat', [
          { account: SYS_MINT, asset: 'credits', delta: -10 },
          { account: charAccount(p.characterId), asset: 'credits', delta: 11 },
        ]),
      ),
    ).rejects.toThrow(/unbalanced/);
  });

  it('rejects unbalanced rows at the database level, even via raw SQL', async () => {
    await expect(
      withTx(w.db, (tx) =>
        tx.query(
          `INSERT INTO ledger (tx_id, account, asset, delta, reason) VALUES (gen_random_uuid(), 'sys:x', 'credits', 5, 'raw')`,
        ),
      ),
    ).rejects.toThrow(/unbalanced/);
  });

  it('is append-only', async () => {
    await w.newPlayer();
    await expect(w.db.query('UPDATE ledger SET delta = 1')).rejects.toThrow(/append-only/);
    await expect(w.db.query('DELETE FROM ledger')).rejects.toThrow(/append-only/);
    await expect(w.db.query('TRUNCATE ledger')).rejects.toThrow(/append-only/);
  });

  it('refuses overdrafts and leaves no trace', async () => {
    const a = await w.newPlayer();
    const b = await w.newPlayer();
    const before = (await w.db.query('SELECT count(*)::int AS n FROM ledger')).rows[0].n;
    await expect(
      transfer(charAccount(a.characterId), charAccount(b.characterId), 5001),
    ).rejects.toBeInstanceOf(InsufficientFundsError);
    expect((await w.db.query('SELECT count(*)::int AS n FROM ledger')).rows[0].n).toBe(before);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('conserves credits across many seeded random transfers (including sinks)', async () => {
    const rng = createRng('ledger-fuzz');
    const players = [
      await w.newPlayer(),
      await w.newPlayer(),
      await w.newPlayer(),
      await w.newPlayer(),
    ];
    const accounts = [...players.map((p) => charAccount(p.characterId)), SYS_FEES];
    for (let i = 0; i < 150; i++) {
      const from = rng.pick(accounts);
      let to = rng.pick(accounts);
      if (to === from) to = SYS_FEES === from ? accounts[0]! : SYS_FEES;
      try {
        await transfer(from, to, rng.int(1, 900));
      } catch (e) {
        if (!(e instanceof InsufficientFundsError)) throw e;
      }
    }
    const total = (
      await w.db.query(`SELECT COALESCE(SUM(delta),0)::int AS s FROM ledger WHERE asset='credits'`)
    ).rows[0].s;
    expect(total).toBe(0);
    expect((await verifyLedger(w.db)).problems).toEqual([]);
    // Money supply (everything outside the mint) equals what was minted.
    const supply =
      (await w.db.query(`SELECT SUM(credits)::int AS s FROM characters`)).rows[0].s +
      (await ledgerBalance(w.db, SYS_FEES));
    expect(supply).toBe(4 * 5000);
  });

  it('cannot be overdrawn by concurrent postings', async () => {
    const a = await w.newPlayer();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => transfer(charAccount(a.characterId), SYS_FEES, 1000)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect((await w.db.query('SELECT credits FROM characters')).rows[0].credits).toBe(0);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });

  it('conserves item assets the same way', async () => {
    const a = await w.newPlayer();
    await withTx(w.db, (tx) =>
      postLedger(tx, 'test.item', [
        { account: 'sys:mint', asset: 'item:scrap', delta: -10 },
        { account: charAccount(a.characterId), asset: 'item:scrap', delta: 10 },
      ]),
    );
    expect(await ledgerBalance(w.db, charAccount(a.characterId), 'item:scrap')).toBe(10);
    expect((await verifyLedger(w.db)).ok).toBe(true);
  });
});
