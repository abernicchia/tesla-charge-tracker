import type { InferEnv, UnwrapConfig } from "@cloudflare/config/public";
import type { worker } from "../cloudflare.config.ts";

/** Environment bindings inferred directly from cloudflare.config.ts */
export type Env = InferEnv<UnwrapConfig<typeof worker>>;

export type TeslaRegion = "na" | "eu" | "cn";

export interface RegionEndpoints {
  region: TeslaRegion;
  fleetApiBaseUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
}

export interface TeslaTokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in: number;
  scope?: string;
}

export interface StoredTokenRecord {
  accessTokenEnc: string;
  refreshTokenEnc: string;
  tokenType: string;
  scope: string;
  expiresAt: number;
  updatedAt: string;
}

export interface DecryptedTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  scope: string;
  expiresAt: number;
  updatedAt: string;
}

export interface TeslaVehicleSummary {
  id: number;
  vehicle_id?: number;
  vin: string;
  display_name: string | null;
  state: "online" | "asleep" | "offline" | string;
}

export interface TeslaChargeState {
  battery_level?: number;
  usable_battery_level?: number;
  battery_range?: number;
  charging_state?: string;
  charge_limit_soc?: number;
  charger_power?: number;
  timestamp?: number;
  [key: string]: unknown;
}

export interface ChargeStateAttribute {
  key: string;
  value: unknown;
  description: string;
}

export interface ChargeStateInspectionVehicle {
  vin: string;
  displayName: string | null;
  vehicleState: string;
  attributes: ChargeStateAttribute[];
  skippedReason?: string;
  error?: string;
}

export interface ChargeStateInspectionSummary {
  checkedAt: string;
  status: "ok" | "not_authenticated" | "error";
  tokenRefreshed: boolean;
  vehicles: ChargeStateInspectionVehicle[];
  error?: string;
}

export interface VehicleStateRow {
  vin: string;
  display_name: string | null;
  last_vehicle_state: string | null;
  battery_level: number | null;
  battery_range: number | null;
  charging_state: string | null;
  charge_limit_soc: number | null;
  charger_power: number | null;
  is_at_full: number;
  last_sample_at: string | null;
  last_checked_at: string;
  last_error: string | null;
}

export interface FullChargeEventRow {
  id: number;
  vin: string;
  display_name: string | null;
  reached_at: string;
  vehicle_timestamp_ms: number | null;
  battery_level: number;
  battery_range: number | null;
  charging_state: string | null;
  charge_limit_soc: number | null;
  charger_power: number | null;
  source: string;
  created_at: string;
}

export interface ChargeSampleRow {
  id: number;
  vin: string;
  sampled_at: string;
  vehicle_timestamp_ms: number | null;
  battery_level: number;
  battery_range: number | null;
  charging_state: string | null;
  charge_limit_soc: number | null;
  charger_power: number | null;
}

export interface PollVehicleResult {
  vin: string;
  displayName: string | null;
  vehicleState: string;
  polledChargeState: boolean;
  batteryLevel?: number;
  chargingState?: string;
  recordedFullChargeEvent: boolean;
  skippedReason?: string;
  error?: string;
}

export interface PollSummary {
  checkedAt: string;
  source: "cron" | "manual";
  status: "ok" | "not_authenticated" | "error";
  tokenRefreshed: boolean;
  vehicles: PollVehicleResult[];
  error?: string;
}

export interface PollTraceRow {
  id: number;
  checked_at: string;
  source: string;
  status: string;
  token_refreshed: number;
  vehicle_count: number;
  polled_count: number;
  full_events_recorded: number;
  details_json: string | null;
  error: string | null;
}
