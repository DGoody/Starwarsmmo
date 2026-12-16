#!/usr/bin/env python3
"""Builds content/galaxy.json from the cached wiki facts in raw/ plus the curated selection.
Deterministic: same inputs -> same output. Run fetch_wiki.py first to refresh the cache."""
import json, math, re, sys
from collections import defaultdict
from parse import clean, field, infobox, link_names, first_link, grid
from curated import SYSTEMS, ROUTES, PLAYABLE, SECURITY

RAW = lambda n: json.load(open(f"raw/{n}.json"))
SYS, PL, RT = RAW("systems"), RAW("planets"), RAW("routes")
CELL_W, CELL_H = 90, 72
SUPER = {"Corellian Run","Hydian Way","Perlemian Trade Route","Rimma Trade Route","Corellian Trade Spine"}

def disp_links(s):
    """[[target|shown]] -> shown (or target)."""
    return [(m.group(2) or m.group(1)).strip() for m in re.finditer(r"\[\[([^\]|#]+)(?:\|([^\]]*))?\]\]", s)]
def region_norm(r):
    r = r.replace(" Territories","")
    return r
def slugify(s): return re.sub(r"[^a-z0-9]+","-",s.lower()).strip("-")

# --- hand-written, original descriptions & locations for the playable slice -------------
PLAYABLE_DATA = {
 "Corellia": ("Shipyard capital of the Core. Gantries crowd the orbital lanes, and half the galaxy's freighter captains claim a Corellian drydock as their birthplace.", [
   ("coronet-spaceport","spaceport","Coronet Spaceport","Busy civilian port of Coronet City; customs officers here are underpaid and overworked."),
   ("treasure-ship-row","market","Treasure Ship Row","Open-air market district where salvaged ship parts and questionable manifests change hands."),
   ("drydock-cantina","cantina","The Rusty Drydock","Welders, haulers and a house band that only knows two songs.")]),
 "Nar Shaddaa": ("The Smugglers' Moon: one endless neon-lit city stacked a hundred levels deep, in orbit of Nal Hutta. Hutt law is whatever the Hutt in the room says it is.", [
   ("nar-shaddaa-spaceport","spaceport","Nar Shaddaa Spaceport","Landing fees are negotiable. Everything else is too."),
   ("corellian-sector","market","Corellian Sector","A district of bars and brokers where information moves faster than credits."),
   ("undercity","wilds","The Undercity","Levels where the sun never reaches. Locals say not to go. Locals are lying about why.")]),
 "Tatooine": ("A dune sea at the edge of civilization, where moisture farmers and crime lords share the same sand and very little else.", [
   ("mos-eisley-spaceport","spaceport","Mos Eisley Spaceport","A hive of docking bays under a pitiless twin-sun glare. Ask no questions."),
   ("chalmuns-cantina","cantina","Chalmun's Spaceport Cantina","Cool, dim and loud. No droids past the door."),
   ("jundland-wastes","wilds","Jundland Wastes","Canyons, sandcrawlers and ancient ruins.")]),
 "Coruscant": ("The planet-wide city at the heart of the galaxy, now the seat of the Empire. Billions of lives are stacked in towers that reach from the surface-lost depths to the sunlit spires.", [
   ("galactic-city-spaceport","spaceport","Galactic City Spaceport","Imperial-run docking complex; every manifest is read twice."),
   ("outlander-club","cantina","The Outlander Club","Off-worlders and fixers drink where the lights never dim and no one gives a real name."),
   ("level-1313","wilds","Level 1313","The forgotten lower levels, where the law is a rumour and the air tastes of old machinery.")]),
 "Alderaan": ("A peaceful highland world of mountain cities and old families, famed for its culture and its quiet resistance to Imperial overreach.", [
   ("aldera-spaceport","spaceport","Aldera Spaceport","A tidy, well-run port in the capital; customs here are polite and thorough."),
   ("aldera-market","market","Aldera Market","Craftsmen and farmers sell regional goods under the watch of unusually friendly guards."),
   ("alderaan-highlands","wilds","The Highlands","Forested mountains and alpine lakes beyond the city limits.")]),
 "Kuat": ("Home of the great shipyards. Kuat Drive Yards turns out the warships of the fleet, and the whole world answers to the yard foremen.", [
   ("kuat-orbital-docks","spaceport","Kuat Orbital Docks","Enormous orbital gantries where hull plates are bolted by the kilometre."),
   ("yard-workers-canteen","cantina","The Foremen's Canteen","Shift workers trade rumours of fleet orders over bad caf.")]),
 "Ord Mantell": ("A mid-rim junction world beloved by mercenaries, smugglers and anyone who needs to disappear for a week. Law enforcement is mostly decorative.", [
   ("worlport","spaceport","Worlport","Crowded and loud, with docking bays for every kind of cargo and no kind of questions."),
   ("mantell-cantina","cantina","The Bounty Board","Contracts are pinned to the wall and settled out back."),
   ("mantell-highlands","wilds","Mantell Highlands","Rugged hills hiding more than a few pirate caches.")]),
 "Nal Hutta": ("Homeworld of the Hutts: a humid, swamp-choked world run by crime clans who hold court in lavish estates above the muck.", [
   ("nal-hutta-spaceport","spaceport","Nal Hutta Spaceport","Hutt-run docks where every fee has a second, unwritten fee behind it."),
   ("hutt-estates","market","The Clan Estates","Palaces and trading halls where favours are the only coin that matters."),
   ("nal-hutta-swamps","wilds","The Sump Swamps","Steaming bogs full of things that are happy to eat strangers.")]),
 "Kessel": ("A bleak mining world whose spice mines feed the Hutts and the Empire alike. Prison labour digs it out, and the pilots who run past the Maw are paid in danger.", [
   ("kessel-landing","spaceport","Kessel Landing","A dusty, guarded pad where cargo is counted before the pilot is."),
   ("spice-mines","mine","The Spice Mines","Deep tunnels of glitterstim, worked by labour no one admits to owning.")]),
 "Yavin 4": ("A jungle moon of the gas giant Yavin, dotted with ancient Massassi temples. Rebel cells use the ruins as a hidden base.", [
   ("massassi-landing-field","spaceport","Massassi Landing Field","A cleared strip between the temples, hidden under the canopy."),
   ("great-temple","ruins","The Great Temple","A massive stone pyramid, repurposed by the Alliance as a hangar and command centre."),
   ("yavin-jungle","wilds","The Jungle","Dense rainforest crawling with life. It's easy to get lost.")]),
 "Kashyyyk": ("The towering forest homeworld of the Wookiees, now squeezed under Imperial occupation. Great wroshyr trees hold cities in their branches.", [
   ("kachirho-platforms","spaceport","Kachirho Landing Platforms","Wooden-and-durasteel platforms hung high in the branches."),
   ("wroshyr-market","market","The Treetop Market","Wookiee craftsmen sell carved goods and weaponry far above the forest floor."),
   ("shadowlands","wilds","The Shadowlands","The dark lower forest, where the Wookiees tell their young not to wander.")]),
 "Mon Cala": ("An ocean world of floating cities and deep-sea shipyards, home to the Mon Calamari and the Quarren. The Empire has tried to bend both to its will.", [
   ("mon-cala-docks","spaceport","Mon Cala Surface Docks","Floating docks that rise and fall with the swells."),
   ("coral-quarter","market","The Coral Quarter","Shoals of traders and shipwrights work above the reef-cities.")]),
 "Geonosis": ("A red desert world of towering hive spires, long dominated by the insectoid Geonosians. The Empire has taken over their foundries and kept a watchful eye on their secrets.", [
   ("geonosis-landing-pads","spaceport","Geonosis Landing Pads","Narrow pads cut into the mesas, patrolled by both Geonosian sentries and Imperial walkers."),
   ("petranaki-arena","market","Petranaki Arena","The infamous arena, now a trading ground where traders sell to the hive and the Empire alike."),
   ("stalgasin-hive","wilds","Stalgasin Hive","Tunnels and spires of the great hive. Outsiders are tolerated, barely.")]),
}

# --- systems ------------------------------------------------------------------------------
systems, planets, name_to_slug = [], [], {}
cells = defaultdict(list)
sysinfo = {}
for slug, page, disp, pls in SYSTEMS:
    ib = infobox(SYS[page]["text"], "System")
    g = grid(field(ib, "coordinates"))
    p0 = infobox(PL[pls[0][1]]["text"], "CelestialBody")
    g = g or grid(field(p0, "coordinates"))
    assert g, f"no grid for {slug}"
    regions = disp_links(field(ib, "region")) or disp_links(field(p0, "region"))
    region = region_norm(regions[0]) if regions else None
    sectors = [x for x in (disp_links(field(p0, "sector")) + disp_links(field(ib, "sector"))) if not re.search(r"oversector|freestanding|subsector", x, re.I)]
    sector = sectors[0] if sectors else None
    if sector and not re.search(r"sector$|Reach$|Space$|Centrality$", sector): sector += " sector"
    sec = next(k for k, v in SECURITY.items() if slug in v)
    sysinfo[slug] = dict(slug=slug, name=disp, grid=g, region=region, sector=sector, security=sec)
    cells[g].append(slug)
    for k in {page.replace(" system",""), disp, *[p[0] for p in pls], *[p[1] for p in pls]}: name_to_slug[k.lower()] = slug

# Same-cell systems are spread on a small ring so nothing overlaps (position within a 1/10000-ly cell is not canon).
for g, slugs in cells.items():
    col, row = ord(g[0]) - 65, int(g.split("-")[1])
    cx, cy = col * CELL_W + CELL_W / 2, (row - 1) * CELL_H + CELL_H / 2
    for i, s in enumerate(sorted(slugs)):
        n = len(slugs)
        ang = 2 * math.pi * i / n - math.pi / 2
        r = 0 if n == 1 else 26 + 4 * n
        sysinfo[s]["x"], sysinfo[s]["y"] = round(cx + r * math.cos(ang)), round(cy + r * math.sin(ang))

# --- planets & moons ----------------------------------------------------------------------
pinfo = {}
for slug, page, disp, pls in SYSTEMS:
    for name, wpage in pls:
        ib = infobox(PL[wpage]["text"], "CelestialBody")
        cls = first_link(field(ib, "class")) or ""
        cls = re.sub(r"^\*", "", cls).split("\n")[0].strip()
        terr = [t.lower() for t in link_names(field(ib, "terrain"))][:2]
        pinfo[name] = dict(system=slug, orbited=first_link(field(ib, "orbited")), cls=cls, terrain=terr,
                           moons=[m for m in link_names(field(ib, "moons"))])
CLASS_FIX = {"Bothawui": "Terrestrial", "Mustafar": "Terrestrial", "Lefrani": "Gas giant", "Drall": "Terrestrial", "Tralus": "Terrestrial", "Selonia":"Terrestrial","Chandrila":"Terrestrial","Duro":"Terrestrial"}
names_in_sys = {s[0]: [p[0] for p in s[3]] for s in SYSTEMS}
for slug, page, disp, pls in SYSTEMS:
    for name, wpage in pls:
        i = pinfo[name]
        parent = None
        cand = i["orbited"]
        if cand:
            cand = re.sub(r"\s*\(.*\)$", "", cand)
            if cand in names_in_sys[slug] and cand != name: parent = cand
        if not parent:
            for other in names_in_sys[slug]:
                if other != name and name in pinfo[other]["moons"] and pinfo[other]["cls"] == "Gas giant": parent = other
        i["parent"] = parent
        cls = CLASS_FIX.get(name, i["cls"])
        if parent and not cls: cls = "Moon"
        i["kind"] = ", ".join([x for x in [cls.lower() if cls else "", *i["terrain"]] if x]) or "world"

for slug, page, disp, pls in SYSTEMS:
    for name, wpage in pls:
        i = pinfo[name]
        entry = dict(slug=slugify(name), system=slug, name=name, kind=i["kind"], description="")
        if i["parent"]: entry["parent"] = slugify(i["parent"])
        if name in PLAYABLE:
            entry["playable"] = True
            entry["description"], locs = PLAYABLE_DATA[name]
            entry["locations"] = [dict(slug=a, kind=b, name=c, description=d) for a, b, c, d in locs]
        planets.append(entry)

# --- hyperlanes from route stop lists ------------------------------------------------------
def stops(route):
    ib = infobox(RT[route]["text"], "TradeRoute")
    seq = []
    for f in ("otherobjects", "transitpoints"):
        seq = disp_links(field(ib, f)) or re.split(r"\s+-\s+", re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", field(ib, f)).strip())
        seq = [s.strip() for s in seq if s.strip()]
        if len(seq) > 2: break
    ep = disp_links(field(ib, "endpoints"))
    if ep and ep[0] not in seq[:1]: seq = [ep[0]] + seq
    if len(ep) > 1 and ep[-1] not in seq[-1:]: seq = seq + [ep[-1]]
    return seq
def sysof(n):
    n = re.sub(r"\s*\(.*\)$", "", n).replace(" system", "").strip().lower()
    return name_to_slug.get(n)
lanes = {}
for route in ROUTES:
    seq = [sysof(x) for x in stops(route)]
    seq = [s for s in seq if s]
    seq = [s for i, s in enumerate(seq) if i == 0 or s != seq[i - 1]]
    for a, b in zip(seq, seq[1:]):
        key = tuple(sorted((a, b)))
        if key not in lanes or (route in SUPER and lanes[key]["route"] not in SUPER): lanes[key] = dict(route=route)
def dist(a, b): return math.hypot(sysinfo[a]["x"] - sysinfo[b]["x"], sysinfo[a]["y"] - sysinfo[b]["y"]) / CELL_W
# connect any isolated pieces so the galaxy is one graph (flagged `inferred`)
def components():
    par = {s[0]: s[0] for s in SYSTEMS}
    def f(x):
        while par[x] != x: par[x] = par[par[x]]; x = par[x]
        return x
    for a, b in lanes: par[f(a)] = f(b)
    comp = defaultdict(list)
    for s in par: comp[f(s)].append(s)
    return list(comp.values())
while True:
    comps = components()
    if len(comps) == 1: break
    comps.sort(key=len)
    small = comps[0]
    best = min(((dist(a, b), a, b) for a in small for c in comps[1:] for b in c))
    lanes[tuple(sorted((best[1], best[2])))] = dict(route=None, inferred=True)
out_lanes = []
for (a, b), meta in sorted(lanes.items()):
    d = dist(a, b)
    factor = 0.7 if meta["route"] in SUPER else (1.5 if meta.get("inferred") else 1.0)
    l = dict(a=a, b=b, seconds=max(120, round(d * 400 * factor / 10) * 10))
    if meta["route"]: l["route"] = meta["route"]
    if meta.get("inferred"): l["inferred"] = True
    out_lanes.append(l)

out = dict(
    _comment="GENERATED by tools/lore/build_galaxy.py. Grid coordinates, sectors, regions, planet/moon structure and hyperlane routes are factual data from the Star Wars wiki (starwars.fandom.com, CC-BY-SA 3.0); positions within a grid cell, travel times and all descriptions are original.",
    systems=[{k: v for k, v in sysinfo[s[0]].items() if v is not None} for s in SYSTEMS],
    lanes=out_lanes, planets=planets)
json.dump(out, open("../../content/galaxy.json", "w"), indent=1, ensure_ascii=False)
print(len(out["systems"]), "systems,", len(planets), "planets,", len(out_lanes), "lanes (", sum(1 for l in out_lanes if l.get("inferred")), "inferred )")
