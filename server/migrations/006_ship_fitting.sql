-- Ship fitting (plan 3B). A fitted module is an asset located in 'ship_slot' (id = ship asset id);
-- this table records which slot it occupies. One module per slot, one slot per module.
CREATE TABLE ship_fittings (
  ship_id   bigint NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  slot_id   text   NOT NULL,
  module_id bigint NOT NULL UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
  PRIMARY KEY (ship_id, slot_id)
);
