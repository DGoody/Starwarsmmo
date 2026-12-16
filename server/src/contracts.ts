import type { Tx } from './db';
import type { GameEvent } from './events';
import { enqueueJob } from './jobs';
import { charAccount, postLedger } from './ledger';
import { moveAsset, type AssetRow, type Where } from './assets';
import { notify } from './notify';
import { CommandError, type GameContext } from './pipeline';
import { addReputation } from './reputation';

/**
 * Contracts + escrow (2A.3). Templates are data (content/contracts.json, versioned); a contract
 * stores the version it was created under. Credits are escrowed in the ledger account
 * `escrow:contract:<id>`, so a stuck or expired contract can always be settled from the books.
 * Template kinds today: `deliver_item` (procurement: bring N of an item to the issuer at a planet).
 */
export const escrowAccount = (id: number) => `escrow:contract:${id}`;
const H = 3600_000;

interface ContractRow {
  id: number;
  template_id: string;
  template_version: number;
  issuer_id: number;
  assignee_id: number | null;
  status: string;
  terms: { itemType: string; quantity: number; toPlanet: string };
  reward: number;
  deposit: number;
  expires_at: Date;
  deadline_at: Date | null;
}

async function load(tx: Tx, id: number): Promise<ContractRow> {
  const r = await tx.query<ContractRow>('SELECT * FROM contracts WHERE id=$1 FOR UPDATE', [id]);
  if (!r.rows[0]) throw new CommandError('no_contract', 'no such contract', 404);
  const c = r.rows[0];
  return {
    ...c,
    id: Number(c.id),
    issuer_id: Number(c.issuer_id),
    reward: Number(c.reward),
    deposit: Number(c.deposit),
  };
}

export async function createContract(
  tx: Tx,
  ctx: GameContext,
  issuerId: number,
  input: {
    templateId: string;
    itemType: string;
    quantity: number;
    toPlanet: string;
    reward: number;
  },
  at: Date,
): Promise<{ contractId: number; events: GameEvent[] }> {
  const t = ctx.defs.contracts.get(input.templateId);
  if (!t) throw new CommandError('bad_template', 'unknown contract type');
  if (!ctx.defs.items.has(input.itemType)) throw new CommandError('bad_item', 'unknown item type');
  const planet = ctx.galaxy.planets.find((p) => p.slug === input.toPlanet);
  if (!planet?.playable) throw new CommandError('bad_planet', 'unknown delivery planet');
  if (input.reward < t.minReward)
    throw new CommandError('reward_too_low', `the minimum reward is ${t.minReward}`);
  const deposit = Math.floor(input.reward * t.depositRatio);
  const expires = new Date(at.getTime() + t.offerHours * H);
  const r = await tx.query<{ id: number }>(
    `INSERT INTO contracts (template_id, template_version, issuer_id, terms, reward, deposit, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      t.id,
      t.version,
      issuerId,
      JSON.stringify({
        itemType: input.itemType,
        quantity: input.quantity,
        toPlanet: input.toPlanet,
      }),
      input.reward,
      deposit,
      expires,
      at,
    ],
  );
  const id = Number(r.rows[0]!.id);
  await postLedger(
    tx,
    'contract.escrow_reward',
    [
      { account: charAccount(issuerId), asset: 'credits', delta: -input.reward },
      { account: escrowAccount(id), asset: 'credits', delta: input.reward },
    ],
    { contractId: id },
  );
  await enqueueJob(tx, 'contract.expire', { contractId: id }, expires, {
    uniqueKey: `contract.expire:${id}:offer`,
  });
  return { contractId: id, events: [] };
}

export async function acceptContract(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  contractId: number,
  at: Date,
): Promise<GameEvent[]> {
  const c = await load(tx, contractId);
  if (c.status !== 'open' || c.expires_at <= at)
    throw new CommandError('not_open', 'that offer is no longer open', 409);
  if (c.issuer_id === characterId)
    throw new CommandError('own_contract', 'you cannot accept your own contract', 409);
  const t = ctx.defs.contracts.get(c.template_id);
  const deadline = new Date(at.getTime() + (t?.deliverHours ?? 24) * H);
  if (c.deposit > 0)
    await postLedger(
      tx,
      'contract.escrow_deposit',
      [
        { account: charAccount(characterId), asset: 'credits', delta: -c.deposit },
        { account: escrowAccount(c.id), asset: 'credits', delta: c.deposit },
      ],
      { contractId: c.id },
    );
  await tx.query(
    `UPDATE contracts SET status='accepted', assignee_id=$2, accepted_at=$3, deadline_at=$4 WHERE id=$1`,
    [c.id, characterId, at, deadline],
  );
  await enqueueJob(tx, 'contract.expire', { contractId: c.id }, deadline, {
    uniqueKey: `contract.expire:${c.id}:deadline`,
  });
  return [
    await notify(tx, c.issuer_id, 'contract.accepted', {
      contractId: c.id,
      by: characterId,
      text: `Your contract #${c.id} was accepted.`,
    }),
  ];
}

/** Hands over the goods at the destination: they go to the issuer's warehouse there, and escrow pays out. */
export async function deliverContract(
  tx: Tx,
  ctx: GameContext,
  characterId: number,
  contractId: number,
  at: Date,
): Promise<GameEvent[]> {
  const c = await load(tx, contractId);
  if (c.status !== 'accepted' || c.assignee_id === null || Number(c.assignee_id) !== characterId)
    throw new CommandError('not_yours', 'you have not accepted that contract', 409);
  if (c.deadline_at && c.deadline_at <= at)
    throw new CommandError('too_late', 'the deadline has passed', 409);
  const here = (
    await tx.query<{ planet_id: number | null }>('SELECT planet_id FROM characters WHERE id=$1', [
      characterId,
    ])
  ).rows[0]!;
  const dest = ctx.galaxy.planets.find((p) => p.slug === c.terms.toPlanet)!;
  if (here.planet_id !== dest.id)
    throw new CommandError('wrong_place', `deliver it at ${dest.name}`, 409);

  // Goods may be carried, in the active ship's hold, or already stored at this planet.
  const stacks = await tx.query<AssetRow>(
    `SELECT * FROM assets WHERE owner_type='character' AND owner_id=$1 AND type_id=$2 AND kind='stack'
        AND ((location_type='inventory' AND location_id=$1)
          OR (location_type='warehouse' AND location_id=$3)
          OR (location_type='ship_hold' AND location_id IN (SELECT active_ship_id FROM characters WHERE id=$1)))
      ORDER BY id FOR UPDATE`,
    [characterId, c.terms.itemType, dest.id],
  );
  const have = stacks.rows.reduce((n, r) => n + Number(r.quantity), 0);
  if (have < c.terms.quantity)
    throw new CommandError('not_enough', `you need ${c.terms.quantity} but have ${have} here`, 409);
  const to: Where = {
    ownerType: 'character',
    ownerId: c.issuer_id,
    locType: 'warehouse',
    locId: dest.id,
  };
  let left = c.terms.quantity;
  for (const s of stacks.rows) {
    if (left <= 0) break;
    const take = Math.min(left, Number(s.quantity));
    await moveAsset(tx, ctx.defs, Number(s.id), take, to, 'contract.deliver', { transfer: true });
    left -= take;
  }
  await settle(tx, c, 'completed', c.reward + c.deposit, characterId, 'contract.payout', at);
  await addReputation(tx, characterId, 'contracts', 'delivery', 2, 'contract completed', {
    contractId: c.id,
  });
  return [
    await notify(tx, characterId, 'contract.completed', {
      contractId: c.id,
      paid: c.reward + c.deposit,
      text: `Contract #${c.id} paid ${c.reward} credits.`,
    }),
    await notify(tx, c.issuer_id, 'contract.delivered', {
      contractId: c.id,
      text: `Contract #${c.id} was delivered to ${dest.name}.`,
    }),
    { characterId, event: { type: 'inventory.changed' } },
  ];
}

export async function cancelContract(
  tx: Tx,
  characterId: number,
  contractId: number,
  at: Date,
): Promise<GameEvent[]> {
  const c = await load(tx, contractId);
  if (c.issuer_id !== characterId)
    throw new CommandError('not_yours', 'that is not your contract', 409);
  if (c.status !== 'open')
    throw new CommandError('not_open', 'only open offers can be cancelled', 409);
  await settle(tx, c, 'cancelled', c.reward, c.issuer_id, 'contract.cancel_refund', at);
  return [];
}

/** Moves escrow to `payee` and closes the contract. Always leaves the escrow account at zero. */
async function settle(
  tx: Tx,
  c: ContractRow,
  status: string,
  amount: number,
  payee: number,
  reason: string,
  at: Date,
) {
  if (amount > 0)
    await postLedger(
      tx,
      reason,
      [
        { account: escrowAccount(c.id), asset: 'credits', delta: -amount },
        { account: charAccount(payee), asset: 'credits', delta: amount },
      ],
      { contractId: c.id },
    );
  await tx.query('UPDATE contracts SET status=$2, closed_at=$3 WHERE id=$1', [c.id, status, at]);
}

/** Job: idempotent expiry. Unaccepted offers lapse (refund); accepted contracts past deadline fail (deposit forfeited). */
export async function expireContract(tx: Tx, contractId: number, at: Date): Promise<GameEvent[]> {
  const r = await tx.query<ContractRow>('SELECT * FROM contracts WHERE id=$1 FOR UPDATE', [
    contractId,
  ]);
  if (!r.rows[0]) return [];
  const c = {
    ...r.rows[0],
    id: Number(r.rows[0].id),
    issuer_id: Number(r.rows[0].issuer_id),
    reward: Number(r.rows[0].reward),
    deposit: Number(r.rows[0].deposit),
  };
  if (c.status === 'open' && c.expires_at <= at) {
    await settle(tx, c, 'expired', c.reward, c.issuer_id, 'contract.expire_refund', at);
    return [
      await notify(tx, c.issuer_id, 'contract.expired', {
        contractId: c.id,
        text: `Your offer #${c.id} expired and the reward was refunded.`,
      }),
    ];
  }
  if (c.status === 'accepted' && c.deadline_at && c.deadline_at <= at) {
    // The issuer gets their reward back plus the assignee's forfeited deposit.
    await settle(
      tx,
      c,
      'failed',
      c.reward + c.deposit,
      c.issuer_id,
      'contract.failed_settlement',
      at,
    );
    const a = Number(c.assignee_id);
    await addReputation(tx, a, 'contracts', 'delivery', -3, 'contract failed', {
      contractId: c.id,
    });
    return [
      await notify(tx, a, 'contract.failed', {
        contractId: c.id,
        text: `Contract #${c.id} failed: your deposit was forfeited.`,
      }),
      await notify(tx, c.issuer_id, 'contract.failed', {
        contractId: c.id,
        text: `Contract #${c.id} was not delivered. You were refunded plus the forfeited deposit.`,
      }),
    ];
  }
  return [];
}
