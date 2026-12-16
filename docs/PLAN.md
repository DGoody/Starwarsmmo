> **Implementation status (not part of the plan):** M1a, M1b and M1c are built (see `docs/FOUNDATIONS.md`). The
> galaxy is the lore-accurate 46-system / 67-body content set with 13 playable planets (see `tools/lore/README.md`).
> Known gap against this plan: M1b's ship-fitting structure (section 3B: slot layouts, PG/CPU/thermal budgets,
> module assets in slots, derived-stats pipeline) is **not built yet**; ships currently carry a flat stat block.
> Section 13A (combat) is kept in full in `docs/COMBAT.md`.

# Star Wars Browser MMO: Project Plan (v2, consolidated)

Handoff document for an implementing agent. Free, non-commercial fan project. Solo developer. Inspired by Star Wars Galaxies (crafting, player economy) and EVE Online (timers, politics, consequences). Deep systems, no animations, no 3D assets.

## 0. Goal and Scope

Build a persistent, tick-based, text/UI-driven Star Wars browser MMO.

Phase 1 focus: economy (deep crafting and production chains), politics, NPC-simulated world, and the Bounty Hunter role. Ground combat, space combat and the Force come later and must plug into the same architecture (new command and job types) without rewrites.

Era: Galactic Civil War. Factions: Empire, Rebellion, Hutt Cartel, Bounty Hunters' Guild, independents.

Non-goals for Phase 1: real combat resolution, the Force, 3D/animation, monetization, real-time action.

Legal: Star Wars is Lucasfilm/Disney IP. Keep strictly free and non-commercial. No official art, logos or audio. Use original writing and procedurally generated SVG/CSS visuals.

## 1. Design Pillars

1. Player-driven economy with a full production chain. No single character can produce a high-tier item alone (see section 4).
2. The world works without players. NPCs run the same systems as players and step back as real players arrive (see section 5).
3. Persistent, tick-based galaxy. Travel, harvesting, refining, crafting, research and training all run on real-time timers.
4. Emergent politics. Factions, planetary influence, governors, taxes, guilds, supply-chain choke points as strategic targets.
5. Roles, not classes. Exclusive mastery; every playstyle needs others.
6. UI is the graphics. Maps, dashboards, a production planner, procedural SVG, strong writing.
7. Data-driven content. Items, resources, schematics, planets and NPC behavior live in JSON/YAML loaded into the DB. No hard-coded content.

## 2. Tech Stack

- Language: TypeScript everywhere.
- Monorepo: /shared (types, rules, formulas), /server, /client, /content (JSON/YAML), /tools (simulation, admin scripts).
- Server: Node + Fastify; WebSockets for push, REST for queries.
- Database: PostgreSQL only at first, including the job queue (pg-boss or a jobs table with run_at). Add Redis only if profiling demands it.
- Client: Svelte or React (pick one, stay consistent); SVG for maps and schematics. No game engine.
- Hosting target: a single VPS.

### Architectural Rules (non-negotiable)

1. Server-authoritative. The client never decides outcomes.
2. Command pipeline. Every state change is a command: validate, apply in one DB transaction, append to the ledger. Nothing mutates credits or items outside this path.
3. Append-only ledger for credits and item movements. Credits are integers.
4. Jobs, not loops. Time-based actions are rows in jobs processed by a scheduler. Handlers are idempotent and transactional so restarts never duplicate or lose results.
5. Deterministic, seedable RNG for spawns, experimentation and simulation, so results are reproducible in tests.
6. NPCs use the same commands as players (section 5). No parallel fake economy code.

## 2A. Foundational Systems (design before building anything else)

These cross-cutting systems are expensive to retrofit. They are built in M1a-M1c, and every later system plugs into them instead of inventing its own version. Where the owner has not decided, a default is stated; defaults are listed again in section 14.

### 2A.1 Unified asset, ownership and location model

- Two asset kinds: stacks (fungible; identical attribute snapshots and type merge into one row with a quantity) and unique items (crafted or provenance-bearing; one row each: items, droids, ships, structures).
- Every asset has exactly one owner (character, guild, NPC actor, structure, or escrow account) and exactly one location (inventory, planet warehouse, ship hold, market listing, in transit, or crafting station). Moves are commands that write ledger entries; there is no way to change owner or location otherwise.
- In transit is a location type tied to a job (travel, haul), so cargo in flight can be inspected, taxed, intercepted or lost by the same rules as anything else.
- Generic stat blocks: each item type declares a typed stat schema (weapon, armor, shield, droid, ship component, tool, consumable, structure). Crafting outputs fill these schemas now, and combat later reads them. Define the weapon, armor and ship stat schemas now even though combat is not built.
- Condition (durability) is a first-class field on unique items. Containers (rated hazardous containers, cargo pods, warehouses) are items with capacity rules (mass, volume, hazard class).

### 2A.2 Ships and cargo travel (minimal Phase 1 ship model)

- Ships are needed from day one (hauling, travel, tracking). A ship is a unique item with: hull class, cargo capacity (mass and volume), fuel capacity and burn rate, sublight speed, hyperdrive class, crew slots (1 in Phase 1), hardpoint and component slots (defined now, mostly empty), condition and insurance status.
- NPC shipyards sell a small set of starter ships; player-built ships and capital projects arrive in a later phase using the same model. Slots, budgets, modules, rigs, software and derived stats are specified in section 3B (Ship Fitting System); the M1b ship model must already be built on that structure.
- Travel is a job: route over hyperlanes, duration from distance, hyperdrive class and ship tuning, fuel cost as a sink. Cargo travels with the ship (location = in transit).
- Risk hooks (interfaces, NPC-scripted initially): inspection checkpoints (law), piracy encounters in lawless or contested systems, hazards. Each calls the encounter resolver (2A.4).
- Each system has a security rating (safe, regulated, contested, lawless) that governs which hooks fire and what can be lost (2A.5).

### 2A.3 Generic contract and escrow engine

One engine for commissions, bounties, courier jobs, production projects, loans, faction contracts, NPC contracts and guild payouts.

- A contract has: parties and roles, terms (typed clauses), escrowed assets (held by an escrow owner, so they remain on the ledger), conditions (verifiable by the server: delivered X to location Y, item stat >= Z, target captured), deadline, resolution rules (success, failure, dispute, expiry) and a public/private visibility flag.
- Contract templates are data. New contract types are content, not code.
- Escrow release is always a command with ledger entries. Disputes in Phase 1 resolve by rule (conditions met or not); there are no human arbitrators initially.
- Player reputation (2A.11) updates automatically on contract outcomes.

### 2A.4 Encounter resolver interface

- A single interface resolve(encounter) -> outcome: inputs are participants (stats, gear, ships, condition), context (location, security rating, law, knowledge) and an RNG seed; outputs are outcomes, damage and losses, state changes and a log line for the public event feed.
- Callers: bounty confrontations, smuggler inspections, piracy, hazards, NPC raids on harvesters. Phase 1 implementation is a weighted stat contest. Ground and space combat later replace or extend the implementation without changing any caller.
- Resolvers are deterministic given a seed so encounters can be replayed in tests and disputes.

### 2A.5 Consequence ladder (failure, injury, loss)

Confirmed design: items are permanently lost; character progress never is. Anything carried on your person or in a ship can be permanently destroyed or looted. Skills, reputation, standing and the character itself are never lost, and anything stored in a warehouse or structure in a safe location is protected.

1. Item wear: condition loss on use; repair is a service.
2. Injury: a timed status that reduces effectiveness and delays certain actions; treated by medics or consumables; heals on its own.
3. Cargo loss: cargo can be lost permanently or seized only in contested or lawless systems or by law enforcement (confiscated contraband); never in safe systems.
4. Ship loss (permanent): possible only in contested or lawless space after a lost encounter, or by boarding (see 2A.5a). A destroyed ship leaves a salvageable wreck and scattered debris in space (details in 2A.5a); whatever is not recovered before the wreck decays is permanently lost. An optional insurance product (premium is a credit sink; payout covers the hull only, never cargo or components; fraud limits and cooldowns) softens the hull loss.
5. Character incapacitation: on a lost lethal encounter the character is "downed" and respawns at a faction medical center after a timer, with a medical fee sink and an injury debuff. Items carried on the person (inventory and equipped gear) are lootable by the victor whether the downed character is on a planet (contested or lawless zones) or aboard a boarded ship (see 2A.5a), subject to a loot window and carrying capacity; equipped gear also takes condition damage. Items flagged soulbound (starter gear, tutorial items) are never lootable. Skills, reputation, standing and the character are never lost.

- Protected assets: items in warehouses, structures and planetary storage in safe or regulated systems cannot be taken by encounters. The carried-items and ship exposure is therefore a player choice about how much to risk and where.
- Because loss is permanent, destruction is a major economic sink that keeps demand for crafters strong; the zero-player simulation must model expected loss rates so NPC production and prices stay stable.
- Safe systems and planets guarantee that a new or bankrupt player can always recover.

### 2A.5a Wrecks, salvage, boarding and looting

**Wrecks and debris (ship destroyed)**

- Destroying a ship creates a wreck object at its location and may scatter debris containers. Each of these is a normal asset-model location (2A.1) with its own owner type (wreck) so contents move by ledger commands like anything else.
- Contents roll at destruction (parameters in content files): each cargo stack, fitted component and the hull itself independently resolves to destroyed (default ~50%), intact in the wreck, or scattered in debris containers (smaller, quickly decaying, easier to grab but easy to miss). Hull condition and the encounter type shift the odds.
- Wrecks and debris decay on a timer (default 24-72 hours real time, longer in remote systems) and then despawn; anything left is permanently lost.
- Finding wrecks: wrecks appear as scan targets, not on a global map. Locating them needs scanners and the knowledge layer (2A.10); pilots who were there, killers and informants know first, and intel about wreck locations is tradeable.

**Salvage as a profession**

- Salvagers use salvage ships and tools (tractor beams, cutting rigs, cargo holds, scanners; all crafted) in timed salvage jobs against a wreck. Yield depends on skill, tool quality, hull class, wreck condition and time spent; interrupting a job keeps partial results.
- Outputs: loose cargo and intact components (returned to the asset model with their original attribute snapshots and provenance), scrap and salvage materials (feeding the Salvage resource family in 3A.1 and refining), and, for high-skill salvagers on well-preserved wrecks, a recoverable hull that can be repaired and returned to service.
- Wreck access rules: the victor and their party get an exclusive priority window (default 15 minutes); afterward anyone present may salvage. The victim may return to try to recover their own wreck, but must survive whatever now guards the site. Salvaging a wreck is legal; taking a player's loot in the priority window without authorization is piracy-flagged in regulated space.
- Salvaging also works on NPC wrecks and ruin sites (3A.8) as the no-capital entry role and a steady supply of rare components.

**Boarding (ship disabled, not destroyed)**

- An encounter can end with a ship disabled instead of destroyed. The victor may board it: boarding is an encounter run through the resolver (2A.4) with crews, gear, ship security systems and ship classes as inputs.
- If the boarders win, they may loot the cargo hold, fitted components and every character aboard (carried and equipped items) within a loot window (default 5 minutes real time), limited by their own carrying and hold capacity. Defenders who lose are downed (2A.5 step 5). Boarders may also take prisoners for bounty delivery. Ship capture is out of scope for Phase 1 (reserved for later).
- Boarding crimes carry law consequences (wanted flag, 2A.6) in regulated space; contested and lawless space is where it is permitted without penalty.

**Looting a downed character (planet or ship)**

- A character incapacitated on a planet in a contested or lawless zone, or aboard a boarded ship, leaves a lootable body container for the loot window. Looting is a timed job with capacity limits, and the victim's respawn does not remove already-looted items.
- Items in safe-zone storage, on safe planets, or in warehouses are not lootable. In regulated zones looting is robbery under local law.
- All wrecks, boardings, loot events and salvage jobs write to the public event log (with a configurable delay so locations are not trivially exposed).

Design intent: destruction is rarely total. It converts a player's loss into a salvage economy (scavengers, pirates, insurers, mercenary escorts), feeds scrap into the production chain, and gives bounty hunters and smugglers real stakes.

### 2A.6 Law, crime and justice

- Law is data per planet and faction: contraband lists (item type and attribute-based rules), crimes, fines, jail timers, inspection probability, heat decay and tax rates. Governors change laws within faction bounds, so legislation is a political tool.
- Crimes generate wanted flags (per jurisdiction) with a heat value that decays. Wanted status is what makes a character eligible for bounties (see section 8) and triggers inspections and arrests by NPC law enforcement.
- Jail is a timed state at a location; fines go to the planet treasury. Faction warrants are a contract template.
- Inspection and smuggling checks call the encounter resolver (2A.4) with the law as context.

### 2A.7 Accounts, characters and skills

- Characters per account: up to 3, to support multiple roles without full alt armies. Rules to curb abuse: voting and influence caps are per account, one training queue per account (EVE-style), transfers between same-account characters are logged and taxed, and the wallet is per character.
- Skill model: disciplines with trees; each skill has levels with time cost scaling by level and rank; a skill point budget caps total mastery; training happens on a queue that continues offline. Secondary disciplines cap at competent tiers; master tier is exclusive per the production-chain rule.
- Respec: costly (cooldown, fee, retraining time).
- Character stats outside skills are minimal (injury state, reputation, standing) to keep resolvers readable.

### 2A.8 Game clock, scheduler and offline processing

- Real time, 1:1. All durations are real durations; no accelerated game clock. (A global time multiplier config exists for simulation and testing only.)
- The scheduler processes due jobs ordered by run_at then priority, in small transactional batches, with per-account and per-type rate limits so no one swamps it.
- Downtime catch-up: after an outage, due jobs execute in order with their original run_at timestamps as the logical time; effects that depend on "now" (spawn expiry, decay, influence) are computed from logical time, not wall time.
- Nightly galactic tick runs at a fixed UTC time and is itself a job; long ticks are chunked and resumable.
- All handlers are idempotent; every job has a unique key to prevent double-scheduling.

### 2A.9 Content versioning and live migration

- Every content definition (resource type, schematic, item type, law, contract template, NPC profile) has a stable ID and version. Instances (items, jobs, contracts) store the version they were created under.
- Balance changes create a new version; old instances keep working against their version until migrated or retired. Deprecation is explicit (retired types stop spawning or being craftable but existing items persist).
- Content loads are validated, idempotent and migration-aware; breaking changes require a migration script with a dry-run report.

### 2A.10 Information and knowledge layer

- Visibility is opt-in knowledge, not omniscient data. A knowledge store records what each character (and guild) has learned: survey results, sampled stats, intel on targets, market observations and rumors, each with source, timestamp and confidence/decay.
- Read APIs filter through knowledge by default (e.g. a market board shows prices the character can see; a target's location shows only learned clues). Public data (influence meters, laws, event log) is explicitly marked public.
- Knowledge is tradeable (intel items), which powers surveying, bounty hunting and political intrigue.

### 2A.11 Reputation and trust

- One generic reputation ledger with typed scopes: crafter (per discipline and school), trader reliability, faction standing, guild standing, bounty hunter honor, contract completion rate, criminal notoriety.
- Reputation changes are commands with reasons (contract outcome, captured bounty, election result) and are append-only. Gates (schematic access, contract tiers, offices) read reputation values.

### 2A.12 Communication, social and notifications

- Chat channels: planet, system, faction, guild, party, private; mail; contacts and block lists; a global news feed (events, elections, masterwork announcements, big trades) generated from the event log.
- A notification center is a core system: every job completion, filled order, contract change, political event and message creates a notification record, delivered in-app and optionally via web push and email digest.
- Moderation hooks: report flow, mute and ban, message audit trail.

### 2A.13 Spatial layer for structures

- Planets have fixed zones (industrial, commercial, residential, wilds, orbital), each with a limited number of plots of defined sizes. No free placement. Plots are leased from the planet (governor sets rent and zoning rules) or claimed by guilds.
- Structures occupy plots and declare power, capacity, upkeep and permissions (ACLs with roles: owner, manager, user, public). Scarce plots in good locations are a political and economic prize.

### 2A.14 Inactivity, abandonment and succession

- Inactive accounts (e.g. 60 days) stop accruing jobs and their harvesters, structures and plots enter a grace period, then are repossessed or auctioned by the planet (proceeds to treasury; the owner can reclaim for a fee within a window).
- Offices and guild leadership require periodic activity; inactive governors are removed automatically (NPC caretaker or runner-up), and guilds have succession rules (designated deputy, then vote).
- Escrowed assets and contracts with inactive parties resolve by their stated expiry rules.

### 2A.15 Seasons and world cadence

- Persistent world; seasonal conflict. Assets, skills and the economy persist. Every ~12 weeks a galactic war season ends: influence meters partially reset toward a baseline, winners get permanent cosmetic and historical rewards and some temporary buffs, and the cycle restarts. This keeps politics fresh without wiping economies.

### 2A.16 Onboarding and early-game curve

- A new character gets a faction-neutral starter path: a starter ship, a small credit grant, a short guided contract chain (survey, harvest, sell, craft a simple item, travel), and no-capital roles that work immediately (courier, salvager, sampler).
- NPC mentors and a contract board tuned for first-day progress; a skippable tutorial in text and UI highlights.
- The first week's curve is a milestone deliverable (M4.6), tested with bot players in the simulation.

### 2A.17 Anti-abuse and moderation

- Audit trail: every command is logged with actor, IP-hash and parameters; ledger is the source of truth.
- Rate limits per account and endpoint; anti-botting heuristics on repetitive timing; multi-account detection signals (shared IP, device fingerprint, transfer patterns) surfaced to admins.
- Market manipulation rules: order-spam throttles, price-band warnings, wash-trade detection flags.
- Admin and GM tools with permission levels: inspect any account or asset, adjust balances through audited commands only, freeze accounts, roll back through compensating ledger entries (never by deleting history).
- RMT is prohibited by policy; detection relies on the above signals.

### 2A.18 UI, mobile and real-time delivery

- Mobile-first responsive layout. Timer-driven play happens on phones: a compact dashboard of running jobs, notifications, market orders and quick actions.
- Real-time updates over WebSocket with reconnect and missed-event replay (events are persisted with sequence numbers).
- Shared UI primitives: stat cards, attribute bars, comparison views, SVG maps (galaxy, planet, concentration heatmaps), the production planner, order books and charts.
- Accessibility basics (keyboard navigation, contrast, no color-only meaning).

### 2A.19 Narrative and event tooling

- A small event script format (JSON/YAML) for world events, NPC stories, news items and contract text: triggers (time, threshold, player action), conditions, effects (commands), and text templates with variables.
- A content authoring CLI that validates scripts and previews generated text. Procedural name generators for NPCs, spawns and outlaws live in content files.

### 2A.20 Operations

- Automated Postgres backups with tested restores; point-in-time recovery enabled.
- Ledger replay and reconciliation job: recompute balances and asset totals from the ledger and alert on drift.
- Versioned migrations with a staging environment; maintenance mode flag; structured logging, health checks, job-queue metrics and cost monitoring.

## 3. Crafting System (deep, rewarding)

Crafting should be a profession players specialize in for months. Every item is unique, quality is skill-expressive, and crafters build named reputations.

### 3.1 Five-stage production chain

| Stage      | What happens                                                                                                                  | Typical actor             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Raw        | Harvested resources with ~8 stats each                                                                                        | Harvesters                |
| Refined    | Refineries convert raw into materials (alloys, polymers, circuitry stock, reagents) via choosable methods                     | Refiners                  |
| Components | Intermediate parts (power cells, focusing crystals, actuator housings, targeting chips), each a craft with its own stat sheet | Component crafters        |
| Assembly   | Final item built from components plus materials                                                                               | Master crafters           |
| Finishing  | Tuning, mods, cosmetics, serial number, signature                                                                             | Anyone; specialists excel |

### 3.2 Resources and refining

- Raw resources, spawns, surveying and harvesting are specified in full in section 3A. Refining consumes raw resources by category or specific type with named attribute weights.
- Refining methods are trade-offs: smelt for purity (volume loss), cold-process to keep reactivity, blend spawns to average stats, or alloy for synergy bonuses when stat pairs are high.
- Byproducts (slag, catalysts, rare traces) feed other recipes. Efficiency and failure risk depend on facility quality, skill and method.
- Harvesting mechanics (harvester types, power, hoppers, claims): see section 3A.5.

### 3.3 Schematics and slots

- Each schematic defines typed slots (discipline/tier requirements, weights, stat priorities) and output stat formulas. Example blaster outputs: Damage, Rate of Fire, Heat Efficiency, Range, Condition, Weight, Power Draw.
- Trade-off axes: raising Damage may hurt Heat Efficiency and Weight. Crafter picks a profile.
- Quality inheritance: final quality is capped by the weakest input component, making trusted suppliers valuable.

### 3.4 Experimentation

- After assembly, spend extra materials/time/skill to push chosen output attributes.
- Result tiers: failure, normal, good, great, amazing, critical. Skill, tools, station quality and a tunable luck meter (catalyst consumables) shift odds.
- Higher ambition raises the risk of degrading the item. Failure loses the experimentation materials but not the base item (default; configurable).
- Prototypes: build one test unit to learn a schematic's behavior before committing rare materials.
- Optional interactive step: stat-balancing sliders with live preview (no art needed).

### 3.5 Stations, tools, environment

- Stations (workbench, forge, fabricator, lab, refinery, shipyard) have tiers, specialties and upkeep; owned, rented or guild-run. Higher tiers raise the quality ceiling and number of experimentation attempts.
- Tools are crafted items that wear out.
- Planetary location bonuses (volcanic world for forging, clean room for electronics).
- Assistants: other players can add skill to a craft; guilds run production teams.

### 3.6 Discovery and recipe progression

- Skill trees per discipline. Schematics are earned or found: reverse engineering items, NPC contract rewards, ruins, faction vendors, research jobs.
- R&D: long timers permanently improve a schematic along a branch (lighter frame, overcharge mod).
- Faction schematics (Imperial, Rebel, Hutt) have different philosophies. Planet control can unlock regional blueprints.

### 3.7 Identity and provenance

- Every item records component stats, crafter, date and batch ("Forged by Tala Venn, Alloy batch #4417").
- Signature lines for crafters; extremely rare masterwork outcomes announced in the public log; serial numbers support collector value.

### 3.8 Condition, repair, salvage

- Items decay with use; repair, upgrade and mod services are crafter income.
- Salvage/recycling returns partial materials, closing the loop and preventing flooding.
- Consumables (food, medicine, stims, fuel, ammo) give steady baseline demand.

### 3.9 Business play

- Queued jobs of varied length (5-minute repair to 8-hour master craft).
- Commissions: clients post specs (e.g. blast resistance >= 700, weight <= 20), crafters bid, escrow protects both sides.
- Factory mass production: lower quality ceiling, high volume.
- Seasonal crafting contests and trade shows.

## 3A. Resource System (expanded)

The resource layer is designed around what crafting consumes: every downstream stage needs something specific to demand from it. Raw resources are a tree so schematic slots can request a category ("any conductive metal") or a specific type ("Duracite only").

### 3A.1 Taxonomy

| Family                          | Examples                                                                                                                                                                | Feeds                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Metals                          | Ferrous (Duracite, steel ore), non-ferrous (copper, aluminum), light (titanium), precious (platinum, palladium), exotic (beskar/phrik/cortosis analogs, original names) | Weapons, armor, hulls, structures              |
| Minerals and ores               | Silicates, carbonates, radioactives (tibanna/uranium analogs), crystalline                                                                                              | Glass, ceramics, power, reactors               |
| Gemstones and focusing crystals | Power crystals, optic crystals, resonant crystals                                                                                                                       | Optics, targeting, power cells, energy weapons |
| Gases                           | Reactive, inert, blaster gas, atmospheric                                                                                                                               | Weapon charges, fuel, life support             |
| Liquids                         | Water, hydrocarbons, coolants, solvents, acids                                                                                                                          | Chemistry, cooling, refining                   |
| Flora                           | Fibers, resins, medicinal herbs, edible crops, toxic plants                                                                                                             | Medicine, food, textiles, polymers             |
| Fauna                           | Hides, bone, chitin, meat, venom and glands                                                                                                                             | Armor, tailoring, food, poisons                |
| Salvage and scrap               | Wrecks, battlefield salvage, ruin finds                                                                                                                                 | Components, recycled materials, rare parts     |
| Exotic and anomalous            | Ruin artifacts (Force-touched materials later)                                                                                                                          | Rare schematics, endgame                       |

Layers above raw: materials (refined: alloys, plastoid/polymers, ceramics, glass, circuit stock, fuels, reagents, textiles, composites) and components (crafted; see 3.1).

### 3A.2 Family-specific attributes

Each resource rolls ~8 attributes (1-1000) from a family attribute template, so different families demand different expertise:

- Metals: Purity, Toughness, Conductivity, Malleability, Density, Thermal Resistance, Corrosion Resistance, Magnetism.
- Crystals: Clarity, Resonance, Energy Capacity, Stability, Refractive Index, Brittleness.
- Gases: Reactivity, Volatility, Energy Density, Purity, Inertness.
- Flora and fauna: Potency, Flavor, Fiber Strength, Elasticity, Toxicity, Nutrition, Freshness (decays).
- Chemicals and liquids: Purity, Reactivity, Viscosity, Flammability, Boiling Point equivalent, Solvent Strength.

Schematic slots weight attributes by name (e.g. heat sink slot: Thermal Resistance x0.6, Conductivity x0.3, Density-lower-is-better x0.1). A derived grade tier and visible stat card give quick player reading.

### 3A.3 Spawn mechanics

- Each spawn has an identity (procedural name such as "Duracite-Varn 7"), family, type, attribute roll, per-region concentration (yield), lifetime (1-4 weeks) and abundance that depletes with harvesting.
- Rolls draw from the type's quality distribution (content-file parameters): most spawns mediocre, a few excellent, a rare few outstanding.
- Planet affinity shifts distributions (volcanic: metals/minerals; jungle: flora; ice: liquids/gases). Exotic types spawn only on special worlds.
- Rotation: expiries are staggered; a spawn calendar shows what expires when. New spawns appear only in survey data, not globally, so information is an asset. A despawned spawn's identity is gone forever, so stockpiling the best batch can corner a market.
- Depletion: heavy harvesting lowers a spawn's regional yield and pushes harvesters to rotate.
- All rolls use the seedable RNG.

### 3A.4 Surveying and prospecting

- Survey tools (crafted items) scan a region for a family. Tool quality sets range, resolution and how many attributes are revealed (basic: grade only; master: all attributes plus hotspots).
- Surveys return a concentration map (SVG heatmap). Harvesters on a hotspot yield far more than ones at the edge.
- Sampling: a short-timer action that reveals exact stats from a physical sample. Skilled prospectors learn stats first; information is sellable.
- Hidden deposits: high-skill surveys can find rich pockets inside a larger field (e.g. a Purity 980 vein inside a 700 field).
- Hazards: storms, radiation, wildlife affect survey/harvest timing and risk (NPC-driven only in Phase 1).

### 3A.5 Harvesting

- Harvester types per family: mining rigs (metals/minerals), gas extractors, liquid pumps, flora harvesters, hunting/skinning stations. Each is a crafted structure with extraction rate, hopper capacity, power draw and upkeep.
- Harvesters need power (fuel or reactor cells, also crafted), tying harvesting into the production chain.
- Output accumulates in a hopper that must be emptied or the harvester stalls; neglect can cost output (organics decay).
- Claims: per-region harvesting rights can be limited by faction or governor policy (licenses, extraction taxes), making resource control political.
- Cap harvesters per player to curb botting. Droid harvesters automate tending in a later phase.

### 3A.6 Processing hooks

- Refining recipes specify input categories and attribute weights; outputs are materials with their own attribute sheets derived from inputs.
- Synergy rules reward knowledge (e.g. high-Malleability copper plus high-Conductivity tin yields a bronze alloy with a bonus; certain crystal pairs resonate).
- Byproducts carry their own attribute sheets and feed other recipes.

### 3A.7 Perishability, storage, logistics

- Organic resources have freshness decay curves; fresh high-Potency herbs are premium medicine inputs. Local production near consumers and fast hauling are rewarded.
- Some gases and chemicals are hazardous and need rated containers (a craftable, market-driven item).
- Mass and volume: ore is heavy, crystals are light; cargo capacity makes logistics a decision.
- Warehouses hold stock per location with capacity limits and upkeep.

### 3A.8 Exotic and rare sources

- A small set of exotic types spawn rarely, only on special worlds, often in contested or dangerous regions, with very short lifetimes. They unlock top-tier components and gear bonuses, so their supply drives politics and war.
- Salvage sites and ruins give non-spawn access to rare components and schematics via exploration jobs.

### 3A.9 NPC interaction

- NPC harvesters work average spawns only and ignore hotspots, hidden deposits and exotics, so skilled players always find better.
- NPCs keep floor prices for basic raw families so new harvesters always have a buyer.
- NPC populations consume food, fuel and medicine, giving flora, fauna, liquids and gases baseline demand.

### 3A.10 Phase 1 scope

About 40-60 resource types across 8-9 families, all defined in content files, with SVG concentration maps included.

## 3B. Ship Fitting System

Fitting is a constraint puzzle: a hull gives you a fixed budget, modules spend it, and the result is a ship with a specific job and specific weaknesses. It must be rich enough that "what's your fit?" is the most common question in the game, and it must be the same model for NPC ships, player ships, and future combat. The ship's derived stats come from a deterministic pipeline (3B.6) fed by crafted modules' attribute snapshots, so the crafting chain directly shapes every ship.

### 3B.1 Ship anatomy

A ship = hull + fitted modules (in slots) + rigs + software + crew and droids + mode profile + cargo, fuel and condition.

Hull definition (content data): class, manufacturer and style, structure, base armor, base shield, mass, volume, power grid output, CPU capacity, thermal capacity, cargo bays (mass and volume, plus hazard-rated and secure sub-bays), fuel tank, crew slots, passenger berths, agility, signature, sensor strength, slot layout (counts and sizes by slot type), role bonuses (per skill level), and restrictions (faction, standing, skill).

Phase 1 hull classes: shuttle, courier/scout, light freighter, heavy freighter, prospector, salvage tug, yacht, patrol corvette, gunship, smuggler (compartment-rich light freighter). Frigate- and capital-class hulls are defined in data but gated to later phases and shipyard projects.

### 3B.2 Slot taxonomy

| Slot group                   | Purpose                                                                                                                                                                                                                                                                                                      | Notes                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Core components              | Reactor, sublight engine, hyperdrive, life support, nav computer, power distribution, sensor suite, shield generator                                                                                                                                                                                         | One each; mandatory ones (reactor, engine, hyperdrive, life support, nav computer) are required to fly. Size class is fixed per hull. |
| Weapon hardpoints (S/M/L/XL) | Turrets, fixed mounts, launchers, ordnance                                                                                                                                                                                                                                                                   | Fitted in Phase 1 for NPC-defended hulls, boarding deterrence and the stat-contest resolver; fully used by space combat later.        |
| Utility hardpoints           | Tractor beam, salvage cutter, mining/harvesting laser, scanner probe launcher, boarding pod launcher, countermeasures, tow cable, docking clamp                                                                                                                                                              | Role-defining slots for salvagers, prospectors, hunters and pirates.                                                                  |
| Internal (sized) slots       | Cargo expanders, hazard-rated containers, secure and hidden compartments, fuel tanks, shield boosters, capacitors, cooling units, repair systems, medbay, brig and restraint cells, passenger modules, droid sockets, workshop/fabricator bay, lab, sensor arrays, ECM/ECCM, cloak, boarding gear and armory | Size S/M/L; larger slots take larger modules. Internals compete for power, CPU, mass and volume.                                      |
| External slots               | Armor plating, hull coatings (thermal, stealth, anti-corrosion), antennae and sensor masts, drop-tank and cargo-pod mounts                                                                                                                                                                                   | Armor and pods raise mass and signature.                                                                                              |
| Rig slots                    | Permanent hull modifications                                                                                                                                                                                                                                                                                 | See 3B.7.                                                                                                                             |
| Software slots               | Programs in the ship computer                                                                                                                                                                                                                                                                                | CPU-bound and limited by computer tier (3B.9).                                                                                        |
| Crew stations                | Pilot, co-pilot, gunner, engineer, sensor operator, boarding team, droid station                                                                                                                                                                                                                             | Phase 1 ships fly with one crew member; stations beyond that are filled by droids or other players (multi-crew later).                |

### 3B.3 Constraint budgets (the fitting puzzle)

A fit is valid only if it satisfies every budget. Each module declares its costs.

- Power grid (PG): reactor output vs. summed module draw. Each module has a fitting PG cost and some also draw continuously while active.
- CPU: computer capacity vs. module and software CPU cost.
- Thermal: heat generated by active modules vs. thermal capacity and cooling; exceeding it causes overheating (performance penalties, condition damage, failure risk).
- Mass: total mass determines sublight acceleration and top speed, agility, fuel burn, and a hyperdrive mass limit (a drive class can only jump so much mass); heavier ships cost more per jump.
- Volume: cargo and internal bays limit how much you can carry; bulky modules take cargo room only in modular hulls.
- Signature: sum of module and hull signatures; raises detection, targeting and inspection probability (law checks), lowered by coatings, dampeners and mode.
- Slot size and type compatibility, and fitting groups: one cloak, one reactor, limits on stacked boosters per group.
- Crew: some modules need crew stations or a droid with the right profile to operate at full effectiveness (an unmanned module runs at reduced efficiency or not at all).
- Requirements: skill levels, faction standing, hull restrictions.
- Overloading: modules can be run over PG or thermal limits at the cost of instability (random reduced output, faster condition loss, module burnout). This is a deliberate high-risk tuning option, not a hidden bug.

### 3B.4 Module system

- Every module is a unique crafted item with an attribute snapshot from the crafting chain (3.3). Example reactor stats: Output, Efficiency, Heat Generation, Reliability, Mass, PG/CPU requirements. Example sensor suite: Range, Resolution, Strength, Signature, Power Draw.
- Module tiers and meta variants: Standard (NPC-craftable tier 1-2), Improved and Military (player-crafted, better stats and higher requirements), Prototype and Faction (rare schematics or faction standing), Exotic (built from exotic resources, unique bonuses), and Salvaged (cheap, recovered from wrecks, random hidden flaws revealed with use or inspection).
- Module groups with stacking penalties: boosters of the same group diminish, so fits are about variety and synergy, not stacking one thing.
- Condition and reliability: modules wear, reliability falls with condition and overload, and failures are events (temporary outage, permanent damage).
- Activation types: passive (always on), active (cycle with duration, cooldown and energy or heat cost), and toggled (modes). Phase 1 activations are mostly resolved by jobs and the encounter resolver, not by real-time minigames.

### 3B.5 Module families and what they do

| Family               | Examples                                                                                                      | Key attributes it feeds                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Reactors and power   | Fusion cores, power distribution grids, capacitors                                                            | PG output, efficiency, heat, capacitor size and recharge                              |
| Sublight engines     | Ion drives, afterburners, maneuvering thrusters                                                               | Speed, acceleration, agility, fuel burn, signature                                    |
| Hyperdrives and nav  | Hyperdrive core classes, nav computers, jump stabilizers, astromech sockets                                   | Hyperdrive class, mass limit, spool-up time, fuel per jump, route safety and accuracy |
| Shields              | Generators, boosters, hardening grids                                                                         | Shield HP, recharge, per-damage-type resistances, power draw                          |
| Armor and hull       | Plating, bulkhead reinforcements, ablative coatings, hull repair units                                        | Armor HP, resistances, mass, thermal and stealth profile                              |
| Sensors and ECM      | Sensor suites, scanner arrays, tracking suites, ECM/ECCM, signature dampeners, cloaking                       | Sensor range and resolution, detection strength, jamming, signature                   |
| Cargo and logistics  | Cargo expanders, hazard containers, cold storage, hidden compartments, fuel tanks, tow rigs                   | Cargo capacity and sub-bays, concealment strength vs. inspection scans, fuel range    |
| Industry and survey  | Survey scanners (feed 3A.4), mining/harvesting rigs, salvage cutters, tractor beams, field workshops and labs | Survey tier, extraction rate, salvage yield, field crafting stations                  |
| Hunter and boarding  | Tracking suites, restraint cells, brig modules, boarding pods, grapplers, armory                              | Tracking skill bonuses, capture capacity, boarding strength, prisoner handling        |
| Crew and support     | Medbay, passenger suites, droid sockets and stations, command and comms suites                                | Healing, passenger income, droid efficiency, fleet comms                              |
| Weapons and ordnance | Laser cannons, ion cannons, turbolaser batteries, missile and torpedo launchers, mines                        | Damage type and amount, range, tracking, heat, capacitor use, rate of fire            |

Each family is crafted by a defined discipline (see 3B.10) and uses its own slot formulas, trade-off axes and quality inheritance.

### 3B.6 Derived stats pipeline (deterministic, testable)

Final stats are computed in a fixed order so fits can be previewed exactly:

1. Base: hull values.
2. Flat module adds (armor plates, capacitors, tanks, cargo).
3. Percentage modifiers, applied per modifier group with stacking penalties.
4. Skill bonuses (pilot, engineer, hull-role and discipline skills).
5. Crew and droid effects (station coverage, droid profile bonuses).
6. Active mode profile (3B.8).
7. Temporary effects: injuries, overheating, overload, status effects.
8. Condition scaling: worn modules and hulls reduce output.

Derived stat groups: structure/armor/shield HP and recharge; resistances per damage type (kinetic, blaster/energy, ion, thermal, explosive); capacitor and energy pool; sublight speed, acceleration, agility; hyperdrive jump range, fuel per jump, spool time, route modifiers; cargo mass/volume/hazard/secure capacity; fuel range; sensor range, resolution, strength; ECM/ECCM; signature; targeting and scan speed; repair rates; crew, passenger and prisoner capacity; concealment strength; boarding strength and boarding defense; upkeep and insurance value.

The pipeline lives in /shared as pure functions with golden-file tests, so server, client preview and simulation all agree.

### 3B.7 Rigs and permanent modifications

- Rigs are permanent, hull-specific modifications installed in a limited number of rig slots (typically 2-3): lighter plating, expanded hold ribs, retuned hyperdrive coupling, shielded fuel lines, silent-running baffles, reinforced hardpoints.
- Every rig has a trade-off (for example, +cargo volume, -structure) and a calibration cost: the hull has a limited rig calibration budget, so rigs compete.
- Installing a rig destroys the rig item; removal destroys it too. Rigs are crafted (Systems Engineer and Structural disciplines) and sold on the market, a long-term investment in a hull.

### 3B.8 Modes and loadout profiles

- A ship has saved mode profiles that change which modules are active and how power and heat are distributed. Examples: Cruise (balanced), Hauling (efficient engines, max fuel economy), Silent Running (low signature, reduced sensors and speed), Survey/Salvage (power to survey rigs and tractor), Combat (power to weapons and shields), Overdrive (high speed, high heat and wear).
- Switching modes takes time (a job), and some modes cannot be changed in certain situations (mid-jump, during an encounter).
- Modes are how a single hull can serve more than one purpose without a perfect fit for every task, but a specialist fit always beats a generalist in its niche.

### 3B.9 Software and the ship computer

- The ship computer has a tier that sets software slots and CPU. Programs are crafted or earned items (targeting, nav optimization, sensor filtering, ECM routines, slicing, fuel optimization, route planning, diagnostics, transponder management).
- Programs use CPU and sometimes power; they are upgradable through R&D and can be compromised by hostile slicers (a later mechanic; the hook exists now as a compromised flag).
- Transponder and registration management: a ship has a registered identity (name, registry ID, owner, flag), which law enforcement reads. Forged transponders are an illicit software and hardware product that lowers inspection hits, with detection checks and heavy penalties if caught (2A.6).

### 3B.10 Crafting integration

| Discipline                    | Ship-related output                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| Shipwright                    | Hulls (as multi-contributor production projects), internal frames, structural bays, rig frames            |
| Starship Systems Engineer     | Reactors, hyperdrives, sublight engines, power distribution, nav computers, sensor suites, software, rigs |
| Weaponsmith                   | Ship weapons, launchers, ordnance, mines                                                                  |
| Armorsmith                    | Armor plating, hull coatings, bulkhead reinforcements                                                     |
| Electronics and Cyberneticist | ECM/ECCM, scanners, tracking suites, transponders, signature dampeners, cloaks                            |
| Structural Engineer           | Cargo expanders, containers, hidden compartments, docking and boarding hardware, fabrication bays         |
| Chemist and Medic             | Fuel, coolants, medbay supplies, repair paste                                                             |
| Droid Engineer                | Droid sockets, brains and chassis for station crews                                                       |

All module schematics use the slot, quality inheritance and experimentation rules from section 3. Hull production is a production project at a shipyard structure with contributors supplying frames, plating, reactors, engines and so on, paid out through escrow. The production planner (3.1) shows a hull's entire dependency tree.

### 3B.11 Fitting UI and workflow

- A fitting screen with a procedural SVG schematic of the hull and its slot map; modules drag and drop into slots; live resource bars (PG, CPU, thermal, mass, volume, signature, crew) and before/after stat comparison against the current fit.
- Validation with specific messages ("Short 12 CPU: swap sensor suite to Tier 1 or reduce software").
- Saved fits (loadouts), mode profiles, shareable fit strings (copy and paste text format), and a shopping list that flows straight into the production planner and market order tools ("buy missing parts").
- Simulations in the screen: fuel range, cargo profit estimate per route, inspection exposure, expected salvage rate, and (later) combat strength estimates.
- Fit templates for new players per role (starter hauler, prospector, salvager) from NPC shipyards.
- Fits can be posted as commission specs through the contract engine (2A.3): "build me this fit with these minimum stats".

### 3B.12 Refitting, hangars and maintenance

- Refitting can only occur docked at a shipyard, station or owned drydock structure. It is a timed job scaled by ship mass and the number of changes, with a service fee (credit sink). Modules removed go to the owner's inventory at that location; installing a module damages condition slightly (calibration).
- Hangars: ships dock in station or structure hangars with capacity limits and rent; a character can own several ships; a ship "in space" is exposed to risk (2A.5) while a docked ship is safe in safe-system hangars.
- Maintenance: hull and module wear, scheduled repairs at a drydock, fuel quality effects on engines and hyperdrives, and cleaning/recalibration for sensors and reactors. Maintenance is a steady income stream for crafters and a sink for owners.
- Ship registry and history: every ship has a log (owners, destroyed-and-rebuilt events, notable jobs) visible on inspection, supporting provenance and resale value.

### 3B.13 Role fits (examples the design must support)

Hauler (cargo and fuel, low signature, economy mode), smuggler (hidden compartments, signature dampers, forged transponders, speed), prospector (survey suite, harvester support, ore holds), salvager (tractor, cutters, big hold, scanners), bounty hunter (tracking suite, restraint cells, fast hyperdrive, boarding pods), pirate (boarding pods, disruptors, speed), courier (speed, small hold, stealth), yacht/diplomat (passenger suites, comms, prestige), mobile workshop (field fabricator and lab modules), medic ship (medbay and supplies), patrol corvette (armor, sensors, weapons, brig). Each should produce a visibly different, competitive fit on a suitable hull.

### 3B.14 NPC and combat readiness

- NPC ships use the same hulls, modules and derived-stat pipeline with templated fits per archetype (trader, patrol, pirate, salvager); NPC-supplied modules are tier 1-2 only, so player-crafted gear sets the ceiling.
- The encounter resolver (2A.4) consumes derived stats only (signature, sensor strength, ECM, armor/shield, agility, boarding strength, concealment, speed). Phase 1 uses a subset; ground and space combat later consume the weapon, capacitor, heat and tracking stats that already exist in the fit model, with no data model changes.

### 3B.15 Implementation notes

- Module, hull, program and rig definitions are content data (2A.9) with versions. Fitted modules are assets (2A.1) whose location is the ship's slot, so ownership, looting, salvage and wreck contents (2A.5a) automatically work for modules.
- The derived-stats pipeline is the single source of truth; the client preview imports the same code from /shared. Fit validity is checked server-side on every refit command.
- Overload, failure and heat use the seedable RNG so events are reproducible.

## 4. Disciplines and the Production-Chain Rule

### 4.1 Core rule

No single character can produce a finished high-tier item alone. Enforced by:

1. Exclusive mastery: capped skill points; elite tiers sit deep in one discipline's tree. One master discipline plus at most one or two competent secondary ones.
2. Intermediate bottlenecks: top-tier schematics require components only a different discipline can craft.
3. Facility gates: expensive structures with upkeep and ownership; access is traded.
4. Geography: certain resources, blueprints and facility bonuses exist only on specific planets, often under different factions.
5. Time: elite crafts take long timers; coordinated chains produce faster.
6. Quality inheritance (3.3).
7. Costly respec: cooldown, credit fee and retraining time.
8. Discipline-locked schematics.

Guardrails: every chain link is a viable full-time profession; mid-tier items stay accessible to small groups or solo players; a production planner UI maps a schematic's full dependency tree, shows suppliers and prices, and places orders in one click; contracts and escrow let strangers trust each other.

### 4.2 Disciplines

| Discipline                    | Makes                                                            | Notes                                                                                                                        |
| ----------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Weaponsmith                   | Blasters, rifles, heavy, melee, grenades                         | Schools: Precision, Assault, Sidearm/Concealed, Heavy Ordnance                                                               |
| Armorsmith                    | Armor, shields, environmental suits                              | Resistance profiles per damage type, weight/mobility penalties                                                               |
| Droid Engineer                | Astromech, protocol, labor and combat droids                     | Droids are persistent assets that can run jobs (harvest, haul, repair, guard); quality sets skill ceiling and learning speed |
| Shipwright                    | Hulls, engines, hyperdrives, shields, hardpoints                 | Slots and power budgets; large ships are multi-contributor projects at shipyards                                             |
| Starship Systems Engineer     | Hyperdrive/sublight tuning, sensors, nav and targeting computers | Hyperdrive tuning affects travel times                                                                                       |
| Chemist and Medic             | Medicine, stims, poisons, fuel, catalysts, explosives            | Reagent blending, potency curves; feeds nearly everything                                                                    |
| Cook and Provisioner          | Food, drink, buffs                                               | Daily demand, short shelf life                                                                                               |
| Structural Engineer           | Outposts, warehouses, factories, shops, defenses                 | Power/capacity budgets, upkeep; guild infrastructure and territory                                                           |
| Electronics and Cyberneticist | Scanners, comms, security, tracking gear, implants               | Supplies hunters, smugglers, spies                                                                                           |
| Artisan and Tailor            | Clothing, jewelry, furniture, uniforms                           | High-margin status goods                                                                                                     |

Phase 1 launch disciplines: Weaponsmith, Armorsmith, Chemist, Structural Engineer, Droid Engineer (plus refiner and component roles). Shipwright and Systems Engineer follow once the economy is stable; NPC shipyards supply starter ships initially.

## 5. NPC Background Economy

The world must function with zero players and gracefully hand over to players.

### 5.1 Principles

- NPCs use the same commands, schematics, market orders and ledger as players. Only a small data-driven script decides what they do.
- NPCs set the floor; players set the ceiling. NPCs only produce tiers 1-2, decent but never exceptional. Tier 3+, masterwork, good droids and capital ships come only from players.
- NPC buy prices form a floor for raw/mid goods; NPC sell prices cap basic goods so newcomers aren't gouged.

### 5.2 Archetypes

NPC harvesters (average spawns only), refiners and component makers (standard quality, fixed-ish prices), crafters ("Standard Issue" line), traders running caravans along price gradients, shopkeepers/vendors (starter gear, consumables, repair), consumers (population-based demand), faction apparatus (governors, officers, contract givers, enforcers, informants), NPC guilds and syndicates (e.g. Hutt jobs).

### 5.3 Handoff as players arrive

- Track slot occupancy per planet and item category (player vs NPC share of supply).
- Withdrawal: when players meet demand, NPCs reduce output and widen spreads (slow and automatic). They never vanish; a thin safety net remains.
- Re-entry: if a critical item goes unsupplied, NPC production rises after a delay.
- NPCs are reliable but boring, so players always have an edge.

### 5.4 Living world

- NPC population per planet with needs that shift with events.
- Scripted and procedural events (shortages, blockades, booms, crackdowns, convoy ambushes) surfaced in a news feed and public log.
- NPC factions run the galactic war at a slow pace; early players tip an already-moving balance.
- NPC-held offices: governors and officials with generated personalities (policy, corruption). Players replace them via elections, appointments and coups.
- Endless procedural contract board (delivery, harvesting, crafting, bounties).
- A small cast of named recurring NPCs per planet (cantina owner, smuggler, garrison commander, rival crafter). Named NPCs carry a subtle marker.

### 5.5 Technical design

- npc_actors rows (role, planet, behavior profile, budget, risk tolerance). A scheduled NPC tick runs each actor's decision script and issues normal commands.
- Scripts are small and data-driven ("if stock of X below target and price below limit, post buy order; if above Y, post sell at cost plus margin").
- NPC treasury is a ledger account: the main inflation lever.
- Admin tuning knobs live: output, quality ceiling, spreads, withdrawal thresholds.
- Zero-player simulation gate: a 30 simulated-day run with no players must show stable prices, no permanent item shortages and sane money supply before any alpha invite.

## 6. Markets and Economy Controls

- Per-planet order books (buy/sell); items exist at physical locations; moving cargo takes time (and later risk). No instant global market.
- Price history charts per item per planet.
- Sinks: listing fees, sales tax (paid to controlling faction/governor), structure upkeep, decay and repair, fuel and travel fees.
- Daily money-supply snapshot.
- Credits only; integer ledger.

## 7. Political Design

- Galactic faction conflict: per-planet influence meter per faction.
- Planetary governance: the dominant faction appoints or holds elections for a governor. Governors set taxes (within bounds), grant trade licenses, allocate contracts.
- Guilds: treasury, ranks, permissions, shared storage, outposts, production lines.
- Influence mechanics (tick-based): gain via supply deliveries, faction contracts, sabotage, local trading (small passive effect). A nightly galactic tick recalculates control, applies decay, fires events. Control grants tax revenue, regional schematics, NPC contract access.
- Supply-chain choke points (the only refinery for a key alloy, a shipyard) are strategic targets; blockades are a form of war.
- Anti-abuse: per-player daily influence caps with diminishing returns; governors recallable by guild vote or faction command; all political actions in a public event log.

## 8. Bounty Hunter Role (Phase 1, no combat required)

Hunts are about information and cat-and-mouse; combat later becomes the final step.

Loop:

1. Browse the bounty board (player-posted, faction warrants, governor law-enforcement contracts, NPC contracts): reward, last known location, heat, restrictions (e.g. alive only).
2. Gather intel: buy tips from cantina informants, read spaceport traffic logs, analyze market and travel history. Clues narrow location and route.
3. Track: timed tracking jobs per system; success depends on tracking skill, gear (scanners, beacons) and target evasion.
4. Close in: a time-limited confrontation window.
5. Resolve: skill-and-gear contest (restraints, weapon, ship vs target defenses, evasion, bodyguards). Outcomes: capture, kill, escape, hunter fled or injured. Replaced by real combat in a later phase.
6. Deliver: live target to jail or faction contact for full reward; dead pays less; "alive only" pays a premium.

Target's side: evade (move often, fake registrations, bribe port officials), counter-intel (poison informants, false tips, protection), pay off or negotiate, post a counter-bounty.

Guardrails: only "wanted" characters (crimes such as smuggling, theft, sabotage, political acts) or those with a bounty above a threshold can be hunted; rewards held in ledger-backed escrow; per-target and per-poster caps; post-capture grace period; all bounties and captures in the public log.

Progression: tracking, restraint, interrogation and underworld contacts trees; Bounty Hunters' Guild ranks, shared intel network, exclusive contracts; reputation (e.g. honoring "alive only") unlocks higher tiers. NPC outlaws with full hunt loops make the role playable before other players exist.

Synergy: electronics crafters supply scanners and binders; smugglers are prey and intel source; politicians post warrants; traders supply tips.

## 9. Other Player Roles (summary)

Prospector/harvester, salvager (wreck recovery, scrap, hull restoration; a no-capital entry role), pirate and boarder (contested-space predation under law consequences), refiner, component crafter, master crafter, trader/hauler (arbitrage, market-making, event exploitation), shopkeeper/entrepreneur (shops, warehouses, factories, hired NPC workers), politician/guild leader, smuggler (contraband runs with inspection risk rolls, black market boards), entertainer (cantina morale buffs), medic/mechanic (matter more with combat).

Typical session (10-20 min): check dashboard, make decisions, queue timers, log off, return to consequences.

## 10. Data Model (starter schema)

**Combat (13A):** combat_encounters, encounter_participants, encounter_orders, combat_rounds, damage_events, status_effects, tactics_scripts, tactics_rules, fleets, fleet_roles, formations, siege_windows, duels, kill_rights, battle_reports, replay_frames, sandbox_sessions, npc_combat_profiles.

**Ship fitting (3B):** hull_classes, hulls (content definitions with budgets and bonuses), slot_layouts, module_types (family, size, slot type, base stats, costs, requirements, stacking group), modules (assets with attribute snapshots, condition, reliability), ship_fittings (ship, slot, module), rig_types, ship_rigs, software_programs, ship_software, mode_profiles, fit_profiles (saved loadouts and shareable fit strings), ship_registrations (transponders, forged flag), hangars, refit_jobs, ship_logs, droid_stations.

**Foundations (2A):** assets (kind, type, version, owner_type/owner_id, location_type/location_id, quantity, attribute snapshot, condition), item_stat_blocks, containers, ships, contracts, contract_parties, contract_clauses, escrow_accounts, encounters and encounter_log, reputation_ledger, knowledge, notifications, chat_channels, messages, mail, laws, wanted_flags, jail_sentences, insurance_policies, injuries, plots, zones, structure_acls, skills, skill_queue, content_versions, audit_log, event_scripts, seasons, wrecks, debris_containers, body_containers, salvage_jobs, boarding_actions, loot_windows.

**Core:** accounts, characters, systems, planets, locations, jobs (type, payload, run_at, status), ledger, event_log, money_supply_snapshots.

**Resources:** resource_families, resource_types (family, quality distribution params, planet affinities, rarity), attribute_templates (per family), resource_spawns (identity, rolled attributes, per-region concentration map, lifetime, abundance), survey_results, samples, harvester_types, harvesters (instance, power, hopper), extraction_claims (licenses, taxes), perishability_curves, storage_containers, salvage_sites. Item and stack ledger entries carry an attribute snapshot (two units of Duracite are not interchangeable).

**Economy:** refining_methods, materials, components, item_types, items (stats JSONB), item_provenance, inventories, market_orders, price_history, salvage_recipes.

**Crafting:** disciplines, specializations, character_skills, skill_budget, schematics (slots, weights, output formulas; discipline_id, required_school, tier), schematic_discoveries, research_jobs, stations, tools, craft_sessions (experimentation steps/results), production_projects (multi-contributor, milestone payouts via escrow), a computed dependency_graph view for the planner UI.

**Droids and ships (later phase):** droids (persistent entity: components, stats, job log), ships, ship_components, shipyards.

**Politics:** factions, planet_influence, guilds, guild_members, offices, elections, votes.

**Bounties:** bounties (poster, target, reward escrow, terms), wanted_flags, intel_items, tracking_jobs.

**NPCs:** npc_actors, npc_behavior_profiles, npc_treasury (ledger account), slot_occupancy metrics.

**Galaxy:** ~200 systems on a hyperlane graph. Vertical slice uses 3 planets.

## 11. Milestones

NPC logic ships with each system it supports.

| #    | Goal                         | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1a  | Foundation                   | Login, accounts and characters (3 per account), SVG galaxy map, command pipeline and ledger, scheduler with logical-time catch-up and idempotent jobs, content loader with versioning, audit trail, backups, ledger-integrity and job-idempotency tests (2A.7-2A.9, 2A.17, 2A.20)                                                                                                                                                                                         |
| M1b  | Assets and travel            | Unified owner/location asset model, stacks vs unique items, stat-block schemas (weapon, armor, ship, droid, tool, structure), containers, ship model built on the fitting structure (hull definitions, slot layouts, PG/CPU/thermal/mass/volume/signature budgets, module assets in slots, deterministic derived-stats pipeline in /shared with golden tests, basic fitting screen with NPC modules), cargo travel with security ratings and fuel (2A.1, 2A.2, 3B.1-3B.6) |
| M1c  | Shared engines               | Contract and escrow engine, encounter resolver interface with stat-contest implementation, reputation ledger, knowledge layer, notification center, chat and mail basics, consequence ladder (injury, insurance, respawn), wrecks and debris with decay timers, salvage jobs, boarding and loot windows (2A.3-2A.5a, 2A.10-2A.12)                                                                                                                                         |
| M2a  | Resource foundation          | Families, attribute templates, spawn generation and rotation from content files, spawn calendar; NPC harvesters and floor prices                                                                                                                                                                                                                                                                                                                                          |
| M2b  | Surveying                    | Survey tools, SVG concentration maps, sampling, hidden deposits                                                                                                                                                                                                                                                                                                                                                                                                           |
| M2c  | Harvesting                   | Harvester types, power, hoppers, depletion, claims and extraction taxes, location-based inventory with attribute snapshots                                                                                                                                                                                                                                                                                                                                                |
| M2d  | Logistics                    | Perishability, hazardous containers, mass/volume cargo, warehouses, salvage sites                                                                                                                                                                                                                                                                                                                                                                                         |
| M3a  | Refining                     | Refining methods, byproducts, refineries; NPC refiners                                                                                                                                                                                                                                                                                                                                                                                                                    |
| M3b  | Components and assembly      | Typed slots, schematics, quality inheritance, maker's mark; NPC tier 1-2 crafters                                                                                                                                                                                                                                                                                                                                                                                         |
| M3c  | Experimentation and stations | Experimentation tiers, prototypes, stations, tools, decay and repair, salvage                                                                                                                                                                                                                                                                                                                                                                                             |
| M3d  | Discovery                    | Skill budget and disciplines, schematic discovery, R&D, provenance                                                                                                                                                                                                                                                                                                                                                                                                        |
| M4   | Market                       | Per-planet order books, fees and tax, price history; NPC traders, consumers, price floors and ceilings; commissions and escrow; production planner UI                                                                                                                                                                                                                                                                                                                     |
| M4.5 | Zero-player simulation gate  | 30 simulated days with no players: stable prices, no permanent shortages, sane money supply                                                                                                                                                                                                                                                                                                                                                                               |
| M4.6 | Onboarding                   | Starter path, no-capital roles, mentors and first-week curve validated with bot players (2A.16)                                                                                                                                                                                                                                                                                                                                                                           |
| M4.7 | Ship fitting depth           | Full slot taxonomy, heat and overload, stacking penalties, rigs, mode profiles, software and transponders, hidden compartments vs. inspection, saved and shareable fits, shopping list into planner, timed refits, hangars and maintenance; Phase 1 utility, cargo, sensor and salvage modules craftable by existing disciplines (3B)                                                                                                                                     |
| M5   | Factions and law             | Join faction (switchable with cooldown and reputation cost), influence meters, law data per planet, wanted flags, inspections, jail and fines, procedural contract board, nightly tick, seasons, NPC faction war and officials (2A.6, 2A.15)                                                                                                                                                                                                                              |
| M6   | Governance                   | Governors, taxes, laws as policy, elections, guilds with treasuries and succession, plots and zoning, inactivity and repossession rules, production projects; NPC-held offices (2A.13, 2A.14)                                                                                                                                                                                                                                                                             |
| M7   | Bounty hunting               | Bounty board, escrow, wanted flags, intel and tracking jobs, resolution contest, NPC outlaws, Hunters' Guild                                                                                                                                                                                                                                                                                                                                                              |
| M8   | Droids                       | Droid Engineer, droids as job-running assets and ship station crews                                                                                                                                                                                                                                                                                                                                                                                                       |
| M8.5 | Shipwrights and ship systems | Shipwright and Starship Systems Engineer disciplines, player-crafted reactors, engines, hyperdrives and hulls via shipyard production projects, hull restrictions and prototype/faction/exotic modules (3B.10)                                                                                                                                                                                                                                                            |
| M10  | Combat core (C1-C2)          | Damage model, Stage A auto-resolve, battle reports, radar replay, NPC pirates and patrols, tactics scripting with sandbox (13A.12)                                                                                                                                                                                                                                                                                                                                        |
| M11  | Tactical rounds (C3)         | Stage B rounds, fleet roles, formations, interdiction and escape rules                                                                                                                                                                                                                                                                                                                                                                                                    |
| M12  | Ground combat (C4)           | Grid engine, weapons and armor integration, duels, bounty capture actions                                                                                                                                                                                                                                                                                                                                                                                                 |
| M13  | Boarding and sieges (C5)     | Boarding fights, structure defenses, vulnerability windows, faction battles tied to influence                                                                                                                                                                                                                                                                                                                                                                             |
| M14  | Live battles (C6)            | Stage C tick engine, fleet commander tools, spectate mode                                                                                                                                                                                                                                                                                                                                                                                                                 |
| M9   | Alpha                        | Admin/metrics dashboard polished, invite 20-50 testers, tune NPC withdrawal                                                                                                                                                                                                                                                                                                                                                                                               |

Vertical slice target: M1-M4 on three planets (with NPCs) before any politics work.

## 12. Tooling to Build Early

- Admin and metrics dashboard: money supply, NPC treasury flows, slot occupancy, top traders, item flow, job queue health, live tuning knobs.
- Simulation harness: NPC-only and bot-player runs on a fast-forwarded clock.
- Content loader: validates and idempotently loads /content into the DB.
- Tests: ledger conservation, job idempotency, deterministic spawns and experimentation, schematic dependency graph correctness (no cycles).

## 13. Future Phases (do not build yet, do not block)

- Ground combat: turn-based tactical text combat; cover, stances, health/stamina/focus pools, queued actions. Replaces the bounty-hunt resolution contest's final step. Full design in section 13A.
- Space combat: range bands, power distribution, crew stations, scheduled fleet battles. Full design in section 13A.
- The Force: hidden sensitivity discovered via rare events, light/dark alignment, holocron quests, hunted and rare by design.
- Information warfare: scouting, intel trading, fog of war.
- Player-built ships and capital ship projects at faction/guild shipyards.

## 13A. Combat Design (Phase 2)

Combat is staged: Phase 1 ships only the stat-contest resolver (2A.4). Everything below plugs in behind that same interface and consumes data the earlier systems already produce (ship fits in 3B, crafted weapons and armor in section 3, knowledge and law in 2A). No earlier data model needs to change.

**The full text of 13A.1-13A.15 (principles, lifecycle, damage model, ship and ground combat, resolution stages and tactics scripts, presentation, detection, NPC and war systems, fairness, economy links, staged delivery C0-C6, data model, testing, risks) is kept verbatim in `docs/COMBAT.md`, which is the standalone combat handoff. If the two ever differ, update both.**

Staged delivery (13A.12): C0 Phase 1 resolver (in M1c); C1 combat core (damage model, layers, range bands, subsystem disabling, Stage A auto-resolve, reports, narrated log, SVG radar replay, NPC pirates and patrols); C2 tactics scripting; C3 tactical rounds; C4 ground combat; C5 boarding and sieges; C6 live battles. Do not start C5 or C6 until C1-C4 are balanced.

## 14. Defaults and Open Decisions

Defaults chosen (change if desired): experimentation failure loses experiment materials only; NPCs never produce tier 3+; NPC withdrawal is slow and automatic; named NPCs carry a subtle marker; droids are autonomous job-running workers; NPC shipyards supply starter ships; faction choice switchable with a cooldown and reputation cost.

Resource defaults: ~40-60 resource types across 8-9 families in Phase 1; SVG concentration maps included; raids on harvesters are NPC-only (pirates, wildlife) in Phase 1.

Foundational-system defaults (section 2A; owner may override): confirmed by owner: items carried on the person or in a ship are permanently lost on death or ship destruction unless recovered (character progress never is); destroyed ships leave salvageable wrecks and debris, and personal items are lootable on a planet or aboard a boarded ship (2A.5a), up to 3 characters per account with per-account voting, influence and training limits, and a persistent world; defaults: loot-or-destroy split of 50%, hull-only insurance, a consequence ladder of item wear, injury, cargo loss and a respawn fee, and ~12-week seasonal war resets that affect influence only (never assets or skills; owner may drop seasons entirely); fixed zone and plot placement (no free placement); real-time 1:1 clock; no direct player-versus-player raiding of assets in Phase 1 (competition happens through markets, politics, contracts and bounties).

Combat defaults (13A): decisions-first, async-capable combat; Stage A auto-resolve and tactics scripting ship before tactical rounds, and live tick battles are limited to scheduled events; skill widens rather than towers (about 2x cap); no non-consensual combat in safe systems; NPC loot is salvage-grade only.

Still open (ask the owner): none blocking. Revisit after alpha: player-versus-player raiding rules, insurance generosity, and season length.

## 15. Risks and Mitigations

- Cold start: the NPC economy and world-writing carry the early game.
- Economy balance/exploits: ledger, sinks, NPC treasury, simulation gate, admin tools from day one.
- Production-chain tedium: planner UI, escrow, every link a viable profession, accessible mid-tiers.
- Scope creep: two or three excellent systems first (crafting chain, markets, factions).
- IP risk: stay non-commercial; no official assets.

## 16. Suggested First Task for the Implementing Agent

Scaffold the monorepo and deliver M1a, then M1b and M1c in order (all specified in section 2A; do not start M2 until M1c is done). M1a:

1. TypeScript monorepo (shared, server, client, content, tools) with lint, formatting and test runner.
2. Postgres schema and migrations for accounts, characters, systems, planets, locations, jobs and the ledger.
3. Command pipeline (validate, transact, ledger entry) and a scheduler that processes jobs by run_at.
4. Content loader for a 3-planet starter galaxy.
5. Client with login, character view, SVG galaxy map and a travel action that creates a timed job and updates the UI on arrival via WebSocket.
6. Tests proving ledger conservation and job-processing idempotency across restarts.

Report back with a short summary, how to run locally, and any decisions made where this plan was ambiguous.
