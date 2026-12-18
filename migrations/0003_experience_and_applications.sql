-- Keep the portal's experience range, salary text and apply link so jobs can be matched and applied to properly.
ALTER TABLE jobs ADD COLUMN experience_min REAL;
ALTER TABLE jobs ADD COLUMN experience_max REAL;
ALTER TABLE jobs ADD COLUMN experience_text TEXT;
ALTER TABLE jobs ADD COLUMN salary_text TEXT;
ALTER TABLE jobs ADD COLUMN apply_url TEXT;

-- Application shortlist: jobs the user selected to apply to, and whether they have applied.
CREATE TABLE IF NOT EXISTS applications (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'shortlisted' CHECK (status IN ('shortlisted','applied','skipped')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);
