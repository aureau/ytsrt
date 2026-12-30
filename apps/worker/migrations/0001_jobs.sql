-- jobs: durable transcription status (extension polls this)
CREATE TABLE jobs (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  error TEXT,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  completed_chunks INTEGER NOT NULL DEFAULT 0,
  srt_r2_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE job_chunks (
  job_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  offset_seconds REAL NOT NULL,
  duration_seconds REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  r2_key TEXT NOT NULL,
  segments_r2_key TEXT,
  error TEXT,
  PRIMARY KEY (job_id, chunk_index),
  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_job_chunks_status ON job_chunks(status);
