-- Jobs the user deleted. Discovery skips these so a deleted job does not come back on the next search.
CREATE TABLE IF NOT EXISTS dismissed_jobs (
  source_url TEXT PRIMARY KEY,
  dismissed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
