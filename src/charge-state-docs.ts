import type { ChargeStateAttribute } from "./types.ts";

export const CHARGE_STATE_DESCRIPTIONS: Record<string, string> = {
  battery_heater_on: "Whether the battery heater is currently active.",
  battery_level: "Total battery level (percentage, 0–100); may include cold-locked capacity and can read higher than the Tesla app.",
  battery_range: "Estimated rated driving range based on current battery level (miles).",
  charge_amps: "Current charging amperage requested or active (A).",
  charge_current_request: "Requested charging current limit (A).",
  charge_current_request_max: "Maximum charging current supported by the connected power source (A).",
  charge_enable_request: "Whether charging is currently requested/enabled.",
  charge_energy_added: "Energy added during the current or most recent charging session (kWh).",
  charge_limit_soc: "Configured target state-of-charge limit (percentage).",
  charge_limit_soc_max: "Maximum configurable charge limit (percentage).",
  charge_limit_soc_min: "Minimum configurable charge limit (percentage).",
  charge_limit_soc_std: "Recommended standard daily charge limit (percentage).",
  charge_miles_added_ideal: "Ideal driving range added during the current or most recent charging session (miles).",
  charge_miles_added_rated: "Rated driving range added during the current or most recent charging session (miles).",
  charge_port_cold_weather_mode: "Whether the charge port cold-weather heater mode is active.",
  charge_port_color: "Current LED color of the charge port indicator.",
  charge_port_door_open: "Whether the charge port door is currently open.",
  charge_port_latch: "Current state of the charge port latch (e.g. Engaged, Disengaged).",
  charge_rate: "Current rate of driving range being added while charging (miles/hour).",
  charger_actual_current: "Actual electrical current being drawn by the onboard charger (A).",
  charger_phases: "Number of AC power phases in use (1 or 3; null when DC fast charging or unplugged).",
  charger_pilot_current: "Maximum current signaled by the EVSE/charger pilot signal (A).",
  charger_power: "Current charging power being delivered to the vehicle (kW).",
  charger_voltage: "Current electrical voltage supplied by the charger (V).",
  charging_state: "Current charging status (e.g. Charging, Complete, Disconnected, Stopped, NoPower).",
  conn_charge_cable: "Type of charging cable connected (e.g. SAE, IEC, <invalid>).",
  est_battery_range: "Estimated driving range based on recent driving efficiency (miles).",
  fast_charger_brand: "Brand of the connected DC fast charger (e.g. Tesla, <invalid>).",
  fast_charger_present: "Whether the vehicle is connected to a DC fast charger / Supercharger.",
  fast_charger_type: "Type of DC fast charger connected (e.g. MCSingleWireCAN, CCS, <invalid>).",
  ideal_battery_range: "Ideal driving range based on current battery level (miles).",
  managed_charging_active: "Whether utility or managed charging is currently active.",
  managed_charging_start_time: "Scheduled start time for managed charging, if set.",
  managed_charging_user_canceled: "Whether the user manually canceled managed charging.",
  max_range_charge_counter: "Number of times the vehicle has been charged to max range (100%).",
  minutes_to_full_charge: "Estimated minutes remaining until reaching the configured charge limit.",
  not_enough_power_to_heat: "Whether available charger power is insufficient to heat the battery or cabin.",
  off_peak_charging_enabled: "Whether off-peak scheduled charging is enabled.",
  off_peak_charging_times: "Schedule when off-peak charging applies (e.g. all_week, weekdays).",
  off_peak_hours_end_time: "End time of the off-peak charging window (minutes past midnight).",
  preconditioning_enabled: "Whether scheduled departure preconditioning is enabled.",
  preconditioning_times: "Schedule when preconditioning applies (e.g. all_week, weekdays).",
  scheduled_charging_mode: "Active scheduled charging mode (e.g. Off, StartAt, DepartBy).",
  scheduled_charging_pending: "Whether a scheduled charging session is currently pending.",
  scheduled_charging_start_time: "Scheduled charging start time (Unix timestamp in seconds, if set).",
  scheduled_charging_start_time_app: "Scheduled charging start time configured via app (minutes past midnight).",
  scheduled_departure_time: "Scheduled departure time (Unix timestamp in seconds, if set).",
  scheduled_departure_time_minutes: "Scheduled departure time (minutes past midnight).",
  supercharger_session_trip_planner: "Whether the current Supercharger session is managed by Trip Planner.",
  time_to_full_charge: "Estimated hours remaining until reaching the configured charge limit.",
  timestamp: "Timestamp when the vehicle generated this charge_state snapshot (Unix epoch ms).",
  trip_charging: "Whether trip charging (charging just enough for the planned route) is active.",
  usable_battery_level: "Usable battery level (percentage, 0–100) excluding cold-locked capacity; matches the Tesla mobile app / in-car display.",
  user_charge_enable_request: "Whether the user explicitly requested charging to start or stop.",
};

export function describeChargeStateAttribute(key: string): string {
  return (
    CHARGE_STATE_DESCRIPTIONS[key] ??
    "Additional Tesla Fleet API charge_state attribute."
  );
}

const MILES_TO_KM = 1.609344;

const MILES_ATTRIBUTES = new Set([
  "battery_range",
  "charge_miles_added_ideal",
  "charge_miles_added_rated",
  "est_battery_range",
  "ideal_battery_range",
]);

const MILES_PER_HOUR_ATTRIBUTES = new Set(["charge_rate"]);

function roundTo(value: number, decimals = 1): string {
  return Number(value.toFixed(decimals)).toString();
}

export function formatChargeStateValue(key: string, value: unknown): unknown {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (MILES_ATTRIBUTES.has(key)) {
      const km = value * MILES_TO_KM;
      return `${roundTo(value, 2)} mi (${roundTo(km, 1)} km)`;
    }
    if (MILES_PER_HOUR_ATTRIBUTES.has(key)) {
      const kmh = value * MILES_TO_KM;
      return `${roundTo(value, 2)} mi/h (${roundTo(kmh, 1)} km/h)`;
    }
  }
  return value;
}

export function formatChargeStateAttributes(
  chargeState: Record<string, unknown>,
): ChargeStateAttribute[] {
  return Object.keys(chargeState)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({
      key,
      value: formatChargeStateValue(key, chargeState[key]),
      description: describeChargeStateAttribute(key),
    }));
}
