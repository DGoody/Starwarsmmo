-- M1b: unified asset/ownership/location model (2A.1) and the minimal ship model (2A.2).

ALTER TABLE systems ADD COLUMN security text NOT NULL DEFAULT 'regulated'
  CHECK (security IN ('safe', 'regulated', 'contested', 'lawless'));

-- Every asset has exactly one owner and exactly one location. Stacks merge (same type, version,
-- attribute snapshot, owner, location); unique items are one row each. Moves are commands that
-- write ledger entries; there is no other way to change owner or location.
CREATE TABLE assets (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('stack', 'unique')),
  type_id       text NOT NULL,
  type_version  integer NOT NULL,
  owner_type    text NOT NULL,
  owner_id      bigint NOT NULL,
  location_type text NOT NULL,
  location_id   bigint NOT NULL,
  quantity      bigint NOT NULL CHECK (quantity > 0),
  attrs         jsonb NOT NULL DEFAULT '{}',  -- attribute snapshot: two units of an ore are not interchangeable
  attrs_hash    text NOT NULL,
  stats         jsonb,                        -- unique items: typed stat block
  condition     integer CHECK (condition BETWEEN 0 AND 1000),
  flags         jsonb NOT NULL DEFAULT '{}',  -- e.g. {"soulbound": true}
  provenance    jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'stack' OR quantity = 1)
);
CREATE UNIQUE INDEX assets_stack_identity
  ON assets (type_id, type_version, attrs_hash, owner_type, owner_id, location_type, location_id)
  WHERE kind = 'stack';
CREATE INDEX assets_location ON assets (location_type, location_id);
CREATE INDEX assets_owner ON assets (owner_type, owner_id);

-- Mutable ship state. The ship itself is a unique asset (stats snapshot, condition, location).
CREATE TABLE ships (
  asset_id          bigint PRIMARY KEY REFERENCES assets(id),
  class_id          text NOT NULL,
  fuel              numeric(10, 2) NOT NULL CHECK (fuel >= 0),
  status            text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'traveling', 'disabled')),
  crew_character_id bigint REFERENCES characters(id),
  travel_job_id     bigint,
  insured           boolean NOT NULL DEFAULT false
);

ALTER TABLE characters ADD COLUMN active_ship_id bigint REFERENCES assets(id);
