-- wa-engine schema (Cloudflare D1 / SQLite)
-- All timestamps are unix epoch milliseconds.

CREATE TABLE tenants (
  id            TEXT PRIMARY KEY,           -- slug, e.g. "skillvard"
  name          TEXT NOT NULL,
  brand_name    TEXT NOT NULL,              -- shown inside messages ({{tenant.brand_name}})
  api_key_hash  TEXT NOT NULL UNIQUE,       -- sha256 of the tenant API key
  webhook_url   TEXT,                       -- optional: engine POSTs status/inbound events here
  webhook_secret TEXT,                      -- HMAC secret for those POSTs
  otp_hourly_cap INTEGER NOT NULL DEFAULT 500, -- max OTPs per hour for the whole tenant
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL
);

-- Logical template name -> approved Gupshup template.
-- tenant_id = '' means global default; a tenant row with the same name overrides it.
CREATE TABLE templates (
  tenant_id     TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL,              -- e.g. "otp", "order_confirmed", "cart_abandoned"
  gupshup_template_id TEXT NOT NULL,        -- template id/uuid from Gupshup dashboard
  category      TEXT NOT NULL DEFAULT 'UTILITY', -- AUTHENTICATION | UTILITY | MARKETING
  language      TEXT NOT NULL DEFAULT 'en',
  params        TEXT NOT NULL DEFAULT '[]', -- JSON array of body placeholders, e.g. ["{{name}}","{{data.order_id}}"]
  button_params TEXT,                       -- JSON array: dynamic URL-button suffix(es), e.g. ["{{data.order_id}}"]
  media_type    TEXT,                       -- image | video | document (header media), optional
  media_url     TEXT,                       -- may contain placeholders
  description   TEXT,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE contacts (
  tenant_id        TEXT NOT NULL,
  phone            TEXT NOT NULL,           -- digits with country code, no "+"
  name             TEXT,
  attrs            TEXT NOT NULL DEFAULT '{}',
  last_outbound_at INTEGER,
  last_inbound_at  INTEGER,
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, phone)
);

-- Shared number => an opt-out applies across all tenants.
CREATE TABLE opt_outs (
  phone      TEXT PRIMARY KEY,
  reason     TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE otps (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  phone       TEXT NOT NULL,
  purpose     TEXT NOT NULL,                -- login | signup | checkout | ...
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL,
  consumed_at INTEGER,
  message_id  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_otps_lookup ON otps (tenant_id, phone, purpose, created_at);
CREATE INDEX idx_otps_tenant_time ON otps (tenant_id, created_at);

CREATE TABLE messages (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT,                     -- null for inbound we could not attribute
  phone           TEXT NOT NULL,
  direction       TEXT NOT NULL,            -- out | in
  kind            TEXT NOT NULL,            -- template | text | otp | inbound
  template_name   TEXT,
  body            TEXT,                     -- rendered params / inbound text (OTP codes are never stored)
  provider_id     TEXT,                     -- Gupshup message id
  status          TEXT NOT NULL,            -- queued | submitted | sent | delivered | read | failed | received
  error           TEXT,
  idempotency_key TEXT,
  job_id          TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_messages_idem ON messages (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_messages_provider ON messages (provider_id);
CREATE INDEX idx_messages_phone ON messages (phone, created_at);

-- Follow-up flows: an event starts a sequence of timed template sends.
CREATE TABLE flows (
  tenant_id     TEXT NOT NULL DEFAULT '',   -- '' = applies to every tenant unless the tenant defines the same name
  name          TEXT NOT NULL,              -- e.g. "cart_recovery"
  trigger_event TEXT NOT NULL,              -- e.g. "cart_abandoned"
  steps         TEXT NOT NULL,              -- JSON [{ "delay_minutes": 60, "template": "cart_abandoned_1" }, ...]
  cancel_on     TEXT NOT NULL DEFAULT '[]', -- JSON events that cancel pending steps, e.g. ["order_placed"]
  stop_on_reply INTEGER NOT NULL DEFAULT 0, -- cancel remaining steps if the user replies
  active        INTEGER NOT NULL DEFAULT 1,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE events (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  phone           TEXT NOT NULL,
  name            TEXT NOT NULL,
  ref             TEXT,                     -- your own id (order id, course id) to scope cancellation
  data            TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT,
  created_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_events_idem ON events (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Scheduled sends (flow steps and one-off scheduled messages). Processed by the cron trigger.
CREATE TABLE jobs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL,
  phone         TEXT NOT NULL,
  flow_name     TEXT,                       -- null for one-off scheduled sends
  step_index    INTEGER,
  ref           TEXT,
  template_name TEXT NOT NULL,
  data          TEXT NOT NULL DEFAULT '{}',
  run_at        INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | processing | sent | failed | cancelled | skipped
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  stop_on_reply INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_jobs_due ON jobs (status, run_at);
CREATE INDEX idx_jobs_contact ON jobs (tenant_id, phone, status);
