#!/usr/bin/env python3
"""Fetches system infobox data from the Star Wars wiki (CC-BY-SA) into a raw JSON cache.
Only factual fields (region, sector, grid, member planets, route names) are kept; all prose
in /content is written independently. Usage: fetch_systems.py OUT.json"""
import json, re, sys, time, urllib.parse, urllib.request

API = "https://starwars.fandom.com/api.php"
TITLES = """Coruscant system|Corellian system|Alderaan system|Kuat system|Chandrila system|Hosnian system|Brentaal system|Duro system|Corulag system|Fondor system|Naboo system|Ryloth system|Mon Cala system|Sullust system|Bothawui system|Kashyyyk system|Mandalore system|Ord Mantell system|Dantooine system|Kessel system|Hoth system|Bespin system|Yavin system|Endor system|Dagobah system|Tatoo system|Geonosis system|Utapau system|Kamino system|Jakku system|Lothal system|Dathomir system|Felucia system|Mustafar system|Cato Neimoidia system|Taris system|Y'Toub system|Bakura system|Eriadu system|Atollon system|Scarif system|Jedha system|Ando system|Anoat system|Rodia system|Nubia system|Wayland system|Tund system|Ryloth system| Phindar system|Malastare system|Sullust system|Coruscant|Tatooine""".split("|")
seen=set(); titles=[t.strip() for t in TITLES if not (t.strip() in seen or seen.add(t.strip()))]

def get(titles):
    q = urllib.parse.urlencode({"action":"query","titles":"|".join(titles),"prop":"revisions","rvprop":"content","rvslots":"main","redirects":"1","format":"json"})
    with urllib.request.urlopen(urllib.request.Request(f"{API}?{q}", headers={"User-Agent":"fan-project-content-tool"}), timeout=30) as r:
        return json.load(r)

def field(txt, name):
    m = re.search(r"^\|%s=(.*?)(?=^\|[a-z]+=|^\}\})" % name, txt, re.S|re.M)
    return m.group(1).strip() if m else ""

def links(s):
    s = re.sub(r"<ref.*?(</ref>|/>)", "", s, flags=re.S)
    return [(len(m.group(1)), m.group(2)) for m in re.finditer(r"^(\*+)\s*\[\[([^\]|#]+)", s, re.M)]

out = {}
for i in range(0, len(titles), 20):
    d = get(titles[i:i+20])
    redir = {r["from"]: r["to"] for r in d["query"].get("redirects", [])}
    for p in d["query"]["pages"].values():
        if "revisions" not in p: out[p["title"]] = None; continue
        txt = p["revisions"][0]["slots"]["main"]["*"]
        m = re.search(r"\{\{System.*", txt, re.S)
        if not m: out[p["title"]] = {"error": "no System infobox"}; continue
        ib = m.group(0)
        out[p["title"]] = {
            "region": [n for _, n in links(field(ib, "region"))],
            "sector": [n for _, n in links(field(ib, "sector"))] or field(ib, "sector"),
            "grid": re.findall(r"\|([A-Z]-\d+)\]\]", field(ib, "coordinates")) or re.findall(r"\b([A-Z]-\d+)\b", field(ib, "coordinates")),
            "orbits": links(field(ib, "orbits")),
            "routes": [n for _, n in links(field(ib, "routes"))],
        }
    time.sleep(0.3)
json.dump(out, open(sys.argv[1], "w"), indent=1)
print(len(out), "pages;", sum(1 for v in out.values() if v and "error" not in v), "with infobox")
