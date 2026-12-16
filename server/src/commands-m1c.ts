import type { CommandRegistry, GameContext } from './pipeline';
import { CommandError } from './pipeline';
import type { Tx } from './db';
import type { GameEvent } from './events';
import type { JobHandler } from './jobs';
import { done, lockCharacter, lockIdle, lockShip } from './cmdutil';
import { charAccount, postLedger, SYS_FEES } from './ledger';
import { getCharacterView } from './characters';
import { notify } from './notify';
import { learn, knows } from './knowledge';
import { respawn } from './consequences';
import {
  acceptContract,
  cancelContract,
  createContract,
  deliverContract,
  expireContract,
} from './contracts';
import {
  decayWreck,
  finishSalvage,
  interruptSalvage,
  lootWreck,
  scanWrecks,
  startSalvage,
} from './wrecks';

type M1cCommands = Pick<
  CommandRegistry,
  | 'ship.repair'
  | 'ship.insure'
  | 'contract.create'
  | 'contract.accept'
  | 'contract.deliver'
  | 'contract.cancel'
  | 'scan.wrecks'
  | 'salvage.start'
  | 'salvage.cancel'
  | 'wreck.loot'
  | 'knowledge.share'
  | 'mail.send'
  | 'mail.read'
  | 'chat.say'
  | 'social.set'
  | 'report.create'
>;

const withEvents = <T extends { events: GameEvent[] }>(out: T, extra: GameEvent[]): T => ({
  ...out,
  events: [...out.events, ...extra],
});

async function nameToId(tx: Tx, name: string): Promise<number> {
  const r = await tx.query<{ id: number }>(
    'SELECT id FROM characters WHERE lower(name)=lower($1)',
    [name],
  );
  if (!r.rows[0]) throw new CommandError('no_such_character', 'no one by that name', 404);
  return Number(r.rows[0].id);
}

async function blocks(tx: Tx, blockerId: number, otherId: number): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM social WHERE character_id=$1 AND other_id=$2 AND kind='block'`,
    [blockerId, otherId],
  );
  return (r.rowCount ?? 0) > 0;
}

async function characterExists(tx: Tx, id: number) {
  const r = await tx.query('SELECT 1 FROM characters WHERE id=$1', [id]);
  if (!r.rowCount) throw new CommandError('no_such_character', 'no such character', 404);
}

export const m1cCommands: M1cCommands = {
  async 'ship.repair'(tx, _input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    if (c.active_ship_id === null) throw new CommandError('no_ship', 'you have no ship', 409);
    const ship = await lockShip(tx, c.active_ship_id);
    if (ship.location_type !== 'dock' || Number(ship.location_id) !== c.planet_id)
      throw new CommandError('ship_elsewhere', 'your ship is not here', 409);
    const cond = (
      await tx.query<{ condition: number }>('SELECT condition FROM assets WHERE id=$1', [ship.id])
    ).rows[0]!.condition;
    if (cond >= 1000 && ship.status === 'ready')
      throw new CommandError('no_damage', 'nothing needs fixing', 409);
    const cost = (1000 - cond) * ctx.defs.balance.repairPricePerPoint;
    if (cost > 0)
      await postLedger(tx, 'ship.repair', [
        { account: charAccount(actor.characterId!), asset: 'credits', delta: -cost },
        { account: SYS_FEES, asset: 'credits', delta: cost },
      ]);
    await tx.query('UPDATE assets SET condition=1000 WHERE id=$1', [ship.id]);
    await tx.query(`UPDATE ships SET status='ready' WHERE asset_id=$1`, [ship.id]);
    return done(tx, actor, { cost });
  },

  async 'ship.insure'(tx, _input, actor, ctx) {
    const c = await lockIdle(tx, actor);
    if (c.active_ship_id === null) throw new CommandError('no_ship', 'you have no ship', 409);
    const ship = await lockShip(tx, c.active_ship_id);
    const cls = ctx.defs.ships.get(
      (await tx.query<{ type_id: string }>('SELECT type_id FROM assets WHERE id=$1', [ship.id]))
        .rows[0]!.type_id,
    )!;
    if (cls.price <= 0)
      throw new CommandError('uninsurable', 'no insurer will cover a hull this basic', 409);
    if (ship.insured)
      throw new CommandError('already_insured', 'this ship is already insured', 409);
    const premium = Math.ceil(cls.price * ctx.defs.balance.insurancePremiumRatio);
    await postLedger(tx, 'ship.insure', [
      { account: charAccount(actor.characterId!), asset: 'credits', delta: -premium },
      { account: SYS_FEES, asset: 'credits', delta: premium },
    ]);
    await tx.query('UPDATE ships SET insured=true, insured_at=$2 WHERE asset_id=$1', [
      ship.id,
      ctx.now(),
    ]);
    return done(tx, actor, { premium });
  },

  async 'contract.create'(tx, input, actor, ctx) {
    await lockCharacter(tx, actor);
    const r = await createContract(tx, ctx, actor.characterId!, input, ctx.now());
    return withEvents(await done(tx, actor, { contractId: r.contractId }), r.events);
  },
  async 'contract.accept'(tx, input, actor, ctx) {
    await lockCharacter(tx, actor);
    const ev = await acceptContract(tx, ctx, actor.characterId!, input.contractId, ctx.now());
    return withEvents(await done(tx, actor, {}), ev);
  },
  async 'contract.deliver'(tx, input, actor, ctx) {
    await lockIdle(tx, actor);
    const ev = await deliverContract(tx, ctx, actor.characterId!, input.contractId, ctx.now());
    return withEvents(await done(tx, actor, {}), ev);
  },
  async 'contract.cancel'(tx, input, actor, ctx) {
    await lockCharacter(tx, actor);
    const ev = await cancelContract(tx, actor.characterId!, input.contractId, ctx.now());
    return withEvents(await done(tx, actor, {}), ev);
  },

  async 'scan.wrecks'(tx, _input, actor, ctx) {
    await lockIdle(tx, actor);
    return done(tx, actor, await scanWrecks(tx, ctx, actor.characterId!, ctx.now()));
  },
  async 'salvage.start'(tx, input, actor, ctx) {
    await lockIdle(tx, actor);
    return done(
      tx,
      actor,
      await startSalvage(tx, ctx, actor.characterId!, input.wreckId, ctx.now()),
    );
  },
  async 'salvage.cancel'(tx, _input, actor, ctx) {
    await lockCharacter(tx, actor);
    const ev = await interruptSalvage(tx, ctx, actor.characterId!, ctx.now());
    return withEvents(await done(tx, actor, { interrupted: ev.length > 0 }), ev);
  },
  async 'wreck.loot'(tx, input, actor, ctx) {
    await lockIdle(tx, actor);
    return done(tx, actor, {
      got: await lootWreck(tx, ctx, actor.characterId!, input.wreckId, ctx.now()),
    });
  },

  async 'knowledge.share'(tx, input, actor, ctx) {
    await lockCharacter(tx, actor);
    await characterExists(tx, input.toCharacterId);
    if (input.toCharacterId === actor.characterId)
      throw new CommandError('self', 'you already know it', 409);
    const at = ctx.now();
    const have = await tx.query<{ data: Record<string, unknown>; expires_at: Date | null }>(
      'SELECT data, expires_at FROM knowledge WHERE character_id=$1 AND kind=$2 AND key=$3',
      [actor.characterId, input.kind, input.key],
    );
    if (!have.rows[0] || !(await knows(tx, actor.characterId!, input.kind, input.key, at)))
      throw new CommandError('unknown', 'you do not know that', 409);
    const events: GameEvent[] = [];
    if (!(await blocks(tx, input.toCharacterId, actor.characterId!))) {
      const fresh = await learn(
        tx,
        input.toCharacterId,
        input.kind,
        input.key,
        have.rows[0].data,
        'shared',
        at,
        have.rows[0].expires_at,
      );
      if (fresh)
        events.push(
          await notify(tx, input.toCharacterId, 'knowledge.shared', {
            kind: input.kind,
            key: input.key,
            from: actor.characterId,
            text: 'Someone shared what they know with you.',
          }),
        );
    }
    return withEvents(await done(tx, actor, {}), events);
  },

  async 'mail.send'(tx, input, actor) {
    await lockCharacter(tx, actor);
    const to = await nameToId(tx, input.to);
    if (to === actor.characterId) throw new CommandError('self', 'write to someone else', 409);
    const events: GameEvent[] = [];
    // A blocked sender is told it went through, so blocking never leaks.
    if (!(await blocks(tx, to, actor.characterId!))) {
      const m = await tx.query<{ id: number }>(
        'INSERT INTO mail (from_character_id, to_character_id, subject, body) VALUES ($1,$2,$3,$4) RETURNING id',
        [actor.characterId, to, input.subject, input.body],
      );
      const from = (await getCharacterView(tx, actor.characterId!))!.name;
      events.push(
        await notify(tx, to, 'mail', {
          mailId: Number(m.rows[0]!.id),
          from,
          subject: input.subject,
          text: `Mail from ${from}: ${input.subject}`,
        }),
      );
    }
    return withEvents({ result: { sent: true }, events: [] as GameEvent[] }, events);
  },
  async 'mail.read'(tx, input, actor) {
    const r = await tx.query(
      'UPDATE mail SET read_at = COALESCE(read_at, now()) WHERE id=$1 AND to_character_id=$2',
      [input.mailId, actor.characterId],
    );
    if (!r.rowCount) throw new CommandError('no_mail', 'no such message', 404);
    return { result: { ok: true }, events: [] as GameEvent[] };
  },

  async 'chat.say'(tx, input, actor) {
    const c = await lockIdle(tx, actor);
    const me = (await getCharacterView(tx, actor.characterId!))!;
    await tx.query('INSERT INTO chat_messages (planet_id, character_id, text) VALUES ($1,$2,$3)', [
      c.planet_id,
      actor.characterId,
      input.text,
    ]);
    const listeners = await tx.query<{ id: number }>(
      `SELECT c.id FROM characters c WHERE c.planet_id=$1 AND c.status='idle' AND c.id <> $2
          AND NOT EXISTS (SELECT 1 FROM social s WHERE s.character_id=c.id AND s.other_id=$2 AND s.kind='block')`,
      [c.planet_id, actor.characterId],
    );
    const events: GameEvent[] = listeners.rows.map((l) => ({
      characterId: Number(l.id),
      event: { type: 'chat' as const, planetId: c.planet_id!, from: me.name, text: input.text },
    }));
    return { result: { ok: true }, events };
  },

  async 'social.set'(tx, input, actor) {
    await lockCharacter(tx, actor);
    if (input.characterId === actor.characterId)
      throw new CommandError('self', 'not yourself', 409);
    await characterExists(tx, input.characterId);
    if (input.on)
      await tx.query(
        'INSERT INTO social (character_id, other_id, kind) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [actor.characterId, input.characterId, input.kind],
      );
    else
      await tx.query('DELETE FROM social WHERE character_id=$1 AND other_id=$2 AND kind=$3', [
        actor.characterId,
        input.characterId,
        input.kind,
      ]);
    return { result: { ok: true }, events: [] as GameEvent[] };
  },

  async 'report.create'(tx, input, actor) {
    await lockCharacter(tx, actor);
    await characterExists(tx, input.characterId);
    await tx.query('INSERT INTO reports (reporter_id, target_id, reason) VALUES ($1,$2,$3)', [
      actor.characterId,
      input.characterId,
      input.reason,
    ]);
    return { result: { ok: true }, events: [] as GameEvent[] };
  },
};

export const m1cJobHandlers: Record<string, JobHandler<GameContext>> = {
  async 'contract.expire'(tx, job) {
    return expireContract(tx, Number(job.payload.contractId), job.run_at);
  },
  async 'wreck.decay'(tx, job) {
    await decayWreck(tx, Number(job.payload.wreckId), job.run_at);
    return [];
  },
  async 'salvage.finish'(tx, job, ctx) {
    return finishSalvage(tx, ctx, Number(job.payload.opId), 1, job.run_at);
  },
  async 'character.respawn'(tx, job, ctx) {
    return respawn(tx, ctx, job.id, Number(job.payload.characterId), job.run_at);
  },
};
