-- Apply explicitly to the existing AppFactory D1 binding before enabling a route.
-- No credential plaintext or provider response is stored in this table.
CREATE TABLE IF NOT EXISTS appfactory_interservice_preparation (
  contract_id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('running', 'prepared', 'recovery_required')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  token_id TEXT,
  CHECK (
    (state = 'running' AND finished_at IS NULL AND token_id IS NULL) OR
    (state = 'prepared' AND finished_at IS NOT NULL AND token_id IS NOT NULL) OR
    (state = 'recovery_required' AND finished_at IS NOT NULL AND token_id IS NULL)
  )
);
