-- M1a gaps (plan 2A.7-2A.9, 2A.17, 2A.20): multi-character accounts, job priority/unique keys,
-- content versioning, audit IP hashes, alerts.

-- Up to 3 characters per account (enforced by the command; DB just allows many).
ALTER TABLE characters DROP CONSTRAINT characters_account_id_key;
CREATE INDEX characters_account_idx ON characters (account_id);
ALTER TABLE characters ADD COLUMN home_planet_id integer REFERENCES planets(id);
UPDATE characters SET home_planet_id = COALESCE(planet_id, travel_from_planet);
-- Later milestones add statuses (adrift, downed); location rules are enforced by commands.
ALTER TABLE characters DROP CONSTRAINT characters_check;
ALTER TABLE characters DROP CONSTRAINT characters_status_check;
ALTER TABLE characters ADD CONSTRAINT characters_status_check
  CHECK (status IN ('idle', 'traveling', 'adrift', 'downed'));

-- Jobs: ordering priority, idempotent scheduling key, owning account for rate limits.
ALTER TABLE jobs ADD COLUMN priority integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN unique_key text;
ALTER TABLE jobs ADD COLUMN account_id bigint;
CREATE UNIQUE INDEX jobs_unique_key ON jobs (unique_key) WHERE unique_key IS NOT NULL;
DROP INDEX jobs_due;
CREATE INDEX jobs_due ON jobs (run_at, priority DESC, id) WHERE status = 'pending';

-- Audit trail: who (hashed IP), what, with which parameters.
ALTER TABLE command_log ADD COLUMN ip_hash text;

-- Versioned content definitions. Instances store the version they were created under.
CREATE TABLE content_versions (
  kind       text NOT NULL,
  id         text NOT NULL,
  version    integer NOT NULL,
  hash       text NOT NULL,
  data       jsonb NOT NULL,
  retired    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id, version)
);

-- Operational alerts (ledger drift, etc.).
CREATE TABLE system_alerts (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL,
  detail     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Public/world event feed (2A.12). visible_at lets locations lag so they are not trivially exposed.
CREATE TABLE event_log (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL,
  text       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  visible_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_log_visible ON event_log (visible_at DESC);
