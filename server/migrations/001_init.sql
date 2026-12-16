-- M1 foundation schema.

CREATE TABLE accounts (
  id            bigserial PRIMARY KEY,
  username      text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_username_lower ON accounts (lower(username));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- Static galaxy (loaded from /content, keyed by slug).
CREATE TABLE systems (
  id     serial PRIMARY KEY,
  slug   text NOT NULL UNIQUE,
  name   text NOT NULL,
  x      integer NOT NULL,
  y      integer NOT NULL,
  sector text NOT NULL
);

CREATE TABLE hyperlanes (
  id             serial PRIMARY KEY,
  system_a       integer NOT NULL REFERENCES systems(id),
  system_b       integer NOT NULL REFERENCES systems(id),
  travel_seconds integer NOT NULL CHECK (travel_seconds > 0),
  CHECK (system_a < system_b),
  UNIQUE (system_a, system_b)
);

CREATE TABLE planets (
  id          serial PRIMARY KEY,
  slug        text NOT NULL UNIQUE,
  system_id   integer NOT NULL REFERENCES systems(id),
  name        text NOT NULL,
  kind        text NOT NULL,
  description text NOT NULL DEFAULT ''
);

CREATE TABLE locations (
  id          serial PRIMARY KEY,
  planet_id   integer NOT NULL REFERENCES planets(id),
  slug        text NOT NULL,
  kind        text NOT NULL,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  UNIQUE (planet_id, slug)
);

CREATE TABLE characters (
  id                  bigserial PRIMARY KEY,
  account_id          bigint NOT NULL UNIQUE REFERENCES accounts(id),
  name                text NOT NULL,
  -- Cached balance; the ledger is the source of truth (verified by tests/tools).
  credits             bigint NOT NULL DEFAULT 0 CHECK (credits >= 0),
  planet_id           integer REFERENCES planets(id),     -- NULL while in transit
  location_id         integer REFERENCES locations(id),
  status              text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'traveling')),
  travel_from_planet  integer REFERENCES planets(id),
  travel_to_planet    integer REFERENCES planets(id),
  travel_started_at   timestamptz,
  travel_arrives_at   timestamptz,
  travel_path         jsonb,
  travel_job_id       bigint,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'idle' AND planet_id IS NOT NULL) OR (status = 'traveling' AND planet_id IS NULL))
);
CREATE UNIQUE INDEX characters_name_lower ON characters (lower(name));

-- Jobs: time-based actions. A job is processed inside one transaction together with its
-- effects, so it is either fully applied and marked done, or untouched.
CREATE TABLE jobs (
  id         bigserial PRIMARY KEY,
  type       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  run_at     timestamptz NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  attempts   integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at    timestamptz
);
CREATE INDEX jobs_due ON jobs (run_at) WHERE status = 'pending';

-- Audit trail of every accepted command.
CREATE TABLE command_log (
  id           bigserial PRIMARY KEY,
  character_id bigint,
  account_id   bigint,
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Append-only double-entry ledger. Accounts are 'char:<id>' or 'sys:<name>'.
-- Every asset ('credits' or 'item:<type>') balances to zero within each tx.
CREATE TABLE ledger (
  id         bigserial PRIMARY KEY,
  tx_id      uuid NOT NULL,
  account    text NOT NULL,
  asset      text NOT NULL,
  delta      bigint NOT NULL CHECK (delta <> 0),
  reason     text NOT NULL,
  ref        jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_account ON ledger (account, asset);
CREATE INDEX ledger_tx ON ledger (tx_id);

CREATE FUNCTION ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger is append-only';
END $$;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_immutable();

-- Conservation enforced by the database itself: at commit, each (tx, asset) sums to zero.
CREATE FUNCTION ledger_check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total bigint;
BEGIN
  SELECT COALESCE(SUM(delta), 0) INTO total FROM ledger WHERE tx_id = NEW.tx_id AND asset = NEW.asset;
  IF total <> 0 THEN
    RAISE EXCEPTION 'ledger tx % asset % is unbalanced by %', NEW.tx_id, NEW.asset, total;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_balanced();
