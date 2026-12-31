import type { RegionEndpoints, TeslaRegion } from "./types.ts";

export const OAUTH_SCOPES = "openid offline_access vehicle_device_data";
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000; // Refresh 5 minutes before expiry
export const POLL_TRACE_RETENTION_LIMIT = 100;

/**
 * Thresholds for edge-triggered 100% charge detection.
 * Hysteresis prevents duplicate events if BMS fluctuates 100 -> 99 -> 100 while parked.
 */
export const FULL_CHARGE_THRESHOLD = 100;
export const RESET_FULL_THRESHOLD = 98;

export function getRegionEndpoints(rawRegion: string): RegionEndpoints {
  const normalized = rawRegion.trim().toLowerCase();
  const region: TeslaRegion =
    normalized === "na" || normalized === "eu" || normalized === "cn" ? normalized : "eu";

  switch (region) {
    case "na":
      return {
        region: "na",
        fleetApiBaseUrl: "https://fleet-api.prd.na.vn.cloud.tesla.com",
        authorizeUrl: "https://auth.tesla.com/oauth2/v3/authorize",
        tokenUrl: "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token",
      };
    case "cn":
      return {
        region: "cn",
        fleetApiBaseUrl: "https://fleet-api.prd.cn.vn.cloud.tesla.cn",
        authorizeUrl: "https://auth.tesla.cn/oauth2/v3/authorize",
        tokenUrl: "https://fleet-auth.prd.cn.vn.cloud.tesla.cn/oauth2/v3/token",
      };
    case "eu":
      return {
        region: "eu",
        fleetApiBaseUrl: "https://fleet-api.prd.eu.vn.cloud.tesla.com",
        authorizeUrl: "https://auth.tesla.com/oauth2/v3/authorize",
        tokenUrl: "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token",
      };
  }
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

export function extractDomain(baseUrl: string): string {
  return new URL(normalizeBaseUrl(baseUrl)).hostname;
}

export function normalizePem(rawPem: string): string {
  return rawPem.replace(/\\n/g, "\n").trim() + "\n";
}

export function logInfo(message: string, details: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ level: "info", message, ...details }));
}

export function logError(message: string, details: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ level: "error", message, ...details }));
}
