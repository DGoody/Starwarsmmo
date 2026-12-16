#!/usr/bin/env python3
"""Caches raw wikitext (CC-BY-SA, starwars.fandom.com) for curated systems, planets and routes into raw/."""
import json, os, sys, time, urllib.parse, urllib.request
from curated import SYSTEMS, ROUTES
API="https://starwars.fandom.com/api.php"
def fetch(titles):
    out={}
    for i in range(0,len(titles),25):
        q=urllib.parse.urlencode({"action":"query","titles":"|".join(titles[i:i+25]),"prop":"revisions","rvprop":"content","rvslots":"main","redirects":"1","format":"json"})
        d=json.load(urllib.request.urlopen(urllib.request.Request(f"{API}?{q}",headers={"User-Agent":"fan-project-content-tool"}),timeout=40))
        red={r["to"]:r["from"] for r in d["query"].get("redirects",[])}
        norm={n["to"]:n["from"] for n in d["query"].get("normalized",[])}
        for p in d["query"]["pages"].values():
            if "revisions" not in p: continue
            key=p["title"]; src=red.get(key,key); src=norm.get(src,src)
            out[src]={"title":p["title"],"text":p["revisions"][0]["slots"]["main"]["*"]}
        time.sleep(.3)
    return out
os.makedirs("raw",exist_ok=True)
sys_t=[s[1] for s in SYSTEMS]; pl_t=[p[1] for s in SYSTEMS for p in s[3]]
for name,titles in (("systems",sys_t),("planets",pl_t),("routes",ROUTES)):
    d=fetch(titles); json.dump(d,open(f"raw/{name}.json","w"),indent=0)
    print(name,len(d),"of",len(titles),"missing:",[t for t in titles if t not in d])
