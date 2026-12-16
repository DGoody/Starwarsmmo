# Foundations as built (M1a, M1b, M1c)

This records what the foundational systems (plan section 2A) look like in code and the defaults chosen where the
plan left a range. `docs/PLAN.md` now holds the latest plan (v2 with section 3B ship fitting and combat);
`docs/COMBAT.md` is the standalone combat handoff.

## M1b ship fitting (plan section 3B, foundation)

Built: hull definitions with slot layouts and budgets (`content/ships.json`), module items as unique assets
(`statSchema: "module"`, ~30 tier-1 NPC modules in `content/items.json`), modules located in `ship_slot` with a
`ship_fittings` table, a deterministic derived-stats pipeline in `shared/src/fitting.ts` (hull base, flat adds,
percentage modifiers with stacking penalties, skill/crew/mode/temporary hooks, overweight loss, wear), budget
validation (PG, CPU, thermal, module volume, slot kind/size), flight readiness (mandatory core slots, hyperdrive
mass limit), `ship.fit` / `ship.unfit` commands, `GET /api/ships/:id/fit`, and a fitting screen with live preview.
Golden tests pin the stock fits to the pre-fitting flat numbers.

Decisions where the plan left room:

- Stock fits ship with each hull (included in the hull price). Hulls store a stat snapshot on the asset, modules
  store theirs, so derived stats need no content lookup.
- Wear scales a module's own contribution (equivalent to the plan's final scaling step for flat effects) but never
  PG/CPU/thermal capacity, so a worn reactor cannot invalidate a fit.
- Mass is dry mass (hull plus modules); cargo mass is not yet included in jump mass.
- A fitted module cannot be moved or sold; destroying a ship destroys its modules; in a destroyed-ship ambush each
  module independently survives into debris (`shipDestroyChance`), and a wrecked hulk keeps half in the wreck.
- Refits are instant and free for now; timed refits, fees, hangars, rigs, modes, software, overload and saved fits
  are M4.7. Existing dev databases must be reset (`npm run db:reset`) because hull snapshots changed shape.

## M1a — platform

Login, up to 3 characters per account, command pipeline + append-only ledger, job scheduler with logical time and
unique keys, versioned content loader, audit trail (`command_log`, ip hash), backups (`docs/OPS.md`), daily ledger
reconciliation, rate limits, health endpoint, maintenance mode.

## M1b — assets, ships, security

- `assets`: one row per stack or unique item, with owner + location. Stacks merge by (type, version, attribute
  hash, owner, location). Uniques carry a typed stat block (`shared/src/stats.ts`) and a condition (0–1000).
- Every create/move/destroy writes a ledger posting (`sys:mint` → owner account, owner → owner, owner → `sys:void`),
  so asset rows are reconciled against the ledger by `verifyLedger` (daily job + `npm run ledger:verify`).
- Placement rules: carry cap (mass), ship hold and container capacity (mass + volume), hazardous goods only in
  hazard-rated holds/containers, soulbound items never change owner, ships only dock/transit.
- Definitions live in `content/{items,ships,balance,contracts}.json`, hashed and versioned (`content_versions`);
  instances remember their version. `npm run content:plan` is the dry-run.
- Ships: starter courier minted at character creation, shipyards sell others (paid to an NPC treasury account),
  `ship.select`, `ship.refuel` (credit sink). Travel burns **fuel**; the hyperdrive class divides trip time. Cargo
  stays in the ship's hold and the ship is `transit:<job>` while in hyperspace.
- Systems have a security rating (`safe | regulated | contested | lawless`, our design layer in
  `tools/lore/curated.py`); `travel.arrive` runs `arrivalHooks` with the route's worst rating.

## M1c — contracts, risk, consequences

- **Contracts** (`contracts.ts`): data template `procurement` (bring N of an item to the issuer at a planet).
  Reward is escrowed in the ledger account `escrow:contract:<id>`; the taker posts a deposit; delivery pays out;
  offers lapse (refund), accepted contracts that miss the deadline fail (deposit forfeited to the issuer, rep −3).
- **Encounter resolver** (`shared/src/encounter.ts`): pure, seeded, weighted stat contest. Every encounter is stored
  in `encounters` with seed + inputs + result and can be replayed (`replayContest`). First caller: piracy on
  arrival in contested/lawless routes (`encounters.ts`); `RISK_SCALE=0` switches random risk off.
- **Consequence ladder** (`consequences.ts`): wear → injury → cargo to debris → ship disabled (repair at a credit
  sink) → ship destroyed or left as a recoverable wreck (50/50 default) → character downed, respawns at home after
  10 min for a medical fee, and is never left shipless. Only contested/lawless routes can cost cargo or ships;
  warehouses, soulbound items, skills and reputation are never lost. Insurance is hull-only (60% of price) with a
  1 h waiting period and a 24 h payout cooldown.
- **Wrecks** (`wrecks.ts`): wreck / debris / hulk / body containers decay after 24–72 h (leftovers → `sys:void`).
  Salvage needs a rig and takes 120 s with a 15-minute owner-priority window; interrupting (cancel or leaving)
  yields a proportional share. Hulks (beaten pirates) and bodies are looted instantly with a 5-minute head start
  for the victor/owner. Locations are _knowledge_: your own losses, scans, or shared info. Looting someone else's
  body in safe/regulated space sets a `wanted_flags` row (hook for law enforcement later).
- **Reputation** is an append-only ledger (DB triggers refuse update/delete); **knowledge** is a shareable store;
  **notifications** persist with sequence numbers and replay over WebSocket (`?since=`) and `GET /api/notifications`;
  **mail / local chat / contacts / blocks / reports** are basic; the **public event log** (`/api/events/public`)
  shows entries only after `visible_at` (default 10 minutes).

## Deliberate simplifications

- No player-vs-player raiding of assets; boarding means looting beaten-pirate hulks, not other players' ships.
- Vendor sales mint credits at 50% of base price (a faucet to revisit with the M3 economy); vendor purchases and
  refuel/repair/insurance/medical fees are sinks.
- Web-push/email delivery, contract/mail/reputation client screens and NPC-issued contracts are not built yet.
