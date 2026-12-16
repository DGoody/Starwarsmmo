-- Lore-accurate galaxy: regions/sectors/grid on systems, moon relationships and a playable
-- flag on planets, named routes on hyperlanes.
ALTER TABLE systems ALTER COLUMN sector DROP NOT NULL;
ALTER TABLE systems ADD COLUMN region text;
ALTER TABLE systems ADD COLUMN grid text;

ALTER TABLE hyperlanes ADD COLUMN route text;
ALTER TABLE hyperlanes ADD COLUMN inferred boolean NOT NULL DEFAULT false;

ALTER TABLE planets ADD COLUMN parent_planet_id integer REFERENCES planets(id);
ALTER TABLE planets ADD COLUMN playable boolean NOT NULL DEFAULT false;
-- Planets that already have locations were the original playable slice.
UPDATE planets SET playable = true WHERE id IN (SELECT DISTINCT planet_id FROM locations);
