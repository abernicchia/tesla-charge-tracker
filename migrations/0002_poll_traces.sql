-- Rolling trace log of every poll execution (pruned to the last 100 rows on write)
CREATE TABLE IF NOT EXISTS poll_traces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checked_at TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  token_refreshed INTEGER NOT NULL DEFAULT 0,
  vehicle_count INTEGER NOT NULL DEFAULT 0,
  polled_count INTEGER NOT NULL DEFAULT 0,
  full_events_recorded INTEGER NOT NULL DEFAULT 0,
  details_json TEXT,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_poll_traces_checked
  ON poll_traces (checked_at DESC, id DESC);
