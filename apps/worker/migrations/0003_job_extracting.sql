-- allow extracting phase + remember source youtube url
PRAGMA foreign_keys = OFF;

CREATE TABLE jobs_new (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('extracting', 'queued', 'processing', 'completed', 'failed')
  ),
  error TEXT,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  completed_chunks INTEGER NOT NULL DEFAULT 0,
  srt_r2_key TEXT,
  source_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO jobs_new (
  id, status, error, chunk_count, completed_chunks, srt_r2_key, source_url, created_at, updated_at
)
SELECT
  id, status, error, chunk_count, completed_chunks, srt_r2_key, NULL, created_at, updated_at
FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;

CREATE INDEX idx_jobs_status ON jobs(status);

PRAGMA foreign_keys = ON;
