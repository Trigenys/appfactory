-- Apply explicitly to the existing AppFactory D1 binding before setting HOST_SECRETS_ENABLED.
-- No secret value is stored: `sealed` is an age ciphertext only the recipient hosts can open.
CREATE TABLE IF NOT EXISTS appfactory_host_secret_versions (
  secret_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  state TEXT NOT NULL CHECK (state IN ('issuing', 'active', 'retired', 'revoked')),
  claimed_at INTEGER NOT NULL,
  activated_at INTEGER,
  expires_at INTEGER,
  fingerprint TEXT,
  recipients TEXT,
  sealed TEXT,
  PRIMARY KEY (secret_id, version)
);

CREATE TABLE IF NOT EXISTS appfactory_host_secret_acks (
  secret_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  host_id TEXT NOT NULL,
  acked_at INTEGER NOT NULL,
  PRIMARY KEY (secret_id, version, host_id)
);

CREATE TABLE IF NOT EXISTS appfactory_host_secret_revocations (
  kind TEXT NOT NULL CHECK (kind IN ('secret', 'host')),
  subject TEXT NOT NULL,
  revoked_at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  PRIMARY KEY (kind, subject)
);

-- Last accepted request timestamp per host key: the replay barrier.
CREATE TABLE IF NOT EXISTS appfactory_host_secret_clients (
  host_key TEXT PRIMARY KEY NOT NULL,
  last_ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS appfactory_host_secret_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  secret_id TEXT,
  version INTEGER,
  host_id TEXT,
  fingerprint TEXT
);
