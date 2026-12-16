> **Implementation status (not part of the plan):** M1 is done. The galaxy is the lore-accurate 46-system / 67-body
> content set with 13 playable planets (see `tools/lore/README.md`). The plan below is v2 as provided by the owner.

# Star Wars Browser MMO: Project Plan (v2, consolidated)

> Handoff document for an implementing agent. Free, non-commercial fan project. Solo developer. Inspired by Star Wars Galaxies (crafting, player economy) and EVE Online (timers, politics, consequences). Deep systems, no animations, no 3D assets.

## 0. Goal and Scope

Build a persistent, tick-based, text/UI-driven Star Wars browser MMO.

**Phase 1 focus:** economy (deep crafting and production chains), politics, NPC-simulated world, and the Bounty Hunter role. Ground combat, space combat and the Force come later and must plug into the same architecture (new command and job types) without rewrites.

**Era:** Galactic Civil War. Factions: Empire, Rebellion, Hutt Cartel, Bounty Hunters' Guild, independents.

**Non-goals for Phase 1:** real combat resolution, the Force, 3D/animation, monetization, real-time action.

**Legal:** Star Wars is Lucasfilm/Disney IP. Keep strictly free and non-commercial. No official art, logos or audio. Use original writing and procedurally generated SVG/CSS visuals.

## 1. Design Pillars

1. **Player-driven economy with a full production chain.** No single character can produce a high-tier item alone (see section 4).
2. **The world works without players.** NPCs run the same systems as players and step back as real players arrive (see section 5).
3. **Persistent, tick-based galaxy.** Travel, harvesting, refining, crafting, research and training all run on real-time timers.
4. **Emergent politics.** Factions, planetary influence, governors, taxes, guilds, supply-chain choke points as strategic targets.
5. **Roles, not classes.** Exclusive mastery; every playstyle needs others.
6. **UI is the graphics.** Maps, dashboards, a production planner, procedural SVG, strong writing.
7. **Data-driven content.** Items, resources, schematics, planets and NPC behavior live in JSON/YAML loaded into the DB. No hard-coded content.

## 2. Tech Stack

- **Language:** TypeScript everywhere.
- **Monorepo:** `/shared` (types, rules, formulas), `/server`, `/client`, `/content` (JSON/YAML), `/tools` (simulation, admin scripts).
- **Server:** Node + Fastify; WebSockets for push, REST for queries.
- **Database:** PostgreSQL only at first, including the job queue (`pg-boss` or a `jobs` table with `run_at`). Add Redis only if profiling demands it.
- **Client:** Svelte or React (pick one, stay consistent); SVG for maps and schematics. No game engine.
- **Hosting target:** a single VPS.

### Architectural Rules (non-negotiable)

- **Server-authoritative.** The client never decides outcomes.
- **Command pipeline.** Every state change is a command: validate, apply in one DB transaction, append to the **ledger**. Nothing mutates credits or items outside this path.
- **Append-only ledger** for credits and item movements. Credits are integers.
- **Jobs, not loops.** Time-based actions are rows in `jobs` processed by a scheduler. Handlers are idempotent and transactional so restarts never duplicate or lose results.
- **Deterministic, seedable RNG** for spawns, experimentation and simulation, so results are reproducible in tests.
- **NPCs use the same commands as players** (section 5). No parallel fake economy code.

## 3. Crafting System (deep, rewarding)

Crafting should be a profession players specialize in for months. Every item is unique, quality is skill-expressive, and crafters build named reputations.

### 3.1 Five-stage production chain

| Stage          | What happens                                                                                                                  | Typical actor             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Raw**        | Harvested resources with ~8 stats each                                                                                        | Harvesters                |
| **Refined**    | Refineries convert raw into materials (alloys, polymers, circuitry stock, reagents) via choosable methods                     | Refiners                  |
| **Components** | Intermediate parts (power cells, focusing crystals, actuator housings, targeting chips), each a craft with its own stat sheet | Component crafters        |
| **Assembly**   | Final item built from components plus materials                                                                               | Master crafters           |
| **Finishing**  | Tuning, mods, cosmetics, serial number, signature                                                                             | Anyone; specialists excel |

### 3.2 Resources and refining

- ~12 resource classes. Each spawn rolls ~8 attributes (Purity, Toughness, Conductivity, Malleability, Density, Reactivity, Thermal Resistance, Potency/Flavor for organics), each 1-1000.
- Spawns last 1-3 weeks per planet, then rotate. Crafters chase the best batches.
- **Refining methods are trade-offs:** smelt for purity (volume loss), cold-process to keep reactivity, blend spawns to average stats, or alloy for synergy bonuses when stat pairs are high.
- Byproducts (slag, catalysts, rare traces) feed other recipes. Efficiency and failure risk depend on facility quality, skill and method.
- **Harvesters:** timed deployed assets; yield depends on spawn concentration and harvester quality; cap per player to curb botting.

### 3.3 Schematics and slots

- Each schematic defines **typed slots** (discipline/tier requirements, weights, stat priorities) and output stat formulas. Example blaster outputs: Damage, Rate of Fire, Heat Efficiency, Range, Condition, Weight, Power Draw.
- **Trade-off axes:** raising Damage may hurt Heat Efficiency and Weight. Crafter picks a profile.
- **Quality inheritance:** final quality is capped by the weakest input component, making trusted suppliers valuable.

### 3.4 Experimentation

- After assembly, spend extra materials/time/skill to push chosen output attributes.
- Result tiers: failure, normal, good, great, amazing, critical. Skill, tools, station quality and a tunable **luck meter** (catalyst consumables) shift odds.
- Higher ambition raises the risk of degrading the item. Failure loses the experimentation materials but not the base item (default; configurable).
- **Prototypes:** build one test unit to learn a schematic's behavior before committing rare materials.
- Optional interactive step: stat-balancing sliders with live preview (no art needed).

### 3.5 Stations, tools, environment

- **Stations** (workbench, forge, fabricator, lab, refinery, shipyard) have tiers, specialties and upkeep; owned, rented or guild-run. Higher tiers raise the quality ceiling and number of experimentation attempts.
- **Tools** are crafted items that wear out.
- **Planetary location bonuses** (volcanic world for forging, clean room for electronics).
- **Assistants:** other players can add skill to a craft; guilds run production teams.

### 3.6 Discovery and recipe progression

- Skill trees per discipline. Schematics are earned or found: reverse engineering items, NPC contract rewards, ruins, faction vendors, research jobs.
- **R&D:** long timers permanently improve a schematic along a branch (lighter frame, overcharge mod).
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
- **Commissions:** clients post specs (e.g. blast resistance >= 700, weight <= 20), crafters bid, escrow protects both sides.
- Factory mass production: lower quality ceiling, high volume.
- Seasonal crafting contests and trade shows.

## 4. Disciplines and the Production-Chain Rule

### 4.1 Core rule

**No single character can produce a finished high-tier item alone.** Enforced by:

1. **Exclusive mastery:** capped skill points; elite tiers sit deep in one discipline's tree. One master discipline plus at most one or two competent secondary ones.
2. **Intermediate bottlenecks:** top-tier schematics require components only a different discipline can craft.
3. **Facility gates:** expensive structures with upkeep and ownership; access is traded.
4. **Geography:** certain resources, blueprints and facility bonuses exist only on specific planets, often under different factions.
5. **Time:** elite crafts take long timers; coordinated chains produce faster.
6. **Quality inheritance** (3.3).
7. **Costly respec:** cooldown, credit fee and retraining time.
8. **Discipline-locked schematics.**

**Guardrails:** every chain link is a viable full-time profession; mid-tier items stay accessible to small groups or solo players; a **production planner UI** maps a schematic's full dependency tree, shows suppliers and prices, and places orders in one click; contracts and escrow let strangers trust each other.

### 4.2 Disciplines

| Discipline                        | Makes                                                            | Notes                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Weaponsmith**                   | Blasters, rifles, heavy, melee, grenades                         | Schools: Precision, Assault, Sidearm/Concealed, Heavy Ordnance                                                               |
| **Armorsmith**                    | Armor, shields, environmental suits                              | Resistance profiles per damage type, weight/mobility penalties                                                               |
| **Droid Engineer**                | Astromech, protocol, labor and combat droids                     | Droids are persistent assets that can run jobs (harvest, haul, repair, guard); quality sets skill ceiling and learning speed |
| **Shipwright**                    | Hulls, engines, hyperdrives, shields, hardpoints                 | Slots and power budgets; large ships are multi-contributor projects at shipyards                                             |
| **Starship Systems Engineer**     | Hyperdrive/sublight tuning, sensors, nav and targeting computers | Hyperdrive tuning affects travel times                                                                                       |
| **Chemist and Medic**             | Medicine, stims, poisons, fuel, catalysts, explosives            | Reagent blending, potency curves; feeds nearly everything                                                                    |
| **Cook and Provisioner**          | Food, drink, buffs                                               | Daily demand, short shelf life                                                                                               |
| **Structural Engineer**           | Outposts, warehouses, factories, shops, defenses                 | Power/capacity budgets, upkeep; guild infrastructure and territory                                                           |
| **Electronics and Cyberneticist** | Scanners, comms, security, tracking gear, implants               | Supplies hunters, smugglers, spies                                                                                           |
| **Artisan and Tailor**            | Clothing, jewelry, furniture, uniforms                           | High-margin status goods                                                                                                     |

**Phase 1 launch disciplines:** Weaponsmith, Armorsmith, Chemist, Structural Engineer, Droid Engineer (plus refiner and component roles). Shipwright and Systems Engineer follow once the economy is stable; NPC shipyards supply starter ships initially.

## 5. NPC Background Economy

The world must function with zero players and gracefully hand over to players.

### 5.1 Principles

- NPCs use the **same commands, schematics, market orders and ledger** as players. Only a small data-driven script decides what they do.
- **NPCs set the floor; players set the ceiling.** NPCs only produce tiers 1-2, decent but never exceptional. Tier 3+, masterwork, good droids and capital ships come only from players.
- NPC buy prices form a floor for raw/mid goods; NPC sell prices cap basic goods so newcomers aren't gouged.

### 5.2 Archetypes

NPC harvesters (average spawns only), refiners and component makers (standard quality, fixed-ish prices), crafters ("Standard Issue" line), traders running caravans along price gradients, shopkeepers/vendors (starter gear, consumables, repair), consumers (population-based demand), faction apparatus (governors, officers, contract givers, enforcers, informants), NPC guilds and syndicates (e.g. Hutt jobs).

### 5.3 Handoff as players arrive

- Track **slot occupancy** per planet and item category (player vs NPC share of supply).
- **Withdrawal:** when players meet demand, NPCs reduce output and widen spreads (slow and automatic). They never vanish; a thin safety net remains.
- **Re-entry:** if a critical item goes unsupplied, NPC production rises after a delay.
- NPCs are reliable but boring, so players always have an edge.

### 5.4 Living world

- NPC population per planet with needs that shift with events.
- Scripted and procedural events (shortages, blockades, booms, crackdowns, convoy ambushes) surfaced in a news feed and public log.
- NPC factions run the galactic war at a slow pace; early players tip an already-moving balance.
- NPC-held offices: governors and officials with generated personalities (policy, corruption). Players replace them via elections, appointments and coups.
- Endless procedural contract board (delivery, harvesting, crafting, bounties).
- A small cast of named recurring NPCs per planet (cantina owner, smuggler, garrison commander, rival crafter). Named NPCs carry a subtle marker.

### 5.5 Technical design

- `npc_actors` rows (role, planet, behavior profile, budget, risk tolerance). A scheduled NPC tick runs each actor's decision script and issues normal commands.
- Scripts are small and data-driven ("if stock of X below target and price below limit, post buy order; if above Y, post sell at cost plus margin").
- **NPC treasury is a ledger account:** the main inflation lever.
- Admin tuning knobs live: output, quality ceiling, spreads, withdrawal thresholds.
- **Zero-player simulation gate:** a 30 simulated-day run with no players must show stable prices, no permanent item shortages and sane money supply before any alpha invite.

## 6. Markets and Economy Controls

- Per-planet order books (buy/sell); items exist at physical locations; moving cargo takes time (and later risk). No instant global market.
- Price history charts per item per planet.
- Sinks: listing fees, sales tax (paid to controlling faction/governor), structure upkeep, decay and repair, fuel and travel fees.
- Daily money-supply snapshot.
- Credits only; integer ledger.

## 7. Political Design

- **Galactic faction conflict:** per-planet influence meter per faction.
- **Planetary governance:** the dominant faction appoints or holds elections for a governor. Governors set taxes (within bounds), grant trade licenses, allocate contracts.
- **Guilds:** treasury, ranks, permissions, shared storage, outposts, production lines.

**Influence mechanics (tick-based):** gain via supply deliveries, faction contracts, sabotage, local trading (small passive effect). A nightly galactic tick recalculates control, applies decay, fires events. Control grants tax revenue, regional schematics, NPC contract access.

**Supply-chain choke points** (the only refinery for a key alloy, a shipyard) are strategic targets; blockades are a form of war.

**Anti-abuse:** per-player daily influence caps with diminishing returns; governors recallable by guild vote or faction command; all political actions in a public event log.

## 8. Bounty Hunter Role (Phase 1, no combat required)

Hunts are about information and cat-and-mouse; combat later becomes the final step.

**Loop:**

1. **Browse** the bounty board (player-posted, faction warrants, governor law-enforcement contracts, NPC contracts): reward, last known location, heat, restrictions (e.g. alive only).
2. **Gather intel:** buy tips from cantina informants, read spaceport traffic logs, analyze market and travel history. Clues narrow location and route.
3. **Track:** timed tracking jobs per system; success depends on tracking skill, gear (scanners, beacons) and target evasion.
4. **Close in:** a time-limited confrontation window.
5. **Resolve:** skill-and-gear contest (restraints, weapon, ship vs target defenses, evasion, bodyguards). Outcomes: capture, kill, escape, hunter fled or injured. Replaced by real combat in a later phase.
6. **Deliver:** live target to jail or faction contact for full reward; dead pays less; "alive only" pays a premium.

**Target's side:** evade (move often, fake registrations, bribe port officials), counter-intel (poison informants, false tips, protection), pay off or negotiate, post a counter-bounty.

**Guardrails:** only "wanted" characters (crimes such as smuggling, theft, sabotage, political acts) or those with a bounty above a threshold can be hunted; rewards held in ledger-backed escrow; per-target and per-poster caps; post-capture grace period; all bounties and captures in the public log.

**Progression:** tracking, restraint, interrogation and underworld contacts trees; Bounty Hunters' Guild ranks, shared intel network, exclusive contracts; reputation (e.g. honoring "alive only") unlocks higher tiers. NPC outlaws with full hunt loops make the role playable before other players exist.

**Synergy:** electronics crafters supply scanners and binders; smugglers are prey and intel source; politicians post warrants; traders supply tips.

## 9. Other Player Roles (summary)

Prospector/harvester, refiner, component crafter, master crafter, trader/hauler (arbitrage, market-making, event exploitation), shopkeeper/entrepreneur (shops, warehouses, factories, hired NPC workers), politician/guild leader, smuggler (contraband runs with inspection risk rolls, black market boards), entertainer (cantina morale buffs), medic/mechanic (matter more with combat).

Typical session (10-20 min): check dashboard, make decisions, queue timers, log off, return to consequences.

## 10. Data Model (starter schema)

- **Core:** `accounts`, `characters`, `systems`, `planets`, `locations`, `jobs` (type, payload, `run_at`, status), `ledger`, `event_log`, `money_supply_snapshots`.
- **Economy:** `resource_types`, `resource_spawns`, `refining_methods`, `materials`, `components`, `item_types`, `items` (stats JSONB), `item_provenance`, `inventories`, `market_orders`, `price_history`, `salvage_recipes`.
- **Crafting:** `disciplines`, `specializations`, `character_skills`, `skill_budget`, `schematics` (slots, weights, output formulas; `discipline_id`, `required_school`, `tier`), `schematic_discoveries`, `research_jobs`, `stations`, `tools`, `craft_sessions` (experimentation steps/results), `production_projects` (multi-contributor, milestone payouts via escrow), a computed `dependency_graph` view for the planner UI.
- **Droids and ships (later phase):** `droids` (persistent entity: components, stats, job log), `ships`, `ship_components`, `shipyards`.
- **Politics:** `factions`, `planet_influence`, `guilds`, `guild_members`, `offices`, `elections`, `votes`.
- **Bounties:** `bounties` (poster, target, reward escrow, terms), `wanted_flags`, `intel_items`, `tracking_jobs`.
- **NPCs:** `npc_actors`, `npc_behavior_profiles`, `npc_treasury` (ledger account), `slot_occupancy` metrics.

**Galaxy:** ~200 systems on a hyperlane graph. Vertical slice uses 3 planets.

## 11. Milestones

NPC logic ships with each system it supports.

| #        | Goal                         | Done when                                                                                                                                             |
| -------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1**   | Foundation                   | Login, character, SVG galaxy map, travel jobs with timers, command pipeline and ledger, ledger-integrity tests                                        |
| **M2**   | Resources                    | Spawn rotation, survey and harvest jobs, location-based inventory; **NPC harvesters and baseline demand**                                             |
| **M3a**  | Refining                     | Refining methods, byproducts, refineries; NPC refiners                                                                                                |
| **M3b**  | Components and assembly      | Typed slots, schematics, quality inheritance, maker's mark; NPC tier 1-2 crafters                                                                     |
| **M3c**  | Experimentation and stations | Experimentation tiers, prototypes, stations, tools, decay and repair, salvage                                                                         |
| **M3d**  | Discovery                    | Skill budget and disciplines, schematic discovery, R&D, provenance                                                                                    |
| **M4**   | Market                       | Per-planet order books, fees and tax, price history; NPC traders, consumers, price floors and ceilings; commissions and escrow; production planner UI |
| **M4.5** | Zero-player simulation gate  | 30 simulated days with no players: stable prices, no permanent shortages, sane money supply                                                           |
| **M5**   | Factions                     | Join faction, influence meters, procedural contract board, nightly tick, NPC faction war and officials                                                |
| **M6**   | Governance                   | Governors, taxes, elections, guilds with treasuries, production projects; NPC-held offices                                                            |
| **M7**   | Bounty hunting               | Bounty board, escrow, wanted flags, intel and tracking jobs, resolution contest, NPC outlaws, Hunters' Guild                                          |
| **M8**   | Droids                       | Droid Engineer, droids as job-running assets                                                                                                          |
| **M9**   | Alpha                        | Admin/metrics dashboard polished, invite 20-50 testers, tune NPC withdrawal                                                                           |

**Vertical slice target:** M1-M4 on three planets (with NPCs) before any politics work.

## 12. Tooling to Build Early

- **Admin and metrics dashboard:** money supply, NPC treasury flows, slot occupancy, top traders, item flow, job queue health, live tuning knobs.
- **Simulation harness:** NPC-only and bot-player runs on a fast-forwarded clock.
- **Content loader:** validates and idempotently loads `/content` into the DB.
- **Tests:** ledger conservation, job idempotency, deterministic spawns and experimentation, schematic dependency graph correctness (no cycles).

## 13. Future Phases (do not build yet, do not block)

1. **Ground combat:** turn-based tactical text combat; cover, stances, health/stamina/focus pools, queued actions. Replaces the bounty-hunt resolution contest's final step.
2. **Space combat:** range bands, power distribution, crew stations, scheduled fleet battles.
3. **The Force:** hidden sensitivity discovered via rare events, light/dark alignment, holocron quests, hunted and rare by design.
4. **Information warfare:** scouting, intel trading, fog of war.
5. **Player-built ships** and capital ship projects at faction/guild shipyards.

## 14. Defaults and Open Decisions

**Defaults chosen (change if desired):** experimentation failure loses experiment materials only; NPCs never produce tier 3+; NPC withdrawal is slow and automatic; named NPCs carry a subtle marker; droids are autonomous job-running workers; NPC shipyards supply starter ships; faction choice switchable at a cost (not decided; confirm with owner).

**Still open (ask the owner):** economic sabotage/raiding between players in Phase 1; permanent asset loss and its severity; whether faction choice is permanent.

## 15. Risks and Mitigations

- **Cold start:** the NPC economy and world-writing carry the early game.
- **Economy balance/exploits:** ledger, sinks, NPC treasury, simulation gate, admin tools from day one.
- **Production-chain tedium:** planner UI, escrow, every link a viable profession, accessible mid-tiers.
- **Scope creep:** two or three excellent systems first (crafting chain, markets, factions).
- **IP risk:** stay non-commercial; no official assets.

## 16. Suggested First Task for the Implementing Agent

Scaffold the monorepo and deliver **M1**:

1. TypeScript monorepo (`shared`, `server`, `client`, `content`, `tools`) with lint, formatting and test runner.
2. Postgres schema and migrations for accounts, characters, systems, planets, locations, jobs and the ledger.
3. Command pipeline (validate, transact, ledger entry) and a scheduler that processes jobs by `run_at`.
4. Content loader for a 3-planet starter galaxy.
5. Client with login, character view, SVG galaxy map and a travel action that creates a timed job and updates the UI on arrival via WebSocket.
6. Tests proving ledger conservation and job-processing idempotency across restarts.

Report back with a short summary, how to run locally, and any decisions made where this plan was ambiguous.
