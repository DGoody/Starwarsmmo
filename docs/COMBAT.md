# Star Wars Browser MMO: Combat Design (standalone handoff)

> Self-contained combat spec for an implementing agent. It is also section 13A of `PLAN.md`; if the two ever differ, update both. Free, non-commercial fan project, solo developer.

## Context the agent needs

- **Game:** persistent, tick-based, text/UI-driven Star Wars browser MMO (Galactic Civil War era). Economy, crafting, ships and politics come first; combat is Phase 2. No 3D, no animation, no art assets.
- **Stack:** TypeScript monorepo (`/shared`, `/server`, `/client`, `/content`, `/tools`), Node + Fastify, PostgreSQL, WebSockets, SVG/CSS UI. Server-authoritative; every state change is a command that writes to an append-only ledger; time-based actions are idempotent jobs; seedable deterministic RNG.
- **Already specified elsewhere in the plan (combat consumes these, do not redesign them):**
  - **Encounter resolver interface** `resolve(encounter) -> outcome`: participants' stats, gear, ships, condition, context (location, security rating, law, knowledge), RNG seed in; outcomes, damage and losses, state changes and a log out. Phase 1 ships a simple weighted stat-contest behind it. All combat stages below implement the same interface.
  - **Unified asset model:** every asset has one owner and one location; item types have typed **stat blocks** (weapon, armor, shield, droid, ship component, tool, consumable, structure) filled from crafting attribute snapshots.
  - **Ship fitting system:** hulls, slots, budgets (power grid, CPU, thermal, mass, volume, signature), modules with attribute snapshots, rigs, software, mode profiles, and a deterministic derived-stats pipeline in `/shared`. Combat reads **derived stats only**.
  - **Consequence ladder:** items carried on the person or in a ship are permanently lost or lootable; character progress is never lost. Destroyed ships leave salvageable wrecks and debris; disabled ships can be boarded; downed characters on planets or boarded ships can be looted within a loot window. Loss only in contested or lawless space (safe systems protect).
  - **Law and security ratings:** systems are safe, regulated, contested or lawless; law data per planet and faction; crimes create wanted flags; bounties and contracts use a generic escrow engine.
  - **Knowledge layer:** characters only see what they have learned (scans, intel); fits and positions are not public.
  - **Content versioning:** all definitions have stable IDs and versions.

## 1. Design principles

1. **The decisions are the game.** Fights are won by fitting, scouting, intel, choosing whether to engage, and setup: stances, target priorities, power modes, formations, retreat thresholds. Execution skill (twitch, APM) is never required.
2. **Short, readable and consequential.** Duels and skirmishes last under 2-5 minutes; large battles are scheduled events. Permanent item loss makes every fight matter, so combat is not a grind loop.
3. **Works with or without presence.** Every engagement can resolve with saved orders and tactics scripts. Live participation adds control but is never mandatory.
4. **No art required.** Presentation is a narrated log, a radar-style SVG replay and an analytical report that explains why the outcome happened.
5. **Counters exist for everything.** Damage types versus resistances, electronic warfare versus sensors, range control versus speed. No single fit or strategy dominates.
6. **Skill widens rather than towers.** Mastery gives options and efficiency, not unbeatable stat gaps (default cap: a maxed specialist beats an equivalent novice fit by at most ~2x in effectiveness; fitting and tactics close the rest).
7. **Deterministic and replayable.** Seeded RNG; any engagement can be re-simulated exactly from its inputs.

## 2. Shared engagement lifecycle (ships, ground and boarding)

1. **Detection:** sensors versus signature, stealth, ECM, scanning (knowledge layer). Ambushes are possible when one side detects first.
2. **Contact decision:** each side chooses engage, evade, negotiate or surrender. Evasion is a contest (speed, agility, signature, skills); some modules force engagement (interdiction).
3. **Setup:** orders, stance, formation, power mode, saved tactics script (section 5). Setup window is time-limited (default 60 seconds live, longer for scheduled battles).
4. **Resolution:** Stage A auto, Stage B tactical rounds, or Stage C live ticks (section 5), selected by encounter type and participants.
5. **Aftermath:** destroyed, disabled, escaped or surrendered outcomes feed the consequence ladder, wrecks and boarding, law, reputation, bounty hooks and the public event log. A battle report is generated for every participant.

## 3. Damage model

- **Damage types:** kinetic, blaster/energy, ion (systems disruption), thermal and explosive. Defenders have per-type resistances from shields, armor, coatings and gear.
- **Layers (ships):** shield, then armor, then structure. Shields recharge during combat; armor and structure do not (repair after). Ground uses shield (if any), armor and health.
- **Hit resolution:** accuracy/tracking versus target agility, size (signature) and range band; falloff beyond optimal range. Critical hits and misses are seeded rolls, not hidden.
- **Subsystem damage and disabling:** once structure is low, hits can disable subsystems (engines, weapons, hyperdrive, sensors, cargo systems) instead of destroying the ship. **Ion** weapons specialize in disabling. A **disabled** ship cannot flee or fight and can be boarded; a **destroyed** ship becomes a wreck.
- **Status effects:** heat buildup, ion lock, jammed sensors, suppression, stun, burning, bleeding (ground), boarding breach. All data-driven.
- **Resources per combat:** capacitor/energy, ammo and heat; consumables (medpacks, repair kits, torpedoes) are crafted and spent, creating steady demand and a sink.

## 4. Ship combat

**Range bands:** point-blank, close, medium, long, extreme. Each weapon has an optimal band and falloff. **Speed and agility decide who controls range**: faster ships choose when to close or open, so a fast kiter, a slow brawler and a long-range sniper are distinct archetypes.

**Orders each engagement (and each round in Stage B):**

- **Stance:** aggressive, balanced, defensive, evasive, disengage.
- **Power distribution** among weapons, shields, engines and sensors (pips or percentages) within the ship's capacitor and heat limits.
- **Movement:** hold, close, open, orbit (changes tracking and incoming accuracy).
- **Target priority:** nearest, weakest, highest threat, or a specific subsystem or ship.
- **Special activations:** ECM burst, overcharge (heat risk), repair cycle, tractor, interdictor, mine drop, boarding pod launch, countermeasures.
- **Escape:** hyperdrive **spool-up takes N rounds** and can be interrupted by interdiction or damage, making retreat a planned decision. A retreat threshold (e.g. flee at 25% hull) can be preset.

**Fleet roles (multi-ship):** tank/escort, striker, sniper, **electronic warfare** (jamming, sensor dampening), **support/logistics** (remote repair, shield transfer), **interdictor**, scout/spotter, boarding specialist. Role-specific module bonuses make coordinated fleets stronger than generic stacks, and every role is useful to a newer player.

**Formations** change exposure and who gets targeted (line, screen, wedge, dispersed). A **fleet commander** sets formation and doctrine; members keep individual orders within it.

**Anti-zerg:** diminishing returns on fleet-wide focused fire and per-battle participation caps; defenders get structure and system advantages in their own territory (section 9).

## 5. Resolution stages

| Stage                          | Format                                                                                                                                                                           | Use                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **A. Orders and auto-resolve** | Pre-fight orders and a **tactics script**; the server simulates the fight and produces a report and replay. No presence needed.                                                  | NPC encounters, interceptions, boardings while offline, skirmishes; first implementation |
| **B. Tactical rounds**         | Simultaneous-orders rounds (default 60 s live window, longer async windows for scheduled fights); players can edit orders each round or let their script and default orders run. | Player versus player, small fleets, contested space                                      |
| **C. Live tick battles**       | Server tick every ~10 s with order input; scheduled, announced, spectate-able.                                                                                                   | Fleet battles, sieges, planetary assaults                                                |

All three stages implement `resolve(encounter)` and use the same damage model, derived stats and aftermath handling.

**Tactics scripts (programmable combat):**

- Priority-ordered **if/then rules**: conditions on own and enemy hull/shield/armor %, range band, enemy count and type, heat, capacitor, ammo, round number, status effects; actions: set stance, redistribute power, switch target or subsystem, activate module, change range, retreat, call for help.
- Number of rule slots and available actions are gated by **ship software slots** and skills, so tactical sophistication is part of progression.
- Saved script templates, shareable text strings, and a **sandbox/training range** to test scripts against NPC dummies with full replays.
- Pure, deterministic evaluation on the server; rate and size limits so scripts cannot overload a tick; no external API access.

## 6. Ground combat

- **Format:** small tactical grid or lane layout (about 6x6 to 10x10, or 3-5 lanes with depth) rendered in SVG/CSS; **action points** per turn, cover (none, half, full), height and line of sight kept simple, 1-8 combatants per side.
- **Resources:** health, stamina and focus pools; ammo and heat for weapons.
- **Actions:** move, aim, shoot, burst, suppress, throw grenade, use medpack or stim, take cover, overwatch, use ability, breach, interact.
- **Weapon and armor stats come from crafted items** (damage, rate of fire, range bands, accuracy, heat, ammo; resistances per damage type, weight/mobility). The stat block schemas are consumed directly.
- **Roles via skills:** mercenary/assault, marksman, heavy gunner, scout, medic, slicer/tech, bounty hunter (restraint and capture actions), commander.
- **Format of play:** same simultaneous-round engine as ship Stage B, with Stage A auto-resolve for minor fights, and the same tactics-script system for individuals and squads.
- **Duels and PvP:** consent-based duels are allowed anywhere; non-consensual fights follow security rating and law.
- **Boarding fights** are a lightweight ground format on a deck/room graph; the defender's ship modules (security turrets, bulkhead doors, droid crews, brig) change the board and modify the odds. Boarders that win may loot cargo, fitted components and every character aboard within a loot window (default 5 minutes real time), limited by their own capacity; ship capture is out of scope initially.
- **Siege defense:** structures can have defensive modules and NPC garrisons that act as participants.

## 7. Presentation (no art assets)

- **Narrated battle log:** procedural, with variant text per weapon, module and event.
- **Radar replay:** SVG with markers moving between range bands, shield/armor/structure bars, simple beams and flashes via CSS; scrubbable timeline.
- **Battle report:** damage dealt and taken by type and layer, which modules failed, why a script fired, turning-point highlights, loot and salvage prospects. Reports teach players how to improve their fits and scripts.
- **Event feed and spectate mode** for large battles (delayed to avoid exposing live positions where intel matters).

## 8. Detection, stealth and intel

- Detection is a contest between **sensor strength/resolution** and **signature**, modified by ECM, coatings, mode profile (silent running) and environment.
- Scouts, probes and survey modules matter: information about enemy fits and positions gives real advantage. Fits are **not** public; observers learn what they have scanned.
- Ambushes, bait and decoys, electronic warfare and counter-intel are viable and rewarded.

## 9. NPC combat and war systems

- **NPC combatants** (pirates, patrols, wildlife, outlaws, garrisons) use the **same hulls, modules, derived stats and tactics scripts**, from archetype templates, scaled by system security rating and faction.
- **Loot and salvage from NPCs** are salvage-grade (tier 1-2, damaged), never above what players craft, so NPC combat feeds the scrap economy without replacing crafters. Anti-farm: encounter generation caps, diminishing returns on repeat spawns and cooldowns.
- **Faction war:** battles shift planetary influence. Structures and planets use **scheduled vulnerability windows** (announced, short, timezone-fair) so defenders can be present and sieges are not won by logging in at 4 a.m. Blockades, convoy escorts and planetary assaults are scheduled Stage C events.
- **Governors and guilds** fund defenses, mercenary contracts and fleets, tying combat to politics and the economy.

## 10. Fairness and anti-abuse

- **Safe systems** forbid non-consensual combat; regulated systems apply law; contested and lawless systems permit it with the consequences defined by the consequence ladder and law system.
- **Repeat-killer controls:** kill rights and bounties accrue on repeat aggressors; newbie protection zones; per-target engagement cooldowns after a loss.
- **Alt and griefing protections:** per-account limits (voting, influence, training), anti-collusion checks on friendly kills for loot or influence farming, and a fight audit trail.
- Telemetry on win rates by fit, role, script and faction feeds balance changes via versioned content.

## 11. Economy and crafting links

- Weapons, ammo, armor, shields, repair kits, medpacks, torpedoes and replacement hulls are **continuous demand** for crafters; losses are a major sink.
- Crafted quality visibly matters because every combat stat flows from component snapshots.
- Salvagers, bounty hunters, haulers and mercenary contractors form a supply chain around combat.
- The zero-player economy simulation must model expected loss rates so NPC production and prices stay stable.

## 12. Staged delivery

| #      | Goal                | Done when                                                                                                                                                                              |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C0** | Phase 1 resolver    | Stat contest behind the encounter interface (already built in the foundation milestones)                                                                                               |
| **C1** | Combat core         | Damage model, layers, range bands, derived-stat consumption, subsystem disabling, **Stage A auto-resolve**, battle reports, narrated log and SVG radar replay, NPC pirates and patrols |
| **C2** | Tactics scripting   | Rule engine, software-slot gating, templates, sharing strings, sandbox training range                                                                                                  |
| **C3** | Tactical rounds     | Stage B simultaneous-order rounds (live and async), fleet roles, formations, interdiction and escape rules                                                                             |
| **C4** | Ground combat       | Grid engine, action points, cover, weapons and armor stats, medics and abilities, duels                                                                                                |
| **C5** | Boarding and sieges | Boarding fights on room graphs, loot windows integrated, structure defenses, scheduled vulnerability windows                                                                           |
| **C6** | Live battles        | Stage C tick engine, fleet commander tools, spectate mode, large-scale battle tests                                                                                                    |

Do not start C5 or C6 until C1-C4 are balanced. In the main plan these map to milestones M10-M14.

## 13. Data model additions

`combat_encounters`, `encounter_participants`, `encounter_orders`, `combat_rounds`, `damage_events`, `status_effects`, `tactics_scripts`, `tactics_rules`, `fleets`, `fleet_roles`, `formations`, `siege_windows`, `duels`, `kill_rights`, `battle_reports`, `replay_frames`, `sandbox_sessions`, `npc_combat_profiles`.

## 14. Testing and balance tooling

- **Golden battle tests:** fixed seeds, fixed fits, expected outcomes and logs.
- **Mass-simulation harness:** thousands of bot fights across fits and scripts to detect dominant strategies and broken counters before release.
- **Replay determinism test:** re-simulating any stored encounter must reproduce the exact log.
- Admin dashboard views for win rates, loss rates and sink flows.

## 15. Risks and open decisions

- **Live presence vs. async:** defaults favor async-capable play (Stage A/B). Live Stage C is limited to scheduled events. Decide after alpha how much live play the community wants.
- **Server cost of large battles:** cap participants per battle, simplify resolution at scale, chunk ticks.
- **Script exploits and botting:** limits on script size, no external API access, audit logs.
- **Scope:** ship C1-C3 and ground C4 before sieges and live battles.

**Defaults chosen (owner may override):** decisions-first, async-capable combat; Stage A auto-resolve and tactics scripting before tactical rounds; live tick battles only for scheduled events; skill widens rather than towers (~2x cap); no non-consensual combat in safe systems; NPC loot is salvage-grade only; ship capture out of scope initially.

## 16. Suggested first task for the implementing agent (when Phase 2 begins)

Deliver **C1**: implement the damage model and Stage A auto-resolver behind the existing `resolve(encounter)` interface in `/shared`, consuming derived ship stats and weapon/armor stat blocks; generate a narrated log, a battle report and replay frames; seed NPC pirate and patrol archetypes; add golden battle tests and a minimal mass-simulation harness. Report back with how to run the tests, what balance findings the simulation produced and any decisions made where this document was ambiguous.
