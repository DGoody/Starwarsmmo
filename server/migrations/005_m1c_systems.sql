-- M1c: contracts + escrow, encounters, reputation, knowledge, notifications, social, consequences,
-- wrecks/debris/salvage, wanted flags.

-- Persisted per-character events with a sequence number so clients can replay what they missed (2A.12).
CREATE TABLE player_events (
  seq          bigserial PRIMARY KEY,
  character_id bigint NOT NULL REFERENCES characters(id),
  kind         text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX player_events_char ON player_events (character_id, seq);

-- Reputation is an append-only ledger of typed, scoped deltas; standing is the sum (2A.5).
CREATE TABLE reputation_ledger (
  id           bigserial PRIMARY KEY,
  character_id bigint NOT NULL REFERENCES characters(id),
  scope_type   text NOT NULL CHECK (scope_type IN ('faction', 'planet', 'contracts', 'general')),
  scope_id     text NOT NULL,
  delta        integer NOT NULL CHECK (delta <> 0),
  reason       text NOT NULL,
  ref          jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reputation_char ON reputation_ledger (character_id, scope_type, scope_id);
CREATE TRIGGER reputation_no_update BEFORE UPDATE OR DELETE ON reputation_ledger
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();

-- What a character knows (wreck locations, later: recipes, survey data). Shareable.
CREATE TABLE knowledge (
  character_id bigint NOT NULL REFERENCES characters(id),
  kind         text NOT NULL,
  key          text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}',
  source       text NOT NULL,
  learned_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz,
  PRIMARY KEY (character_id, kind, key)
);

-- Mail, local chat, contacts/blocks, reports (2A.12).
CREATE TABLE mail (
  id                bigserial PRIMARY KEY,
  from_character_id bigint NOT NULL REFERENCES characters(id),
  to_character_id   bigint NOT NULL REFERENCES characters(id),
  subject           text NOT NULL,
  body              text NOT NULL,
  sent_at           timestamptz NOT NULL DEFAULT now(),
  read_at           timestamptz
);
CREATE INDEX mail_to ON mail (to_character_id, id DESC);
CREATE TABLE chat_messages (
  id           bigserial PRIMARY KEY,
  planet_id    integer NOT NULL REFERENCES planets(id),
  character_id bigint NOT NULL REFERENCES characters(id),
  text         text NOT NULL,
  sent_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_planet ON chat_messages (planet_id, id DESC);
CREATE TABLE social (
  character_id bigint NOT NULL REFERENCES characters(id),
  other_id     bigint NOT NULL REFERENCES characters(id),
  kind         text NOT NULL CHECK (kind IN ('contact', 'block')),
  PRIMARY KEY (character_id, other_id, kind),
  CHECK (character_id <> other_id)
);
CREATE TABLE reports (
  id          bigserial PRIMARY KEY,
  reporter_id bigint NOT NULL REFERENCES characters(id),
  target_id   bigint NOT NULL REFERENCES characters(id),
  reason      text NOT NULL,
  status      text NOT NULL DEFAULT 'open',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Contracts with credit escrow held in the ledger account escrow:contract:<id> (2A.3).
CREATE TABLE contracts (
  id               bigserial PRIMARY KEY,
  template_id      text NOT NULL,
  template_version integer NOT NULL,
  issuer_id        bigint NOT NULL REFERENCES characters(id),
  assignee_id      bigint REFERENCES characters(id),
  status           text NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open', 'accepted', 'completed', 'failed', 'cancelled', 'expired')),
  terms            jsonb NOT NULL,
  reward           bigint NOT NULL CHECK (reward > 0),
  deposit          bigint NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  expires_at       timestamptz NOT NULL,   -- open offers lapse here
  deadline_at      timestamptz,            -- accepted contracts must finish by here
  created_at       timestamptz NOT NULL DEFAULT now(),
  accepted_at      timestamptz,
  closed_at        timestamptz
);
CREATE INDEX contracts_status ON contracts (status, expires_at);

-- Every resolved encounter is logged with its seed and inputs so it can be replayed and audited (2A.4).
CREATE TABLE encounters (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,
  seed         text NOT NULL,
  character_id bigint REFERENCES characters(id),
  job_id       bigint,
  planet_id    integer REFERENCES planets(id),
  security     text NOT NULL,
  inputs       jsonb NOT NULL,
  result       jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Wrecks, debris fields, disabled hulks and bodies: containers in space/at a planet that decay (2A.7).
CREATE TABLE wrecks (
  id                    bigserial PRIMARY KEY,
  kind                  text NOT NULL CHECK (kind IN ('wreck', 'debris', 'hulk', 'body')),
  planet_id             integer NOT NULL REFERENCES planets(id),
  label                 text NOT NULL,
  source                jsonb NOT NULL DEFAULT '{}',
  priority_character_id bigint REFERENCES characters(id),
  priority_until        timestamptz,
  created_at            timestamptz NOT NULL,
  expires_at            timestamptz NOT NULL
);
CREATE INDEX wrecks_planet ON wrecks (planet_id);

CREATE TABLE salvage_ops (
  id           bigserial PRIMARY KEY,
  character_id bigint NOT NULL REFERENCES characters(id),
  wreck_id     bigint NOT NULL REFERENCES wrecks(id) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  job_id       bigint,
  state        text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'done', 'interrupted'))
);
CREATE UNIQUE INDEX salvage_one_active ON salvage_ops (character_id) WHERE state = 'active';

-- Crimes in regulated space flag a character as wanted there (hook for later law enforcement).
CREATE TABLE wanted_flags (
  id           bigserial PRIMARY KEY,
  character_id bigint NOT NULL REFERENCES characters(id),
  planet_id    integer NOT NULL REFERENCES planets(id),
  reason       text NOT NULL,
  created_at   timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL
);

ALTER TABLE characters
  ADD COLUMN injured_until timestamptz,
  ADD COLUMN respawn_job_id bigint,
  ADD COLUMN last_insurance_payout timestamptz;
ALTER TABLE ships ADD COLUMN insured_at timestamptz;
