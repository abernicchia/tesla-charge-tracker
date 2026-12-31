import { POLL_TRACE_RETENTION_LIMIT } from "./config.ts";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import type {
  ChargeSampleRow,
  DecryptedTokens,
  FullChargeEventRow,
  PollSummary,
  PollTraceRow,
  VehicleStateRow,
} from "./types.ts";

interface OAuthTokenDbRow {
  access_token_enc: string;
  refresh_token_enc: string;
  token_type: string;
  scope: string;
  expires_at: number;
  updated_at: string;
}

export async function saveOAuthTokens(
  db: D1Database,
  encryptionKey: string,
  tokens: {
    accessToken: string;
    refreshToken: string;
    tokenType: string;
    scope: string;
    expiresAt: number;
  },
  nowIso: string = new Date().toISOString(),
): Promise<void> {
  const [accessTokenEnc, refreshTokenEnc] = await Promise.all([
    encryptSecret(tokens.accessToken, encryptionKey),
    encryptSecret(tokens.refreshToken, encryptionKey),
  ]);

  await db
    .prepare(
      `INSERT INTO oauth_tokens (id, access_token_enc, refresh_token_enc, token_type, scope, expires_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         access_token_enc = excluded.access_token_enc,
         refresh_token_enc = excluded.refresh_token_enc,
         token_type = excluded.token_type,
         scope = excluded.scope,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    )
    .bind(accessTokenEnc, refreshTokenEnc, tokens.tokenType, tokens.scope, tokens.expiresAt, nowIso)
    .run();
}

export async function getOAuthTokens(
  db: D1Database,
  encryptionKey: string,
): Promise<DecryptedTokens | null> {
  const row = await db
    .prepare(
      `SELECT access_token_enc, refresh_token_enc, token_type, scope, expires_at, updated_at
       FROM oauth_tokens
       WHERE id = 1`,
    )
    .first<OAuthTokenDbRow>();

  if (!row) {
    return null;
  }

  const [accessToken, refreshToken] = await Promise.all([
    decryptSecret(row.access_token_enc, encryptionKey),
    decryptSecret(row.refresh_token_enc, encryptionKey),
  ]);

  return {
    accessToken,
    refreshToken,
    tokenType: row.token_type,
    scope: row.scope,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

export async function getOAuthTokenMetadata(
  db: D1Database,
): Promise<{ connected: boolean; expiresAt: number | null; scope: string | null; updatedAt: string | null }> {
  const row = await db
    .prepare(`SELECT expires_at, scope, updated_at FROM oauth_tokens WHERE id = 1`)
    .first<{ expires_at: number; scope: string; updated_at: string }>();

  if (!row) {
    return { connected: false, expiresAt: null, scope: null, updatedAt: null };
  }
  return {
    connected: true,
    expiresAt: row.expires_at,
    scope: row.scope,
    updatedAt: row.updated_at,
  };
}

export async function createOAuthState(
  db: D1Database,
  state: string,
  nowMs: number,
  ttlMs: number,
): Promise<void> {
  const expiresAt = nowMs + ttlMs;
  await db.batch([
    db.prepare(`DELETE FROM oauth_states WHERE expires_at < ?`).bind(nowMs),
    db
      .prepare(`INSERT INTO oauth_states (state, created_at, expires_at) VALUES (?, ?, ?)`)
      .bind(state, nowMs, expiresAt),
  ]);
}

/**
 * Atomically consumes a single-use OAuth state token and returns true if it was valid and unexpired.
 */
export async function consumeOAuthState(
  db: D1Database,
  state: string,
  nowMs: number,
): Promise<boolean> {
  const deleted = await db
    .prepare(`DELETE FROM oauth_states WHERE state = ? AND expires_at >= ? RETURNING state`)
    .bind(state, nowMs)
    .first<{ state: string }>();
  return deleted !== null;
}

export async function getVehicleState(
  db: D1Database,
  vin: string,
): Promise<VehicleStateRow | null> {
  return db
    .prepare(`SELECT * FROM vehicle_state WHERE vin = ?`)
    .bind(vin)
    .first<VehicleStateRow>();
}

export async function listVehicleStates(db: D1Database): Promise<VehicleStateRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM vehicle_state ORDER BY vin ASC`)
    .all<VehicleStateRow>();
  return results;
}

export async function upsertVehicleStatusOnly(
  db: D1Database,
  input: {
    vin: string;
    displayName: string | null;
    lastVehicleState: string;
    lastCheckedAt: string;
    lastError: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO vehicle_state (vin, display_name, last_vehicle_state, last_checked_at, last_error)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(vin) DO UPDATE SET
         display_name = COALESCE(excluded.display_name, vehicle_state.display_name),
         last_vehicle_state = excluded.last_vehicle_state,
         last_checked_at = excluded.last_checked_at,
         last_error = excluded.last_error`,
    )
    .bind(
      input.vin,
      input.displayName,
      input.lastVehicleState,
      input.lastCheckedAt,
      input.lastError,
    )
    .run();
}

export async function persistChargeReading(
  db: D1Database,
  input: {
    vin: string;
    displayName: string | null;
    lastVehicleState: string;
    batteryLevel: number;
    batteryRange: number | null;
    chargingState: string | null;
    chargeLimitSoc: number | null;
    chargerPower: number | null;
    vehicleTimestampMs: number | null;
    isAtFull: boolean;
    shouldRecordFullEvent: boolean;
    source: "cron" | "manual";
    sampledAt: string;
  },
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO vehicle_state (
           vin, display_name, last_vehicle_state, battery_level, battery_range,
           charging_state, charge_limit_soc, charger_power, is_at_full,
           last_sample_at, last_checked_at, last_error
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(vin) DO UPDATE SET
           display_name = COALESCE(excluded.display_name, vehicle_state.display_name),
           last_vehicle_state = excluded.last_vehicle_state,
           battery_level = excluded.battery_level,
           battery_range = excluded.battery_range,
           charging_state = excluded.charging_state,
           charge_limit_soc = excluded.charge_limit_soc,
           charger_power = excluded.charger_power,
           is_at_full = excluded.is_at_full,
           last_sample_at = excluded.last_sample_at,
           last_checked_at = excluded.last_checked_at,
           last_error = NULL`,
      )
      .bind(
        input.vin,
        input.displayName,
        input.lastVehicleState,
        input.batteryLevel,
        input.batteryRange,
        input.chargingState,
        input.chargeLimitSoc,
        input.chargerPower,
        input.isAtFull ? 1 : 0,
        input.sampledAt,
        input.sampledAt,
      ),
    db
      .prepare(
        `INSERT INTO charge_samples (
           vin, sampled_at, vehicle_timestamp_ms, battery_level, battery_range,
           charging_state, charge_limit_soc, charger_power
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.vin,
        input.sampledAt,
        input.vehicleTimestampMs,
        input.batteryLevel,
        input.batteryRange,
        input.chargingState,
        input.chargeLimitSoc,
        input.chargerPower,
      ),
  ];

  if (input.shouldRecordFullEvent) {
    const reachedAt =
      input.vehicleTimestampMs !== null
        ? new Date(input.vehicleTimestampMs).toISOString()
        : input.sampledAt;
    statements.push(
      db
        .prepare(
          `INSERT INTO full_charge_events (
             vin, display_name, reached_at, vehicle_timestamp_ms, battery_level,
             battery_range, charging_state, charge_limit_soc, charger_power, source, created_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.vin,
          input.displayName,
          reachedAt,
          input.vehicleTimestampMs,
          input.batteryLevel,
          input.batteryRange,
          input.chargingState,
          input.chargeLimitSoc,
          input.chargerPower,
          input.source,
          input.sampledAt,
        ),
    );
  }

  await db.batch(statements);
}

export async function listFullChargeEvents(
  db: D1Database,
  options: { vin?: string; limit?: number } = {},
): Promise<FullChargeEventRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  if (options.vin) {
    const { results } = await db
      .prepare(
        `SELECT * FROM full_charge_events
         WHERE vin = ?
         ORDER BY reached_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(options.vin, limit)
      .all<FullChargeEventRow>();
    return results;
  }

  const { results } = await db
    .prepare(
      `SELECT * FROM full_charge_events
       ORDER BY reached_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<FullChargeEventRow>();
  return results;
}

export async function listRecentChargeSamples(
  db: D1Database,
  options: { vin?: string; limit?: number } = {},
): Promise<ChargeSampleRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 200);
  if (options.vin) {
    const { results } = await db
      .prepare(
        `SELECT * FROM charge_samples
         WHERE vin = ?
         ORDER BY sampled_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(options.vin, limit)
      .all<ChargeSampleRow>();
    return results;
  }

  const { results } = await db
    .prepare(
      `SELECT * FROM charge_samples
       ORDER BY sampled_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<ChargeSampleRow>();
  return results;
}

export async function recordPollTrace(
  db: D1Database,
  summary: PollSummary,
  retentionLimit: number = POLL_TRACE_RETENTION_LIMIT,
): Promise<void> {
  const polledCount = summary.vehicles.filter((v) => v.polledChargeState).length;
  const fullEventsRecorded = summary.vehicles.filter((v) => v.recordedFullChargeEvent).length;
  const detailsJson = summary.vehicles.length > 0 ? JSON.stringify(summary.vehicles) : null;

  await db.batch([
    db
      .prepare(
        `INSERT INTO poll_traces (
           checked_at, source, status, token_refreshed, vehicle_count,
           polled_count, full_events_recorded, details_json, error
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        summary.checkedAt,
        summary.source,
        summary.status,
        summary.tokenRefreshed ? 1 : 0,
        summary.vehicles.length,
        polledCount,
        fullEventsRecorded,
        detailsJson,
        summary.error ?? null,
      ),
    db
      .prepare(
        `DELETE FROM poll_traces
         WHERE id NOT IN (
           SELECT id FROM poll_traces ORDER BY id DESC LIMIT ?
         )`,
      )
      .bind(retentionLimit),
  ]);
}

export async function listPollTraces(
  db: D1Database,
  options: { limit?: number } = {},
): Promise<PollTraceRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), POLL_TRACE_RETENTION_LIMIT);
  const { results } = await db
    .prepare(
      `SELECT * FROM poll_traces
       ORDER BY checked_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<PollTraceRow>();
  return results;
}
