// The person's own display and notification preferences (DEV-001 release 6
// staging fixes, P4; the owner's decisions on time zones and on notification
// preferences).
//
// Provider-neutral. The client's preferred time zone (client_time_zone, and
// client_set_time_zone, which records the browser's zone once when none is
// recorded, or the zone the client chose) and the person's own notification
// preferences (notification_preferences and notification_set_preference:
// the consultation reminder email, and the attorney's email of new requests
// and consultation reminders, each on unless turned off), each
// read strictly as the database answers it. The database derives the caller
// from the request's own session (no identity argument), checks every value
// again and audits each change. A preference is a display or delivery
// choice only: critical and transactional notifications are always sent,
// and every deadline stays absolute.

import { isTimeZone, knownTimeZones } from "./attorney-schedule.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import { readExact } from "./professional-records.ts";

export type PreferencePort = {
  readonly clientZone: () => Promise<RowsResult>;
  // The command's text outcome, or undefined when it is unknown.
  readonly setClientZone: (
    zone: string,
    onlyIfUnset: boolean,
  ) => Promise<unknown>;
  readonly notificationPreferences: () => Promise<RowsResult>;
  readonly setNotificationPreference: (
    code: PreferenceCode,
    enabled: boolean,
  ) => Promise<unknown>;
};

export type PreferenceSources = {
  readonly port: () => Promise<PreferencePort | null>;
};

export const PREFERENCE_CODES = Object.freeze([
  "consultation_reminders",
  // DEV-001 release 6 staging fixes (P4 completion; addendum 6): the
  // attorney's email switch, "New requests and consultation reminders".
  "attorney_email",
] as const);
export type PreferenceCode = (typeof PREFERENCE_CODES)[number];

// The client's preferred time zone: "set" with the zone, "none" when none is
// recorded (the browser's zone is then saved once), or "unknown" when it
// cannot be read or this account has no client profile (nothing is saved).
export type ClientZoneView =
  | { readonly status: "set"; readonly zone: string }
  | { readonly status: "none" }
  | { readonly status: "unknown" };

const ZONE_UNKNOWN: ClientZoneView = Object.freeze({ status: "unknown" });
const ZONE_NONE: ClientZoneView = Object.freeze({ status: "none" });

export async function resolveClientZone(
  sources: PreferenceSources,
): Promise<ClientZoneView> {
  try {
    const port = await portFrom(sources.port);
    if (port === null) {
      return ZONE_UNKNOWN;
    }
    const rows = rowsOf(await attempt(() => port.clientZone()));
    const fields =
      rows !== null && rows.length === 1
        ? readExact(rows[0], ["timezone_name"])
        : null;
    if (fields === null) {
      return ZONE_UNKNOWN;
    }
    const zone = fields.get("timezone_name");
    if (zone === null) {
      return ZONE_NONE;
    }
    return isTimeZone(zone) && knownTimeZones().includes(zone)
      ? Object.freeze({ status: "set", zone })
      : ZONE_UNKNOWN;
  } catch {
    return ZONE_UNKNOWN;
  }
}

export type PreferenceActionState =
  | { readonly status: "idle" }
  | {
      readonly status:
        "saved" | "unchanged" | "invalid" | "denied" | "unavailable";
    };

export const INITIAL_PREFERENCE_STATE: PreferenceActionState = Object.freeze({
  status: "idle",
});

const STATES: Readonly<Record<string, PreferenceActionState>> = Object.freeze({
  applied: Object.freeze({ status: "saved" }),
  unchanged: Object.freeze({ status: "unchanged" }),
  invalid: Object.freeze({ status: "invalid" }),
  denied: Object.freeze({ status: "denied" }),
});
const UNAVAILABLE: PreferenceActionState = Object.freeze({
  status: "unavailable",
});
const INVALID: PreferenceActionState = STATES.invalid;

function stateOf(answer: unknown): PreferenceActionState {
  return typeof answer === "string" && Object.hasOwn(STATES, answer)
    ? STATES[answer]
    : UNAVAILABLE;
}

// One named text field of a form, exactly once; null otherwise.
function onlyText(formData: unknown, name: string): string | null {
  if (!(formData instanceof FormData)) {
    return null;
  }
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

// The client's preferred time zone, chosen ("timezone"), or the browser's
// saved once ("automatic" = "on": recorded only while none is recorded, so a
// zone the client chose is never replaced).
export async function chooseClientZone(
  sources: PreferenceSources,
  formData: unknown,
): Promise<PreferenceActionState> {
  try {
    const zone = onlyText(formData, "timezone");
    if (
      zone === null ||
      !isTimeZone(zone) ||
      !knownTimeZones().includes(zone)
    ) {
      return INVALID;
    }
    const automatic = onlyText(formData, "automatic") === "on";
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    return stateOf(await attempt(() => port.setClientZone(zone, automatic)));
  } catch {
    return UNAVAILABLE;
  }
}

// The person's own notification preferences: whether each optional
// notification is wanted (on unless turned off).
export type NotificationPreferencesView =
  | {
      readonly status: "ready";
      readonly reminders: boolean;
      readonly attorneyEmail: boolean;
    }
  | { readonly status: "unavailable" };

const PREFERENCES_UNAVAILABLE: NotificationPreferencesView = Object.freeze({
  status: "unavailable",
});

export async function resolveNotificationPreferences(
  sources: PreferenceSources,
): Promise<NotificationPreferencesView> {
  try {
    const port = await portFrom(sources.port);
    if (port === null) {
      return PREFERENCES_UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.notificationPreferences()));
    if (rows === null || rows.length !== PREFERENCE_CODES.length) {
      return PREFERENCES_UNAVAILABLE;
    }
    const wanted = new Map<string, boolean>();
    for (const row of rows) {
      const fields = readExact(row, ["preference_code", "enabled"]);
      const code = fields?.get("preference_code");
      const enabled = fields?.get("enabled");
      if (
        typeof code !== "string" ||
        !PREFERENCE_CODES.some((entry) => entry === code) ||
        typeof enabled !== "boolean" ||
        wanted.has(code)
      ) {
        return PREFERENCES_UNAVAILABLE;
      }
      wanted.set(code, enabled);
    }
    return Object.freeze({
      status: "ready",
      reminders: wanted.get("consultation_reminders") === true,
      attorneyEmail: wanted.get("attorney_email") === true,
    });
  } catch {
    return PREFERENCES_UNAVAILABLE;
  }
}

// One preference turned on or off ("enabled": "on" or "off", exactly once).
async function setPreference(
  sources: PreferenceSources,
  formData: unknown,
  code: PreferenceCode,
): Promise<PreferenceActionState> {
  try {
    const value = onlyText(formData, "enabled");
    if (value !== "on" && value !== "off") {
      return INVALID;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    return stateOf(
      await attempt(() => port.setNotificationPreference(code, value === "on")),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Turns the consultation reminder email on or off (the client's Reminders).
export async function setReminderPreference(
  sources: PreferenceSources,
  formData: unknown,
): Promise<PreferenceActionState> {
  return setPreference(sources, formData, "consultation_reminders");
}

// DEV-001 release 6 staging fixes (P4 completion): the attorney's email
// switch ("New requests and consultation reminders"). Payments, acceptances,
// cancellations and every other essential notification are always sent.
export async function setAttorneyEmailPreference(
  sources: PreferenceSources,
  formData: unknown,
): Promise<PreferenceActionState> {
  return setPreference(sources, formData, "attorney_email");
}
