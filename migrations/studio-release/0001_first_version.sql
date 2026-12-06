-- Additive, dedicated first-version ledger on the existing COMMAND_CENTER_DB.
-- Apply only after review. One permanent claim for this reserved Worker.
CREATE TABLE IF NOT EXISTS appfactory_studio_first_version (
  worker_id TEXT PRIMARY KEY NOT NULL CHECK (worker_id = '12cc1954c77c42a6abba85783de7922a'),
  operation_id TEXT NOT NULL UNIQUE,
  revision TEXT NOT NULL CHECK (length(revision) = 40 AND revision NOT GLOB '*[^0-9a-f]*'),
  archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256) = 64 AND archive_sha256 NOT GLOB '*[^0-9a-f]*'),
  config_sha256 TEXT NOT NULL CHECK (length(config_sha256) = 64 AND config_sha256 NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('running','version_uploaded','recovery_required')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  version_id TEXT,
  CHECK (
    (state = 'running' AND finished_at IS NULL AND version_id IS NULL) OR
    (state = 'version_uploaded' AND finished_at IS NOT NULL AND version_id IS NOT NULL) OR
    (state = 'recovery_required' AND finished_at IS NOT NULL AND version_id IS NULL)
  )
);
