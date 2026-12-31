-- Tesla Charge Tracker schema for Cloudflare D1 (SQLite)

-- Single-row table holding encrypted Tesla OAuth tokens (updated on every rotation)
CREATE TABLE IF NOT EXISTS oauth_tokens (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT NOT NULL,
  token_type TEXT NOT NULL DEFAULT 'Bearer',
  scope TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- Short-lived single-use OAuth CSRF state tokens
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Latest known state per vehicle (used for edge-triggered 100% detection)
CREATE TABLE IF NOT EXISTS vehicle_state (
  vin TEXT PRIMARY KEY,
  display_name TEXT,
  last_vehicle_state TEXT,
  battery_level INTEGER,
  battery_range REAL,
  charging_state TEXT,
  charge_limit_soc INTEGER,
  charger_power REAL,
  is_at_full INTEGER NOT NULL DEFAULT 0,
  last_sample_at TEXT,
  last_checked_at TEXT NOT NULL,
  last_error TEXT
);

-- Permanent log of every time a vehicle reached 100% charge
CREATE TABLE IF NOT EXISTS full_charge_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vin TEXT NOT NULL,
  display_name TEXT,
  reached_at TEXT NOT NULL,
  vehicle_timestamp_ms INTEGER,
  battery_level INTEGER NOT NULL,
  battery_range REAL,
  charging_state TEXT,
  charge_limit_soc INTEGER,
  charger_power REAL,
  source TEXT NOT NULL DEFAULT 'cron',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_full_charge_events_vin_reached
  ON full_charge_events (vin, reached_at DESC);

CREATE INDEX IF NOT EXISTS idx_full_charge_events_reached
  ON full_charge_events (reached_at DESC);

-- Optional lightweight history of charge readings while online (for trend inspection)
CREATE TABLE IF NOT EXISTS charge_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vin TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  vehicle_timestamp_ms INTEGER,
  battery_level INTEGER NOT NULL,
  battery_range REAL,
  charging_state TEXT,
  charge_limit_soc INTEGER,
  charger_power REAL
);

CREATE INDEX IF NOT EXISTS idx_charge_samples_vin_sampled
  ON charge_samples (vin, sampled_at DESC);
