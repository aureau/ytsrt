-- daily Workers AI usage counters (local estimate; UTC day matches CF free reset)
CREATE TABLE daily_usage (
  day_utc TEXT PRIMARY KEY NOT NULL,
  audio_seconds REAL NOT NULL DEFAULT 0,
  neurons REAL NOT NULL DEFAULT 0,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
