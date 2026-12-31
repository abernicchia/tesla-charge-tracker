import { timingSafeEqual } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { describeChargeStateAttribute, formatChargeStateAttributes } from "../src/charge-state-docs.ts";
import { extractDomain, getRegionEndpoints, normalizePem } from "../src/config.ts";
import { decryptSecret, encryptSecret, generateRandomState, timingSafeEqualStrings } from "../src/crypto.ts";
import worker from "../src/index.ts";
import { evaluateFullChargeTransition, inspectChargeState, runChargePoll } from "../src/poller.ts";
import { getUsableBatteryLevel } from "../src/tesla.ts";
import type { Env, FullChargeEventRow, PollTraceRow, VehicleStateRow } from "../src/types.ts";

// Cloudflare Workers exposes crypto.subtle.timingSafeEqual; Node.js exposes it on node:crypto.
if (typeof crypto.subtle.timingSafeEqual !== "function") {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value(a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer): boolean {
      const toView = (v: ArrayBufferView | ArrayBuffer): Uint8Array =>
        v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return timingSafeEqual(toView(a), toView(b));
    },
    configurable: true,
  });
}

const TEST_KEY_BASE64 = btoa(String.fromCharCode(...new Array(32).fill(7)));
const TEST_WRONG_KEY_BASE64 = btoa(String.fromCharCode(...new Array(32).fill(9)));
const TEST_ADMIN_TOKEN = "super-secret-admin-token-for-tests";
const TEST_PEM = "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtest\n-----END PUBLIC KEY-----";

interface MockDbState {
  oauthTokens: {
    access_token_enc: string;
    refresh_token_enc: string;
    token_type: string;
    scope: string;
    expires_at: number;
    updated_at: string;
  } | null;
  oauthStates: Map<string, { created_at: number; expires_at: number }>;
  vehicleStates: Map<string, VehicleStateRow>;
  fullChargeEvents: FullChargeEventRow[];
  chargeSamples: Array<{ vin: string; battery_level: number; sampled_at: string }>;
  pollTraces: PollTraceRow[];
  nextPollTraceId: number;
}

function createMockD1(): { db: D1Database; state: MockDbState } {
  const state: MockDbState = {
    oauthTokens: null,
    oauthStates: new Map(),
    vehicleStates: new Map(),
    fullChargeEvents: [],
    chargeSamples: [],
    pollTraces: [],
    nextPollTraceId: 1,
  };

  function makeStatement(sql: string, bound: unknown[] = []): D1PreparedStatement {
    const normalized = sql.replace(/\s+/g, " ").trim();

    const execRun = async (): Promise<D1Result> => {
      if (normalized.startsWith("INSERT INTO oauth_tokens")) {
        state.oauthTokens = {
          access_token_enc: String(bound[0]),
          refresh_token_enc: String(bound[1]),
          token_type: String(bound[2]),
          scope: String(bound[3]),
          expires_at: Number(bound[4]),
          updated_at: String(bound[5]),
        };
      } else if (normalized.startsWith("DELETE FROM oauth_states WHERE expires_at <")) {
        const now = Number(bound[0]);
        for (const [k, v] of state.oauthStates.entries()) {
          if (v.expires_at < now) state.oauthStates.delete(k);
        }
      } else if (normalized.startsWith("INSERT INTO oauth_states")) {
        state.oauthStates.set(String(bound[0]), {
          created_at: Number(bound[1]),
          expires_at: Number(bound[2]),
        });
      } else if (normalized.startsWith("INSERT INTO vehicle_state (vin, display_name, last_vehicle_state, last_checked_at, last_error)")) {
        const vin = String(bound[0]);
        const existing = state.vehicleStates.get(vin);
        state.vehicleStates.set(vin, {
          vin,
          display_name: (bound[1] as string | null) ?? existing?.display_name ?? null,
          last_vehicle_state: String(bound[2]),
          battery_level: existing?.battery_level ?? null,
          battery_range: existing?.battery_range ?? null,
          charging_state: existing?.charging_state ?? null,
          charge_limit_soc: existing?.charge_limit_soc ?? null,
          charger_power: existing?.charger_power ?? null,
          is_at_full: existing?.is_at_full ?? 0,
          last_sample_at: existing?.last_sample_at ?? null,
          last_checked_at: String(bound[3]),
          last_error: (bound[4] as string | null) ?? null,
        });
      } else if (normalized.startsWith("INSERT INTO vehicle_state (")) {
        const vin = String(bound[0]);
        const existing = state.vehicleStates.get(vin);
        state.vehicleStates.set(vin, {
          vin,
          display_name: (bound[1] as string | null) ?? existing?.display_name ?? null,
          last_vehicle_state: String(bound[2]),
          battery_level: Number(bound[3]),
          battery_range: (bound[4] as number | null) ?? null,
          charging_state: (bound[5] as string | null) ?? null,
          charge_limit_soc: (bound[6] as number | null) ?? null,
          charger_power: (bound[7] as number | null) ?? null,
          is_at_full: Number(bound[8]),
          last_sample_at: String(bound[9]),
          last_checked_at: String(bound[10]),
          last_error: null,
        });
      } else if (normalized.startsWith("INSERT INTO charge_samples")) {
        state.chargeSamples.push({
          vin: String(bound[0]),
          sampled_at: String(bound[1]),
          battery_level: Number(bound[3]),
        });
      } else if (normalized.startsWith("INSERT INTO full_charge_events")) {
        state.fullChargeEvents.push({
          id: state.fullChargeEvents.length + 1,
          vin: String(bound[0]),
          display_name: (bound[1] as string | null) ?? null,
          reached_at: String(bound[2]),
          vehicle_timestamp_ms: (bound[3] as number | null) ?? null,
          battery_level: Number(bound[4]),
          battery_range: (bound[5] as number | null) ?? null,
          charging_state: (bound[6] as string | null) ?? null,
          charge_limit_soc: (bound[7] as number | null) ?? null,
          charger_power: (bound[8] as number | null) ?? null,
          source: String(bound[9]),
          created_at: String(bound[10]),
        });
      } else if (normalized.startsWith("INSERT INTO poll_traces")) {
        state.pollTraces.push({
          id: state.nextPollTraceId++,
          checked_at: String(bound[0]),
          source: String(bound[1]),
          status: String(bound[2]),
          token_refreshed: Number(bound[3]),
          vehicle_count: Number(bound[4]),
          polled_count: Number(bound[5]),
          full_events_recorded: Number(bound[6]),
          details_json: (bound[7] as string | null) ?? null,
          error: (bound[8] as string | null) ?? null,
        });
      } else if (normalized.startsWith("DELETE FROM poll_traces WHERE id NOT IN")) {
        const limit = Number(bound[0]);
        if (state.pollTraces.length > limit) {
          state.pollTraces = state.pollTraces.slice(-limit);
        }
      }
      return { success: true, meta: {} as D1Meta & Record<string, unknown>, results: [] };
    };

    const stmt = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      run: execRun,
      async first<T = unknown>(): Promise<T | null> {
        if (normalized.startsWith("SELECT access_token_enc")) {
          return (state.oauthTokens as T | null) ?? null;
        }
        if (normalized.startsWith("SELECT expires_at, scope, updated_at FROM oauth_tokens")) {
          if (!state.oauthTokens) return null;
          return {
            expires_at: state.oauthTokens.expires_at,
            scope: state.oauthTokens.scope,
            updated_at: state.oauthTokens.updated_at,
          } as T;
        }
        if (normalized.startsWith("DELETE FROM oauth_states WHERE state = ?")) {
          const target = String(bound[0]);
          const now = Number(bound[1]);
          const entry = state.oauthStates.get(target);
          if (entry && entry.expires_at >= now) {
            state.oauthStates.delete(target);
            return { state: target } as T;
          }
          return null;
        }
        if (normalized.startsWith("SELECT * FROM vehicle_state WHERE vin = ?")) {
          return (state.vehicleStates.get(String(bound[0])) as T | undefined) ?? null;
        }
        return null;
      },
      async all<T = unknown>(): Promise<D1Result<T>> {
        if (normalized.startsWith("SELECT * FROM vehicle_state ORDER BY vin ASC")) {
          return {
            success: true,
            meta: {} as D1Meta & Record<string, unknown>,
            results: Array.from(state.vehicleStates.values()) as T[],
          };
        }
        if (normalized.startsWith("SELECT * FROM full_charge_events")) {
          const hasVin = normalized.includes("WHERE vin = ?");
          const vin = hasVin ? String(bound[0]) : null;
          const limit = Number(hasVin ? bound[1] : bound[0]);
          const filtered = vin
            ? state.fullChargeEvents.filter((e) => e.vin === vin)
            : state.fullChargeEvents;
          return {
            success: true,
            meta: {} as D1Meta & Record<string, unknown>,
            results: [...filtered].reverse().slice(0, limit) as T[],
          };
        }
        if (normalized.startsWith("SELECT * FROM charge_samples")) {
          return {
            success: true,
            meta: {} as D1Meta & Record<string, unknown>,
            results: [...state.chargeSamples].reverse() as T[],
          };
        }
        if (normalized.startsWith("SELECT * FROM poll_traces")) {
          const limit = Number(bound[0]);
          return {
            success: true,
            meta: {} as D1Meta & Record<string, unknown>,
            results: [...state.pollTraces].reverse().slice(0, limit) as T[],
          };
        }
        return { success: true, meta: {} as D1Meta & Record<string, unknown>, results: [] };
      },
    };

    return stmt as unknown as D1PreparedStatement;
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: D1PreparedStatement[]) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
  } as unknown as D1Database;

  return { db, state };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: db,
    TESLA_REGION: "eu",
    APP_BASE_URL: "https://tracker.example.com",
    TESLA_VIN: "",
    TESLA_CLIENT_ID: "test-client-id",
    TESLA_CLIENT_SECRET: "test-client-secret",
    TESLA_PUBLIC_KEY_PEM: TEST_PEM,
    TOKEN_ENCRYPTION_KEY: TEST_KEY_BASE64,
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    ...overrides,
  };
}

describe("config helpers", () => {
  it("resolves regional endpoints correctly", () => {
    expect(getRegionEndpoints("na").fleetApiBaseUrl).toBe(
      "https://fleet-api.prd.na.vn.cloud.tesla.com",
    );
    expect(getRegionEndpoints("eu").fleetApiBaseUrl).toBe(
      "https://fleet-api.prd.eu.vn.cloud.tesla.com",
    );
    expect(getRegionEndpoints("cn").fleetApiBaseUrl).toBe(
      "https://fleet-api.prd.cn.vn.cloud.tesla.cn",
    );
    expect(getRegionEndpoints("unknown").region).toBe("eu");
  });

  it("extracts domain and normalizes literal newlines in PEM", () => {
    expect(extractDomain("https://tracker.example.com/")).toBe("tracker.example.com");
    expect(normalizePem("line1\\nline2")).toBe("line1\nline2\n");
  });
});

describe("crypto helpers", () => {
  it("round-trips AES-256-GCM encryption and rejects wrong key", async () => {
    const cipher = await encryptSecret("my-secret-refresh-token", TEST_KEY_BASE64);
    expect(cipher).not.toContain("my-secret-refresh-token");
    await expect(decryptSecret(cipher, TEST_KEY_BASE64)).resolves.toBe("my-secret-refresh-token");
    await expect(decryptSecret(cipher, TEST_WRONG_KEY_BASE64)).rejects.toThrow();
  });

  it("performs constant-time secret comparison", async () => {
    expect(await timingSafeEqualStrings("abc", "abc")).toBe(true);
    expect(await timingSafeEqualStrings("abc", "abd")).toBe(false);
    expect(await timingSafeEqualStrings("abc", "ab")).toBe(false);
    expect(await timingSafeEqualStrings("", "")).toBe(false);
  });

  it("generates unique URL-safe OAuth state values", () => {
    const a = generateRandomState();
    const b = generateRandomState();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("evaluateFullChargeTransition", () => {
  it("records once when reaching 100% and suppresses duplicates", () => {
    expect(
      evaluateFullChargeTransition({ previousIsAtFull: false, batteryLevel: 99, chargingState: "Charging" }),
    ).toEqual({ isAtFull: false, shouldRecordFullEvent: false });

    expect(
      evaluateFullChargeTransition({ previousIsAtFull: false, batteryLevel: 100, chargingState: "Complete" }),
    ).toEqual({ isAtFull: true, shouldRecordFullEvent: true });

    expect(
      evaluateFullChargeTransition({ previousIsAtFull: true, batteryLevel: 100, chargingState: "Complete" }),
    ).toEqual({ isAtFull: true, shouldRecordFullEvent: false });
  });

  it("uses hysteresis at 98% and resets immediately when charging below 100%", () => {
    expect(
      evaluateFullChargeTransition({ previousIsAtFull: true, batteryLevel: 99, chargingState: "Disconnected" }),
    ).toEqual({ isAtFull: true, shouldRecordFullEvent: false });

    expect(
      evaluateFullChargeTransition({ previousIsAtFull: true, batteryLevel: 98, chargingState: "Disconnected" }),
    ).toEqual({ isAtFull: false, shouldRecordFullEvent: false });

    expect(
      evaluateFullChargeTransition({ previousIsAtFull: true, batteryLevel: 99, chargingState: "Charging" }),
    ).toEqual({ isAtFull: false, shouldRecordFullEvent: false });
  });
});

describe("getUsableBatteryLevel", () => {
  it("prefers usable_battery_level to match the Tesla app, with battery_level fallback", () => {
    expect(getUsableBatteryLevel({ battery_level: 95, usable_battery_level: 94 })).toBe(94);
    expect(getUsableBatteryLevel({ battery_level: 78 })).toBe(78);
    expect(getUsableBatteryLevel({ usable_battery_level: 80 })).toBe(80);
    expect(getUsableBatteryLevel({})).toBeNull();
    expect(getUsableBatteryLevel({ battery_level: 95, usable_battery_level: Number.NaN })).toBe(95);
  });
});

describe("runChargePoll", () => {
  it("stores usable_battery_level (app value) instead of battery_level when they differ", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const nowMs = 1_700_000_000_000;

    state.oauthTokens = {
      access_token_enc: await encryptSecret("access-1", TEST_KEY_BASE64),
      refresh_token_enc: await encryptSecret("refresh-1", TEST_KEY_BASE64),
      token_type: "Bearer",
      scope: "openid offline_access vehicle_device_data",
      expires_at: nowMs + 60 * 60 * 1000,
      updated_at: new Date(nowMs).toISOString(),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/1/vehicles")) {
        return Response.json({
          response: [{ id: 1, vin: "5YJ3E1EA1NF000001", display_name: "Model 3", state: "online" }],
        });
      }
      if (url.includes("/vehicle_data?endpoints=charge_state")) {
        return Response.json({
          response: {
            charge_state: {
              battery_level: 95,
              usable_battery_level: 94,
              battery_range: 240,
              charging_state: "Charging",
              charge_limit_soc: 95,
              charger_power: 7,
              timestamp: nowMs - 1000,
            },
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await runChargePoll(env, "manual", { nowMs, fetchFn: fetchMock });
    expect(result.status).toBe("ok");
    expect(result.vehicles[0]?.batteryLevel).toBe(94);
    expect(state.vehicleStates.get("5YJ3E1EA1NF000001")?.battery_level).toBe(94);
    expect(state.chargeSamples[0]?.battery_level).toBe(94);
    expect(state.fullChargeEvents).toHaveLength(0);
  });

  it("skips cleanly when not authenticated", async () => {
    const { db } = createMockD1();
    const env = makeEnv(db);
    const result = await runChargePoll(env, "cron", { nowMs: 1_700_000_000_000 });
    expect(result.status).toBe("not_authenticated");
    expect(result.vehicles).toEqual([]);
  });

  it("does not poll vehicle_data for sleeping vehicles", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const nowMs = 1_700_000_000_000;

    state.oauthTokens = {
      access_token_enc: await encryptSecret("access-1", TEST_KEY_BASE64),
      refresh_token_enc: await encryptSecret("refresh-1", TEST_KEY_BASE64),
      token_type: "Bearer",
      scope: "openid offline_access vehicle_device_data",
      expires_at: nowMs + 60 * 60 * 1000,
      updated_at: new Date(nowMs).toISOString(),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/1/vehicles")) {
        return Response.json({
          response: [{ id: 1, vin: "5YJ3E1EA1NF000001", display_name: "Model 3", state: "asleep" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await runChargePoll(env, "cron", { nowMs, fetchFn: fetchMock });
    expect(result.status).toBe("ok");
    expect(result.vehicles[0]?.polledChargeState).toBe(false);
    expect(result.vehicles[0]?.skippedReason).toBe("vehicle_asleep");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes expiring token, persists rotated token, and records 100% transition once", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const nowMs = 1_700_000_000_000;
    const chargeTimestamp = nowMs - 5_000;

    state.oauthTokens = {
      access_token_enc: await encryptSecret("old-access", TEST_KEY_BASE64),
      refresh_token_enc: await encryptSecret("old-refresh", TEST_KEY_BASE64),
      token_type: "Bearer",
      scope: "openid offline_access vehicle_device_data",
      expires_at: nowMs + 60_000, // within 5-min refresh buffer
      updated_at: new Date(nowMs - 3_600_000).toISOString(),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/oauth2/v3/token")) {
        return Response.json({
          access_token: "new-access",
          refresh_token: "new-refresh",
          token_type: "Bearer",
          expires_in: 28800,
        });
      }
      if (url.endsWith("/api/1/vehicles")) {
        return Response.json({
          response: [{ id: 1, vin: "5YJ3E1EA1NF000001", display_name: "Model 3", state: "online" }],
        });
      }
      if (url.includes("/vehicle_data?endpoints=charge_state")) {
        return Response.json({
          response: {
            charge_state: {
              battery_level: 100,
              battery_range: 272.4,
              charging_state: "Complete",
              charge_limit_soc: 100,
              charger_power: 0,
              timestamp: chargeTimestamp,
            },
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const first = await runChargePoll(env, "cron", { nowMs, fetchFn: fetchMock });
    expect(first.status).toBe("ok");
    expect(first.tokenRefreshed).toBe(true);
    expect(first.vehicles[0]?.recordedFullChargeEvent).toBe(true);
    expect(state.fullChargeEvents).toHaveLength(1);
    expect(state.fullChargeEvents[0]?.reached_at).toBe(new Date(chargeTimestamp).toISOString());

    // Confirm rotated refresh token was encrypted and persisted
    expect(state.oauthTokens).not.toBeNull();
    const storedRefresh = await decryptSecret(state.oauthTokens!.refresh_token_enc, TEST_KEY_BASE64);
    expect(storedRefresh).toBe("new-refresh");

    // Second poll while still at 100% must NOT create a duplicate event or re-refresh token
    const second = await runChargePoll(env, "cron", { nowMs: nowMs + 900_000, fetchFn: fetchMock });
    expect(second.tokenRefreshed).toBe(false);
    expect(second.vehicles[0]?.recordedFullChargeEvent).toBe(false);
    expect(state.fullChargeEvents).toHaveLength(1);
  });

  it("handles HTTP 408 gracefully", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const nowMs = 1_700_000_000_000;

    state.oauthTokens = {
      access_token_enc: await encryptSecret("access-1", TEST_KEY_BASE64),
      refresh_token_enc: await encryptSecret("refresh-1", TEST_KEY_BASE64),
      token_type: "Bearer",
      scope: "openid offline_access vehicle_device_data",
      expires_at: nowMs + 60 * 60 * 1000,
      updated_at: new Date(nowMs).toISOString(),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/1/vehicles")) {
        return Response.json({
          response: [{ id: 1, vin: "5YJ3E1EA1NF000001", display_name: "Model 3", state: "online" }],
        });
      }
      return new Response("vehicle unavailable", { status: 408 });
    }) as unknown as typeof fetch;

    const result = await runChargePoll(env, "manual", { nowMs, fetchFn: fetchMock });
    expect(result.status).toBe("ok");
    expect(result.vehicles[0]?.skippedReason).toBe("vehicle_unavailable_408");
    expect(state.vehicleStates.get("5YJ3E1EA1NF000001")?.last_error).toBe("vehicle_unavailable_408");
  });

  it("records a poll trace on every poll and retains only the last 100 traces", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const baseMs = 1_700_000_000_000;

    for (let i = 0; i < 105; i++) {
      await runChargePoll(env, "cron", { nowMs: baseMs + i * 60_000 });
    }

    expect(state.pollTraces).toHaveLength(100);
    expect(state.pollTraces[0]?.id).toBe(6);
    expect(state.pollTraces[99]?.id).toBe(105);
    expect(state.pollTraces[99]?.status).toBe("not_authenticated");
    expect(state.pollTraces[99]?.source).toBe("cron");
  });
});

describe("Worker HTTP routes", () => {
  it("serves public health check and Tesla public key", async () => {
    const { db } = createMockD1();
    const env = makeEnv(db);
    const ctx = {} as ExecutionContext;

    const health = await worker.fetch(new Request("https://tracker.example.com/health"), env, ctx);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const keyRes = await worker.fetch(
      new Request("https://tracker.example.com/.well-known/appspecific/com.tesla.3p.public-key.pem"),
      env,
      ctx,
    );
    expect(keyRes.status).toBe(200);
    expect(await keyRes.text()).toContain("BEGIN PUBLIC KEY");
  });

  it("protects admin endpoints with ADMIN_TOKEN", async () => {
    const { db } = createMockD1();
    const env = makeEnv(db);
    const ctx = {} as ExecutionContext;

    for (const [method, path] of [
      ["GET", "/api/status"],
      ["GET", "/api/events"],
      ["POST", "/api/poll"],
      ["POST", "/api/charge-state"],
      ["POST", "/api/auth/start"],
      ["POST", "/admin/register-partner"],
    ] as const) {
      const res = await worker.fetch(new Request(`https://tracker.example.com${path}`, { method }), env, ctx);
      expect(res.status).toBe(401);
    }

    const authorized = await worker.fetch(
      new Request("https://tracker.example.com/api/events", {
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual({ events: [] });
  });

  it("starts OAuth flow with single-use CSRF state and rejects invalid callback state", async () => {
    const { db, state } = createMockD1();
    const env = makeEnv(db);
    const ctx = {} as ExecutionContext;

    const startRes = await worker.fetch(
      new Request("https://tracker.example.com/api/auth/start", {
        method: "POST",
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(startRes.status).toBe(200);
    const { authorizeUrl } = (await startRes.json()) as { authorizeUrl: string };
    const parsed = new URL(authorizeUrl);
    expect(parsed.origin).toBe("https://auth.tesla.com");
    expect(parsed.searchParams.get("scope")).toContain("offline_access");
    expect(state.oauthStates.size).toBe(1);

    const badCallback = await worker.fetch(
      new Request("https://tracker.example.com/auth/callback?code=abc&state=forged"),
      env,
      ctx,
    );
    expect(badCallback.status).toBe(400);
  });

  it("renders the Get Charge State button on the admin dashboard", async () => {
    const { db } = createMockD1();
    const env = makeEnv(db);
    const ctx = {} as ExecutionContext;

    const res = await worker.fetch(new Request("https://tracker.example.com/"), env, ctx);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="btn-charge-state"');
    expect(html).toContain("/api/charge-state");
  });
});

describe("Charge state inspection", () => {
  it("formats all charge_state attributes alphabetically with descriptions and fallback", () => {
    const attrs = formatChargeStateAttributes({
      usable_battery_level: 80,
      battery_level: 82,
      custom_future_flag: true,
    });

    expect(attrs.map((a) => a.key)).toEqual([
      "battery_level",
      "custom_future_flag",
      "usable_battery_level",
    ]);
    expect(attrs[0]).toEqual({
      key: "battery_level",
      value: 82,
      description: describeChargeStateAttribute("battery_level"),
    });
    expect(attrs[1]?.description).toContain("Additional Tesla Fleet API charge_state attribute");
  });

  it("formats mile-based charge_state attributes with both miles and kilometers", () => {
    const attrs = formatChargeStateAttributes({
      battery_range: 245.5,
      charge_rate: 30,
      est_battery_range: 200,
    });

    expect(attrs.find((a) => a.key === "battery_range")?.value).toBe("245.5 mi (395.1 km)");
    expect(attrs.find((a) => a.key === "est_battery_range")?.value).toBe("200 mi (321.9 km)");
    expect(attrs.find((a) => a.key === "charge_rate")?.value).toBe("30 mi/h (48.3 km/h)");
  });

  it("retrieves all charge_state attributes for online vehicles and skips asleep vehicles", async () => {
    const { db } = createMockD1();
    const env = makeEnv(db);
    const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);

    // Seed encrypted OAuth tokens
    const accessTokenEnc = await encryptSecret("live-access-token", TEST_KEY_BASE64);
    const refreshTokenEnc = await encryptSecret("live-refresh-token", TEST_KEY_BASE64);
    await db
      .prepare(
        "INSERT INTO oauth_tokens (id, access_token_enc, refresh_token_enc, token_type, scope, expires_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)",
      )
      .bind(accessTokenEnc, refreshTokenEnc, "Bearer", "openid vehicle_device_data", nowMs + 3600_000, new Date(nowMs).toISOString())
      .run();

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/1/vehicles")) {
        return Response.json({
          response: [
            { id: 1, vin: "5YJ3E1EA1NF000001", display_name: "Online Car", state: "online" },
            { id: 2, vin: "5YJ3E1EA1NF000002", display_name: "Sleeping Car", state: "asleep" },
          ],
        });
      }
      if (url.includes("/api/1/vehicles/5YJ3E1EA1NF000001/vehicle_data?endpoints=charge_state")) {
        return Response.json({
          response: {
            charge_state: {
              battery_level: 78,
              battery_range: 245.5,
              charging_state: "Charging",
              charger_voltage: 240,
              charge_amps: 32,
              fast_charger_present: false,
            },
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await inspectChargeState(env, { nowMs, fetchFn: mockFetch });
    expect(summary.status).toBe("ok");
    expect(summary.vehicles).toHaveLength(2);

    const online = summary.vehicles[0]!;
    expect(online.vin).toBe("5YJ3E1EA1NF000001");
    expect(online.attributes).toHaveLength(6);
    expect(online.attributes.find((a) => a.key === "charger_voltage")).toEqual({
      key: "charger_voltage",
      value: 240,
      description: describeChargeStateAttribute("charger_voltage"),
    });

    const asleep = summary.vehicles[1]!;
    expect(asleep.vin).toBe("5YJ3E1EA1NF000002");
    expect(asleep.attributes).toEqual([]);
    expect(asleep.skippedReason).toBe("vehicle_asleep");
  });
});
