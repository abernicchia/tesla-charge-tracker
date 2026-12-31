import { formatChargeStateAttributes } from "./charge-state-docs.ts";
import {
  FULL_CHARGE_THRESHOLD,
  getRegionEndpoints,
  logError,
  logInfo,
  RESET_FULL_THRESHOLD,
  TOKEN_REFRESH_BUFFER_MS,
} from "./config.ts";
import {
  getOAuthTokens,
  getVehicleState,
  persistChargeReading,
  recordPollTrace,
  saveOAuthTokens,
  upsertVehicleStatusOnly,
} from "./db.ts";
import {
  fetchVehicleChargeState,
  getUsableBatteryLevel,
  listVehicles,
  refreshAccessToken,
  TeslaApiError,
  type FetchLike,
} from "./tesla.ts";
import type {
  ChargeStateInspectionSummary,
  ChargeStateInspectionVehicle,
  DecryptedTokens,
  Env,
  PollSummary,
  PollVehicleResult,
} from "./types.ts";

/**
 * Edge-triggered detection for reaching 100% charge.
 * - Records an event when `batteryLevel >= 100` and the vehicle wasn't already marked full.
 * - Clears `isAtFull` only when battery drops to <= 98% (hysteresis) OR actively charging below 100%.
 */
export function evaluateFullChargeTransition(input: {
  previousIsAtFull: boolean;
  batteryLevel: number;
  chargingState?: string | null;
}): { isAtFull: boolean; shouldRecordFullEvent: boolean } {
  const isFullNow = input.batteryLevel >= FULL_CHARGE_THRESHOLD;

  if (isFullNow) {
    return {
      isAtFull: true,
      shouldRecordFullEvent: !input.previousIsAtFull,
    };
  }

  const droppedBelowHysteresis = input.batteryLevel <= RESET_FULL_THRESHOLD;
  const activelyChargingBelowFull =
    input.chargingState === "Charging" && input.batteryLevel < FULL_CHARGE_THRESHOLD;

  return {
    isAtFull:
      input.previousIsAtFull && !droppedBelowHysteresis && !activelyChargingBelowFull,
    shouldRecordFullEvent: false,
  };
}

export async function ensureFreshTokens(
  env: Env,
  nowMs: number,
  fetchFn: FetchLike = fetch,
): Promise<{ tokens: DecryptedTokens | null; refreshed: boolean }> {
  const tokens = await getOAuthTokens(env.DB, env.TOKEN_ENCRYPTION_KEY);
  if (!tokens) {
    return { tokens: null, refreshed: false };
  }

  if (tokens.expiresAt > nowMs + TOKEN_REFRESH_BUFFER_MS) {
    return { tokens, refreshed: false };
  }

  const endpoints = getRegionEndpoints(env.TESLA_REGION);
  const refreshed = await refreshAccessToken(
    {
      endpoints,
      clientId: env.TESLA_CLIENT_ID,
      refreshToken: tokens.refreshToken,
    },
    fetchFn,
  );

  const nextRefreshToken = refreshed.refresh_token ?? tokens.refreshToken;
  const nextExpiresAt = nowMs + refreshed.expires_in * 1000;
  const nextScope = refreshed.scope ?? tokens.scope;
  const nowIso = new Date(nowMs).toISOString();

  await saveOAuthTokens(
    env.DB,
    env.TOKEN_ENCRYPTION_KEY,
    {
      accessToken: refreshed.access_token,
      refreshToken: nextRefreshToken,
      tokenType: refreshed.token_type,
      scope: nextScope,
      expiresAt: nextExpiresAt,
    },
    nowIso,
  );

  return {
    tokens: {
      accessToken: refreshed.access_token,
      refreshToken: nextRefreshToken,
      tokenType: refreshed.token_type,
      scope: nextScope,
      expiresAt: nextExpiresAt,
      updatedAt: nowIso,
    },
    refreshed: true,
  };
}

async function finalizePoll(env: Env, summary: PollSummary): Promise<PollSummary> {
  try {
    await recordPollTrace(env.DB, summary);
  } catch (err) {
    logError("poll_trace_write_failed", {
      source: summary.source,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return summary;
}

export async function runChargePoll(
  env: Env,
  source: "cron" | "manual",
  options: { nowMs?: number; fetchFn?: FetchLike } = {},
): Promise<PollSummary> {
  const nowMs = options.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const fetchFn = options.fetchFn ?? fetch;
  const endpoints = getRegionEndpoints(env.TESLA_REGION);

  let tokenRefreshed = false;
  let tokens: DecryptedTokens | null;

  try {
    const tokenResult = await ensureFreshTokens(env, nowMs, fetchFn);
    tokens = tokenResult.tokens;
    tokenRefreshed = tokenResult.refreshed;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown token refresh error";
    logError("token_refresh_failed", { source, error: message });
    return finalizePoll(env, {
      checkedAt,
      source,
      status: "error",
      tokenRefreshed: false,
      vehicles: [],
      error: message,
    });
  }

  if (!tokens) {
    logInfo("poll_skipped_unauthenticated", { source });
    return finalizePoll(env, {
      checkedAt,
      source,
      status: "not_authenticated",
      tokenRefreshed: false,
      vehicles: [],
    });
  }

  let vehicles;
  try {
    vehicles = await listVehicles({ endpoints, accessToken: tokens.accessToken }, fetchFn);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to list vehicles";
    logError("list_vehicles_failed", { source, error: message });
    return finalizePoll(env, {
      checkedAt,
      source,
      status: "error",
      tokenRefreshed,
      vehicles: [],
      error: message,
    });
  }

  const targetVin = env.TESLA_VIN.trim().toUpperCase();
  const selectedVehicles = targetVin
    ? vehicles.filter((v) => v.vin.toUpperCase() === targetVin)
    : vehicles;

  const results: PollVehicleResult[] = [];

  for (const vehicle of selectedVehicles) {
    const vehicleState = vehicle.state ?? "unknown";

    // Never wake a sleeping/offline vehicle — saves battery and Tesla Fleet API credits.
    if (vehicleState !== "online") {
      await upsertVehicleStatusOnly(env.DB, {
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        lastVehicleState: vehicleState,
        lastCheckedAt: checkedAt,
        lastError: null,
      });

      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        polledChargeState: false,
        recordedFullChargeEvent: false,
        skippedReason: `vehicle_${vehicleState}`,
      });
      continue;
    }

    try {
      const chargeState = await fetchVehicleChargeState(
        {
          endpoints,
          accessToken: tokens.accessToken,
          vin: vehicle.vin,
        },
        fetchFn,
      );

      // Use usable_battery_level so the dashboard & 100% detection match the Tesla app.
      const batteryLevel = chargeState ? getUsableBatteryLevel(chargeState) : null;

      if (!chargeState || batteryLevel === null) {
        await upsertVehicleStatusOnly(env.DB, {
          vin: vehicle.vin,
          displayName: vehicle.display_name ?? null,
          lastVehicleState: vehicleState,
          lastCheckedAt: checkedAt,
          lastError: "vehicle_unavailable_408",
        });

        results.push({
          vin: vehicle.vin,
          displayName: vehicle.display_name ?? null,
          vehicleState,
          polledChargeState: true,
          recordedFullChargeEvent: false,
          skippedReason: "vehicle_unavailable_408",
        });
        continue;
      }

      const previous = await getVehicleState(env.DB, vehicle.vin);
      const transition = evaluateFullChargeTransition({
        previousIsAtFull: previous?.is_at_full === 1,
        batteryLevel,
        chargingState: chargeState.charging_state,
      });

      await persistChargeReading(env.DB, {
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        lastVehicleState: vehicleState,
        batteryLevel,
        batteryRange: chargeState.battery_range ?? null,
        chargingState: chargeState.charging_state ?? null,
        chargeLimitSoc: chargeState.charge_limit_soc ?? null,
        chargerPower: chargeState.charger_power ?? null,
        vehicleTimestampMs:
          typeof chargeState.timestamp === "number" ? chargeState.timestamp : null,
        isAtFull: transition.isAtFull,
        shouldRecordFullEvent: transition.shouldRecordFullEvent,
        source,
        sampledAt: checkedAt,
      });

      if (transition.shouldRecordFullEvent) {
        logInfo("full_charge_reached", {
          vin: vehicle.vin,
          batteryLevel,
          chargingState: chargeState.charging_state ?? null,
          source,
        });
      }

      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        polledChargeState: true,
        batteryLevel,
        chargingState: chargeState.charging_state,
        recordedFullChargeEvent: transition.shouldRecordFullEvent,
      });
    } catch (err) {
      const errorLabel =
        err instanceof TeslaApiError ? `tesla_http_${err.status}` : "charge_state_error";
      const message = err instanceof Error ? err.message : "Unknown error";

      await upsertVehicleStatusOnly(env.DB, {
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        lastVehicleState: vehicleState,
        lastCheckedAt: checkedAt,
        lastError: errorLabel,
      });

      logError("vehicle_poll_failed", {
        vin: vehicle.vin,
        source,
        error: message,
      });

      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        polledChargeState: true,
        recordedFullChargeEvent: false,
        error: errorLabel,
      });
    }
  }

  logInfo("poll_completed", {
    source,
    tokenRefreshed,
    vehicleCount: results.length,
    fullEventsRecorded: results.filter((r) => r.recordedFullChargeEvent).length,
  });

  return finalizePoll(env, {
    checkedAt,
    source,
    status: "ok",
    tokenRefreshed,
    vehicles: results,
  });
}

export async function inspectChargeState(
  env: Env,
  options: { nowMs?: number; fetchFn?: FetchLike } = {},
): Promise<ChargeStateInspectionSummary> {
  const nowMs = options.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();
  const fetchFn = options.fetchFn ?? fetch;
  const endpoints = getRegionEndpoints(env.TESLA_REGION);

  let tokenRefreshed = false;
  let tokens: DecryptedTokens | null;

  try {
    const tokenResult = await ensureFreshTokens(env, nowMs, fetchFn);
    tokens = tokenResult.tokens;
    tokenRefreshed = tokenResult.refreshed;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown token refresh error";
    logError("charge_state_inspect_token_refresh_failed", { error: message });
    return {
      checkedAt,
      status: "error",
      tokenRefreshed: false,
      vehicles: [],
      error: message,
    };
  }

  if (!tokens) {
    return {
      checkedAt,
      status: "not_authenticated",
      tokenRefreshed: false,
      vehicles: [],
    };
  }

  let vehicles;
  try {
    vehicles = await listVehicles({ endpoints, accessToken: tokens.accessToken }, fetchFn);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to list vehicles";
    logError("charge_state_inspect_list_vehicles_failed", { error: message });
    return {
      checkedAt,
      status: "error",
      tokenRefreshed,
      vehicles: [],
      error: message,
    };
  }

  const targetVin = env.TESLA_VIN.trim().toUpperCase();
  const selectedVehicles = targetVin
    ? vehicles.filter((v) => v.vin.toUpperCase() === targetVin)
    : vehicles;

  const results: ChargeStateInspectionVehicle[] = [];

  for (const vehicle of selectedVehicles) {
    const vehicleState = vehicle.state ?? "unknown";

    if (vehicleState !== "online") {
      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        attributes: [],
        skippedReason: `vehicle_${vehicleState}`,
      });
      continue;
    }

    try {
      const chargeState = await fetchVehicleChargeState(
        {
          endpoints,
          accessToken: tokens.accessToken,
          vin: vehicle.vin,
        },
        fetchFn,
      );

      if (!chargeState) {
        results.push({
          vin: vehicle.vin,
          displayName: vehicle.display_name ?? null,
          vehicleState,
          attributes: [],
          skippedReason: "vehicle_unavailable_408",
        });
        continue;
      }

      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        attributes: formatChargeStateAttributes(chargeState),
      });
    } catch (err) {
      const errorLabel =
        err instanceof TeslaApiError ? `tesla_http_${err.status}` : "charge_state_error";
      const message = err instanceof Error ? err.message : "Unknown error";

      logError("charge_state_inspect_failed", {
        vin: vehicle.vin,
        error: message,
      });

      results.push({
        vin: vehicle.vin,
        displayName: vehicle.display_name ?? null,
        vehicleState,
        attributes: [],
        error: errorLabel,
      });
    }
  }

  return {
    checkedAt,
    status: "ok",
    tokenRefreshed,
    vehicles: results,
  };
}
