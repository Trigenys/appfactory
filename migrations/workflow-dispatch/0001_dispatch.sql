-- One durable claim per approved capability; no automatic expiry or retry.
CREATE TABLE IF NOT EXISTS appfactory_workflow_dispatch (
  contract_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','dispatched','recovery_required')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  run_id INTEGER CHECK(run_id IS NULL OR run_id > 0),
  CHECK((state='dispatched' AND run_id IS NOT NULL) OR (state!='dispatched' AND run_id IS NULL))
);
