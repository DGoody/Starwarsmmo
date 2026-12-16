# Outer Rim Trade — Star Wars browser MMO (fan project)

Free, non-commercial, text/UI-driven economy + politics MMO. **Status: M1a, M1b and M1c (foundations) complete — see `docs/FOUNDATIONS.md`. M2 not started.**
No official art, logos or audio; visuals are procedural SVG/CSS. Star Wars is Lucasfilm/Disney IP.

The full design is in [`docs/PLAN.md`](docs/PLAN.md) (v2).

## Run locally

Requirements: Node 22+, PostgreSQL 16 (or `docker compose up -d db`).

```bash
npm install
cp .env.example .env          # optional; defaults match docker-compose
docker compose up -d db       # or point DATABASE_URL at your own Postgres
npm run dev                   # server :3000 (migrates + loads content on boot) and client :5173
```

Open http://localhost:5173, register, create a character, click a planet, **Travel**.
Travel takes real time; set `TIME_SCALE=60` (e.g. `TIME_SCALE=60 npm run dev`) to make an hour pass in a minute.

Production-ish: `npm run build && npm start` serves the built client from the server on :3000.

| Command                                          | What it does                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------- |
| `npm test`                                       | Vitest (needs Postgres; uses the `swmmo_test` DB, recreated each run) |
| `npm run typecheck` / `lint` / `format:check`    | tsc + svelte-check / ESLint / Prettier                                |
| `npm run db:migrate`, `content:load`, `db:reset` | DB tools                                                              |
| `npm run content:plan`                           | Dry-run: which item/ship/balance/contract definitions would change    |
| `npm run ledger:verify`                          | Checks ledger invariants on a live DB (exit 1 on violation)           |

## Layout

- `shared/` types, command payload schemas (zod), seeded RNG, pathfinding/travel formulas
- `server/` Fastify + `pg`; `migrations/*.sql`; command pipeline, ledger, jobs scheduler, WebSocket hub
- `client/` Svelte 5 + Vite; SVG galaxy map
- `content/` `items.json`, `ships.json`, `balance.json`, `contracts.json` (versioned data definitions); `galaxy.json` — **generated** lore-accurate galaxy (46 systems, 67 planets/moons, 45 hyperlanes), validated and upserted by the loader
- `tools/lore/` Python pipeline that builds `galaxy.json` from wiki facts (see its README for what is canon vs. ours)
- `tools/` admin scripts

## Architecture notes

- **Command pipeline** (`server/src/pipeline.ts`): zod-validate → one DB transaction (handler + ledger postings + job enqueues + audit row in `command_log`) → commit → push events. All client mutations go through `POST /api/command`.
- **Ledger** (`ledger.ts`): append-only, double-entry. Accounts are `char:<id>` / `sys:<name>`; each asset (`credits`, `item:*`) sums to zero per posting. Enforced in the DB: update/delete/truncate triggers, plus a deferred constraint trigger that rejects unbalanced postings at commit. `characters.credits` is a cached balance (CHECK >= 0, row-locked on update) that tests and `ledger:verify` reconcile against the ledger.
- **Jobs** (`jobs.ts`): `jobs` table with `run_at`. Each job is claimed with `FOR UPDATE SKIP LOCKED` and its handler runs _in the same transaction_ that marks it done, so a crash rolls both back and the job is retried; multiple schedulers are safe. Handlers also re-check state, so duplicate runs are no-ops. Failures retry with exponential backoff, then `failed` after 5 attempts. Jobs that fell due during downtime run at boot.

## Decisions where the plan was ambiguous

- **Svelte 5** chosen for the client. **No build step for the server**: runs TypeScript via `tsx` (workspace packages export `.ts` directly); fine for a single VPS.
- **Job queue is a plain `jobs` table** (not pg-boss) — less magic, transactional with game state.
- **Auth**: username/password (scrypt) + opaque session tokens stored hashed in `sessions`; REST uses `Authorization: Bearer`, WebSocket uses `?token=`. One character per account for now.
- **Double-entry ledger** rather than single-sided rows, so "credits conserved" is a checkable invariant. Mint (`sys:mint`) funds starting credits (5,000); travel fees go to `sys:fees` (a sink).
- **Travel**: Dijkstra over hyperlanes; the cost is **fuel** (burned from your ship's tank, refilled for credits at `refuelPricePerUnit`), and the ship's hyperdrive class divides trip time; `TIME_SCALE` divides duration for dev/sim. Arrival lands you at the planet's spaceport.
- **Galaxy is 46 real systems / 67 planets and moons**, placed by their Standard Galactic Grid cell, grouped by real sector and region, with moons attached to their planets (Nar Shaddaa orbits Nal Hutta in the Y'Toub system, etc.). Only three planets are `playable` (Corellia, Nar Shaddaa, Tatooine); the rest are visible but "not yet open". Flip `PLAYABLE` in `tools/lore/curated.py` and add locations to open more. Content is JSON only (no YAML).
- **Hyperlanes**: 16 legs come from documented routes; 29 are `inferred` placeholders (dashed on the map) because the game contains only a subset of the galaxy.
- Content loader upserts and prunes removed content, but refuses (with an explanation) if players still reference it.
- Not done yet: password reset, character deletion, CI config, web-push/email notification channels, contract/mail/reputation screens in the client (the server APIs exist).
