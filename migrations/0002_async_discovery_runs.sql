-- Asynchronous discovery: a run is started, then polled until the portal provider finishes.
ALTER TABLE discovery_runs ADD COLUMN status TEXT NOT NULL DEFAULT 'completed';
ALTER TABLE discovery_runs ADD COLUMN provider_run_id TEXT;
ALTER TABLE discovery_runs ADD COLUMN provider_dataset_id TEXT;
ALTER TABLE discovery_runs ADD COLUMN selected_sources TEXT NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company);
