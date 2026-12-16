# Lore pipeline

`content/galaxy.json` is **generated**. Do not hand-edit it; change the inputs and rebuild.

```bash
cd tools/lore
python3 fetch_wiki.py     # caches wikitext for curated systems/planets/routes into raw/ (gitignored; needs starwars.fandom.com)
python3 build_galaxy.py   # writes ../../content/galaxy.json
```

- `curated.py` — which systems/planets are in the game, which are `PLAYABLE`, and which routes to read.
- `fetch_wiki.py` / `parse.py` — fetch + parse infobox facts.
- `build_galaxy.py` — derives positions, moons, lanes. Hand-written prose (descriptions, locations of playable
  planets) lives here, not in the wiki.

## What is canon data and what is not

| Data                                             | Source                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| System membership of planets, moon relationships | wiki infoboxes (`orbited`/`moons`)                                                    |
| Region, sector, Standard Galactic Grid cell      | wiki infoboxes                                                                        |
| Hyperlane legs (`route` set)                     | consecutive stops on a named route's stop list, restricted to the systems in the game |
| **Position inside a grid cell**                  | ours — cell centre, systems sharing a cell are spread on a small ring                 |
| **Travel times**                                 | ours — grid distance × 400 s (×0.7 on the five super-hyperroutes, ×1.5 inferred)      |
| **Inferred lanes** (`inferred: true`)            | ours — the minimum links needed to keep the galaxy connected; drawn dashed            |
| Descriptions and locations                       | ours, original prose                                                                  |

Known gaps: Drall's wiki page has no infobox, so its system membership comes from the Corellian system's
well-known five worlds; Mustafar has no documented parent body so it is a standalone planet; a few wiki `class`
values were wrong (e.g. Bothawui) and are overridden in `build_galaxy.py` (`CLASS_FIX`).

## Attribution

Factual data (names, sectors, grid cells, orbit relations, route stop lists) was read from the Star Wars wiki at
starwars.fandom.com, whose text is available under CC-BY-SA 3.0. No wiki prose is reproduced. Star Wars is the
property of Lucasfilm/Disney; this is a non-commercial fan project.
