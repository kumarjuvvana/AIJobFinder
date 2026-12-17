-- AIJobFinder Cloudflare D1 schema (SQLite)
CREATE TABLE IF NOT EXISTS job_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  job_titles TEXT NOT NULL DEFAULT '["Senior .NET Developer","Full Stack Developer","Technical Lead"]',
  skills TEXT NOT NULL DEFAULT '[".NET","C#","ASP.NET Core","Angular","Node.js","SQL Server","Microservices"]',
  locations TEXT NOT NULL DEFAULT '["Hyderabad","Vijayawada","Bengaluru","Chennai"]',
  work_modes TEXT NOT NULL DEFAULT '["remote","hybrid","onsite"]',
  experience_years REAL NOT NULL DEFAULT 18,
  min_match_score REAL NOT NULL DEFAULT 75,
  schedule TEXT NOT NULL DEFAULT 'manual' CHECK (schedule IN ('daily','manual')),
  salary_min REAL,
  salary_max REAL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO job_preferences (id) VALUES (1);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  company TEXT,
  location TEXT,
  work_mode TEXT,
  description TEXT,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL UNIQUE,
  published_at TEXT,
  skills TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_jobs_published ON jobs(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_name);

CREATE TABLE IF NOT EXISTS job_matches (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  matched_skills TEXT NOT NULL DEFAULT '[]',
  missing_skills TEXT NOT NULL DEFAULT '[]',
  recommendation TEXT NOT NULL DEFAULT 'review',
  evaluated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_matches_score ON job_matches(score DESC);

CREATE TABLE IF NOT EXISTS discovery_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  source_count INTEGER NOT NULL DEFAULT 0,
  fetched_count INTEGER NOT NULL DEFAULT 0,
  saved_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT NOT NULL DEFAULT '[]'
);
