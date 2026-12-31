import { OAUTH_SCOPES } from "./config.ts";
import type {
  RegionEndpoints,
  TeslaChargeState,
  TeslaTokenResponse,
  TeslaVehicleSummary,
} from "./types.ts";

export class TeslaApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "TeslaApiError";
    this.status = status;
    this.body = body;
  }
}

export type FetchLike = typeof fetch;

export function buildAuthorizeUrl(params: {
  endpoints: RegionEndpoints;
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(params.endpoints.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", OAUTH_SCOPES);
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function exchangeAuthorizationCode(
  params: {
    endpoints: RegionEndpoints;
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<TeslaTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code: params.code,
    audience: params.endpoints.fleetApiBaseUrl,
    redirect_uri: params.redirectUri,
  });

  return postTokenRequest(params.endpoints.tokenUrl, body, "exchange authorization code", fetchFn);
}

export async function refreshAccessToken(
  params: {
    endpoints: RegionEndpoints;
    clientId: string;
    refreshToken: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<TeslaTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: params.clientId,
    refresh_token: params.refreshToken,
  });

  return postTokenRequest(params.endpoints.tokenUrl, body, "refresh access token", fetchFn);
}

export async function fetchPartnerToken(
  params: {
    endpoints: RegionEndpoints;
    clientId: string;
    clientSecret: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<TeslaTokenResponse> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: params.clientId,
    client_secret: params.clientSecret,
    scope: OAUTH_SCOPES,
    audience: params.endpoints.fleetApiBaseUrl,
  });

  return postTokenRequest(params.endpoints.tokenUrl, body, "fetch partner token", fetchFn);
}

async function postTokenRequest(
  tokenUrl: string,
  body: URLSearchParams,
  action: string,
  fetchFn: FetchLike,
): Promise<TeslaTokenResponse> {
  const response = await fetchFn(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  if (!response.ok) {
    const errorText = await safeReadBoundedText(response);
    throw new TeslaApiError(
      `Failed to ${action} (HTTP ${response.status})`,
      response.status,
      errorText,
    );
  }

  const data = (await response.json()) as Partial<TeslaTokenResponse>;
  if (!data.access_token || typeof data.expires_in !== "number") {
    throw new TeslaApiError(`Invalid token response while trying to ${action}`, 502, "");
  }

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type ?? "Bearer",
    expires_in: data.expires_in,
    scope: data.scope,
  };
}

export async function registerPartnerAccount(
  params: {
    endpoints: RegionEndpoints;
    partnerToken: string;
    domain: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<unknown> {
  const response = await fetchFn(`${params.endpoints.fleetApiBaseUrl}/api/1/partner_accounts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.partnerToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ domain: params.domain }),
  });

  if (!response.ok) {
    const errorText = await safeReadBoundedText(response);
    throw new TeslaApiError(
      `Partner registration failed (HTTP ${response.status})`,
      response.status,
      errorText,
    );
  }

  return response.json();
}

export async function listVehicles(
  params: {
    endpoints: RegionEndpoints;
    accessToken: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<TeslaVehicleSummary[]> {
  const response = await fetchFn(`${params.endpoints.fleetApiBaseUrl}/api/1/vehicles`, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const errorText = await safeReadBoundedText(response);
    throw new TeslaApiError(`Failed to list vehicles (HTTP ${response.status})`, response.status, errorText);
  }

  const payload = (await response.json()) as { response?: TeslaVehicleSummary[] };
  return Array.isArray(payload.response) ? payload.response : [];
}

/**
 * Battery level shown by the Tesla mobile app / in-car display.
 * Prefers `usable_battery_level` (excludes cold-locked capacity, so it can be
 * 1% or more lower than `battery_level`) and falls back to `battery_level`.
 */
export function getUsableBatteryLevel(chargeState: TeslaChargeState): number | null {
  if (typeof chargeState.usable_battery_level === "number" && Number.isFinite(chargeState.usable_battery_level)) {
    return chargeState.usable_battery_level;
  }
  if (typeof chargeState.battery_level === "number" && Number.isFinite(chargeState.battery_level)) {
    return chargeState.battery_level;
  }
  return null;
}

/**
 * Fetches only the `charge_state` slice for an already-online vehicle.
 * Uses VIN per Fleet API guidance. Never wakes the vehicle.
 */
export async function fetchVehicleChargeState(
  params: {
    endpoints: RegionEndpoints;
    accessToken: string;
    vin: string;
  },
  fetchFn: FetchLike = fetch,
): Promise<TeslaChargeState | null> {
  const url = `${params.endpoints.fleetApiBaseUrl}/api/1/vehicles/${encodeURIComponent(
    params.vin,
  )}/vehicle_data?endpoints=charge_state`;

  const response = await fetchFn(url, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json",
    },
  });

  if (response.status === 408) {
    return null;
  }

  if (!response.ok) {
    const errorText = await safeReadBoundedText(response);
    throw new TeslaApiError(
      `Failed to fetch charge_state for ${params.vin} (HTTP ${response.status})`,
      response.status,
      errorText,
    );
  }

  const payload = (await response.json()) as {
    response?: { charge_state?: TeslaChargeState };
  };
  const chargeState = payload.response?.charge_state;
  if (!chargeState || getUsableBatteryLevel(chargeState) === null) {
    return null;
  }
  return chargeState;
}

async function safeReadBoundedText(response: Response, maxChars = 512): Promise<string> {
  try {
    const reader = response.body?.getReader();
    if (!reader) {
      return "";
    }
    const decoder = new TextDecoder();
    let result = "";
    while (result.length < maxChars) {
      const { done, value } = await reader.read();
      if (done) break;
      result += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
    return result.slice(0, maxChars);
  } catch {
    return "";
  }
}
