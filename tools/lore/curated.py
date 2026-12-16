"""Curated selection: which systems/planets are in the game. Facts (grid, sector, class,
moon relationships, routes) are verified against the wiki cache by build_galaxy.py."""

# slug, wiki system page, display name, [(planet name, wiki page or None)]
SYSTEMS = [
 ("coruscant","Coruscant system","Coruscant",[("Coruscant","Coruscant")]),
 ("corellia","Corellian system","Corellian",[("Corellia","Corellia"),("Talus","Talus"),("Tralus","Tralus"),("Selonia","Selonia"),("Drall","Drall")]),
 ("alderaan","Alderaan system","Alderaan",[("Alderaan","Alderaan")]),
 ("kuat","Kuat system","Kuat",[("Kuat","Kuat")]),
 ("chandrila","Chandrila system","Chandrila",[("Chandrila","Chandrila")]),
 ("brentaal","Brentaal system","Brentaal",[("Brentaal IV","Brentaal IV")]),
 ("corulag","Corulag system","Corulag",[("Corulag","Corulag")]),
 ("hosnian","Hosnian system","Hosnian",[("Hosnian Prime","Hosnian Prime")]),
 ("duro","Duro system","Duro",[("Duro","Duro")]),
 ("fondor","Fondor system","Fondor",[("Fondor","Fondor")]),
 ("naboo","Naboo system","Naboo",[("Naboo","Naboo"),("Rori","Rori"),("Ohma-D'un","Ohma-D'un"),("Veruna","Veruna")]),
 ("ryloth","Ryloth system","Ryloth",[("Ryloth","Ryloth")]),
 ("mon-cala","Mon Calamari system","Mon Calamari",[("Mon Cala","Mon Cala")]),
 ("sullust","Sullust system","Sullust",[("Sullust","Sullust")]),
 ("bothawui","Bothawui system","Bothawui",[("Bothawui","Bothawui")]),
 ("kashyyyk","Kashyyyk system","Kashyyyk",[("Kashyyyk","Kashyyyk"),("Trandosha","Trandosha"),("Wasskah","Wasskah")]),
 ("mandalore","Mandalore system","Mandalore",[("Mandalore","Mandalore"),("Concordia","Concordia"),("Kalevala","Kalevala")]),
 ("bright-jewel","Bright Jewel system","Bright Jewel",[("Ord Mantell","Ord Mantell"),("Quantxi","Quantxi")]),
 ("dantooine","Dantooine system","Dantooine",[("Dantooine","Dantooine")]),
 ("kessel","Kessel system","Kessel",[("Kessel","Kessel"),("Senna","Senna")]),
 ("hoth","Hoth system","Hoth",[("Hoth","Hoth")]),
 ("bespin","Bespin system","Bespin",[("Bespin","Bespin")]),
 ("anoat","Anoat system","Anoat",[("Anoat","Anoat"),("Pujool","Pujool")]),
 ("yavin","Yavin system","Yavin",[("Yavin Prime","Yavin Prime"),("Yavin 4","Yavin 4"),("Yavin 8","Yavin 8"),("Yavin 13","Yavin 13")]),
 ("endor","Endor system","Endor",[("Endor","Endor (planet)"),("Forest Moon of Endor","Forest Moon of Endor")]),
 ("dagobah","Dagobah system","Dagobah",[("Dagobah","Dagobah")]),
 ("tatoo","Tatoo system","Tatoo",[("Tatooine","Tatooine")]),
 ("geonosis","Geonosis system","Geonosis",[("Geonosis","Geonosis")]),
 ("utapau","Utapau system","Utapau",[("Utapau","Utapau")]),
 ("jakku","Jakku system","Jakku",[("Jakku","Jakku")]),
 ("lothal","Lothal system","Lothal",[("Lothal","Lothal")]),
 ("dathomir","Dathomir system","Dathomir",[("Dathomir","Dathomir")]),
 ("felucia","Felucia system","Felucia",[("Felucia","Felucia")]),
 ("atravis","Mustafar system","Atravis",[("Jestefad","Jestefad"),("Mustafar","Mustafar"),("Lefrani","Lefrani")]),
 ("cato-neimoidia","Cato Neimoidia system","Cato Neimoidia",[("Cato Neimoidia","Cato Neimoidia")]),
 ("taris","Taris system","Taris",[("Taris","Taris")]),
 ("wayland","Wayland system","Wayland",[("Wayland","Wayland")]),
 ("ytoub","Y'Toub system","Y'Toub",[("Nal Hutta","Nal Hutta"),("Nar Shaddaa","Nar Shaddaa")]),
 ("bakura","Bakura system","Bakura",[("Bakura","Bakura")]),
 ("eriadu","Eriadu system","Eriadu",[("Eriadu","Eriadu")]),
 ("atollon","Atollon system","Atollon",[("Atollon","Atollon")]),
 ("scarif","Scarif system","Scarif",[("Scarif","Scarif")]),
 ("jedha","Jedha system","Jedha",[("Jedha","Jedha")]),
 ("ando","Ando system","Ando",[("Ando","Ando")]),
 ("malastare","Malastare system","Malastare",[("Malastare","Malastare")]),
 ("tund","Tund system","Tund",[("Tund","Tund")]),
]

ROUTES = ["Corellian Run","Hydian Way","Perlemian Trade Route","Rimma Trade Route","Corellian Trade Spine",
 "Triellus Trade Route","Mumble's Turnaround","Metellos Trade Route","Namadii Corridor","Nexus Route",
 "Shag Pabol","Ootmian Pabol","Pabol Hutta","Celanon Spur","Entralla Route","Bothan Run","Great Kashyyyk Branch",
 "Durkteel Loop","Randon Run","Sanctuary Pipeline","Bakura Trace","Ovise Reach","Enarc Run","Old Trade Federation Route",
 "Death Wind Corridor","Incisor Sidestep","Burke's Trailing","Commenor Run","Herglic Alley","Braxant Run","Salin Corridor",
 "Biox Detour","Bothawui–Druckenwell hyperlane","Fedalle–Kuat hyperlane","Gerrenthum–Eriadu hyperlane","Ison Trade Corridor","Junction-Tierell Loop","Kaaga Run","Karfeddion–Eriadu hyperlane","Kessel Run","Koros Trunk Line","Lipsec Run","Manda Merchant Route","Manda–Mon Gazza hyperlane","Myto's Arrow","Nightroad","Overic Griplink","Pinooran Spur","Quellor Run","Sanity Skip","Secret Phoenix Cell route","Shapani Bypass","Shipwrights' Trace","Stassia Alley","The Crystal Passage","Tosste Spur","Veragi Trade Route","Yavin Bypass"]

PLAYABLE = {"Corellia","Nar Shaddaa","Tatooine","Coruscant","Alderaan","Kuat","Ord Mantell","Nal Hutta","Kessel","Yavin 4","Kashyyyk","Mon Cala","Geonosis"}

# Security rating per system: safe (nothing can be lost), regulated (law enforces), contested, lawless.
# Our design assignment (not canon): Imperial core worlds are safe; frontier/Hutt/outlaw space is not.
SECURITY = {
 "safe": ["coruscant","alderaan","chandrila","brentaal","corulag","kuat","hosnian","duro","corellia","naboo"],
 "regulated": ["fondor","bothawui","sullust","eriadu","ando","malastare","cato-neimoidia","bespin","anoat","mon-cala","kashyyyk","lothal","ryloth"],
 "contested": ["yavin","hoth","endor","mandalore","utapau","felucia","bakura","atollon","dantooine","jedha","scarif","geonosis","bright-jewel","tund"],
 "lawless": ["ytoub","kessel","tatoo","dathomir","atravis","taris","wayland","dagobah","jakku"],
}
