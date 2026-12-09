// Attorney schedule: availability, Blackouts, calendar and Instant mode
// (MVP-001 S4).
//
// Provider-neutral and injectable: each request hands in its own ports.
// Access is decided afresh on the server for every read and every change by
// the unchanged Security Shell over the trusted session and the trusted
// attorney principal source (the existing attorney workspace access); a
// request without an admitted attorney principal sees no schedule data and
// sends nothing. Every change is one database function called through the
// request's own authenticated session, so the database decides again, on
// locked rows, at aal2 and for the session's own identity, whether the change
// happens, and audits it in the same transaction. Only the database's own
// fixed outcomes are reported.
//
// Server authority (MVP-001 Packet rule 13; TA sections 10, 11 and 24): every
// deadline shown here is a server timestamp read from the database. The
// browser's heartbeat only asks the server to observe the session; it never
// declares availability, and Instant mode can be on only while the server's
// own lease, renewed by those observations, has not passed.
//
// Time zones (PS sections 2.3 and 34): a rule keeps its IANA time zone and
// local times, and the database expands it into UTC instants. A Blackout is
// entered as local times in a chosen time zone and sent as one UTC instant
// each; a local time that does not exist on that date, or occurs twice, in
// that time zone (a daylight-saving change) is refused rather than guessed.
// Nothing here holds a policy value: Instant mode and holds are configured in
// the database, and an unset configuration is reported as not configured.

import {
  resolveAttorneyWorkspaceAccess,
  type AttorneyPrincipalSource,
  type AttorneyWorkspaceStage,
} from "./attorney-access.ts";
import { readFormFields, type FieldErrors } from "./form-operation.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  textField,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isDate,
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
} from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";
// DEV-001 pass 11: the zone arithmetic, shared with the week view.
import { wallClockOf, zonedDateOf } from "./zone-clock.ts";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export const CALENDAR_COLUMNS = Object.freeze([
  "entry_kind",
  "entry_id",
  "starts_at",
  "ends_at",
  "timezone_name",
  "local_date",
  "entry_state",
  "reason_code",
]);
export const RULE_COLUMNS =
  "id, rule_kind, timezone_name, weekday, specific_date, local_start_time, local_end_time, effective_from, effective_until, created_at";
export const BLACKOUT_COLUMNS = "id, starts_at, ends_at, reason_code";
export const INSTANT_STATUS_COLUMNS = Object.freeze([
  "instant_on",
  "intent_expires_at",
  "session_active",
  "session_expires_at",
  "presence_configured",
  "other_sessions_on",
  // DEV-001 release 6 staging fixes (P4, 20261221040000): the derived Talk
  // Now state, its end where known and the next protected start.
  "talk_now_state",
  "state_until",
  "next_protected_start",
]);

// The derived Talk Now states (20261221040000), in precedence order.
export const TALK_NOW_STATES = Object.freeze([
  "offline",
  "away",
  "busy",
  "recovery",
  "schedule_only",
  "not_configured",
  "instant_off",
  "no_fit",
  "available_now",
] as const);
export type TalkNowState = (typeof TALK_NOW_STATES)[number];

// The calendar span shown (local days from today) and the list bounds (the
// database's own abuse bounds).
export const CALENDAR_DAYS = 14;
// Release 6 staging fixes: the calendar read covers the day before the UTC
// date to the day after the span, so the span from today's date in any zone
// (one day either side of the UTC date) lies inside it.
export const CALENDAR_READ_DAYS = CALENDAR_DAYS + 2;
export const MAX_RULES = 200;
export const MAX_BLACKOUTS = 500;

// Request-scoped, unprivileged reads under the database's own-row policies
// and the attorney's own calendar and status functions.
export type AttorneyScheduleReads = {
  readonly calendar: (
    fromDate: string,
    dayCount: number,
  ) => Promise<RowsResult>;
  readonly activeRules: () => Promise<RowsResult>;
  readonly blackoutsEndingAfter: (instant: string) => Promise<RowsResult>;
  readonly instantStatus: () => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (F6): the attorney's own preferred time
  // zone (attorney_time_zone: one row, null when none is recorded).
  readonly timeZone: () => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4): the attorney's own scheduling
  // settings (attorney_scheduling_settings: one row) and, per licensed
  // jurisdiction, the values, options and suggestion that apply
  // (attorney_scheduling_policy).
  readonly schedulingSettings: () => Promise<RowsResult>;
  readonly schedulingPolicy: () => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4, F12): the attorney's own Bookings
  // and held Requests a draft set would newly place outside the hours or
  // inside time off (attorney_availability_impacts). Optional: without it the
  // publish dialog lists none.
  readonly availabilityImpacts?: (
    operations: readonly PublishOperation[],
  ) => Promise<RowsResult>;
};

// One database function's answer as the API reported it: one of its fixed
// outcomes (with the created id where it has one), a database refusal inside
// the call (nothing committed), or unknown.
export type CallAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly value: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type RuleInput = {
  readonly kind: "recurring" | "one_time";
  readonly timezone: string;
  readonly weekday: number | null;
  readonly date: string | null;
  readonly startTime: string;
  readonly endTime: string;
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
};

export type BlackoutInput = {
  readonly startsAt: string;
  readonly endsAt: string;
};

export const CREATE_RULE_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "rate_limited",
]);
export const DEACTIVATE_RULE_OUTCOMES = Object.freeze([
  "deactivated",
  "already_inactive",
  "not_found",
  "denied",
]);
export const CREATE_BLACKOUT_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "rate_limited",
]);
export const REMOVE_BLACKOUT_OUTCOMES = Object.freeze([
  "removed",
  "not_removable",
  "not_found",
  "denied",
]);
export const INSTANT_OUTCOMES = Object.freeze([
  "enabled",
  "disabled",
  "unchanged",
  "no_session",
  "denied",
  "unavailable",
  "invalid",
]);
export const TOUCH_OUTCOMES = Object.freeze([
  "observed",
  "no_session",
  "denied",
]);
export const END_SESSION_OUTCOMES = Object.freeze(["ended", "no_session"]);
// DEV-001 release 6 staging fixes (F6): attorney_set_time_zone's outcomes.
export const TIME_ZONE_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "denied",
]);
// DEV-001 release 6 staging fixes (P4): attorney_set_scheduling_settings's and
// attorney_confirm_response_hours's outcomes.
export const SCHEDULING_SETTINGS_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "not_offered",
  "denied",
]);
export const CONFIRM_HOURS_OUTCOMES = Object.freeze([
  "applied",
  "invalid",
  "denied",
]);

// Request-scoped write port: each call is one database function run for the
// request's own authenticated session. None takes an actor, User or profile.
export type AttorneyScheduleWrites = {
  readonly createRule: (input: RuleInput) => Promise<CallAnswer>;
  readonly deactivateRule: (ruleId: string) => Promise<CallAnswer>;
  readonly createBlackout: (input: BlackoutInput) => Promise<CallAnswer>;
  readonly removeBlackout: (blackoutId: string) => Promise<CallAnswer>;
  readonly setInstant: (enabled: boolean) => Promise<CallAnswer>;
  readonly touchSession: () => Promise<CallAnswer>;
  // DEV-001 release 6 staging fixes (F6): records the attorney's own
  // preferred time zone (attorney_set_time_zone); with onlyIfUnset the
  // browser's zone is saved only when none is recorded yet.
  readonly setTimeZone: (
    zone: string,
    onlyIfUnset: boolean,
  ) => Promise<CallAnswer>;
  // DEV-001 release 6 staging fixes (P4): the attorney's own preparation,
  // recovery and minimum notice (null: Rosuno's setting), and their response
  // hours confirmed (the policy's weekly shape; an empty object: none).
  readonly setSchedulingSettings: (
    preparation: number | null,
    recovery: number | null,
    notice: number | null,
  ) => Promise<CallAnswer>;
  readonly confirmResponseHours: (
    spans: Readonly<Record<string, readonly (readonly [string, string])[]>>,
  ) => Promise<CallAnswer>;
  // DEV-001 release 6 staging fixes (P4, F12): the whole set of changes in one
  // transaction (attorney_publish_availability_set: applied, or refused with
  // "<index>:<outcome>" and nothing applied). Optional: without it a composed
  // change runs its writes one by one as before.
  readonly publishSet?: (
    operations: readonly PublishOperation[],
  ) => Promise<CallAnswer>;
};

// DEV-001 release 6 staging fixes (P4, F12): one change of an availability
// publish set, in the database's own shape.
export type PublishOperation =
  | {
      readonly op: "add_rule";
      readonly rule_kind: "recurring" | "one_time";
      readonly timezone_name: string;
      readonly weekday: number | null;
      readonly specific_date: string | null;
      readonly local_start_time: string;
      readonly local_end_time: string;
      readonly effective_from: string | null;
      readonly effective_until: string | null;
    }
  | { readonly op: "end_rule"; readonly rule_id: string }
  | {
      readonly op: "add_blackout";
      readonly starts_at: string;
      readonly ends_at: string;
      readonly reason_code: null;
    }
  | { readonly op: "remove_blackout"; readonly blackout_id: string }
  | { readonly op: "set_zone"; readonly timezone_name: string };

export const PUBLISH_SET_OUTCOMES = Object.freeze([
  "applied",
  "refused",
  "invalid",
  "denied",
]);

// The most changes one publish set carries (the database's own bound).
export const MAX_PUBLISH_OPERATIONS = 100;

export type AttorneyScheduleSources = {
  readonly session: ServerSessionSource;
  readonly attorney: AttorneyPrincipalSource;
  readonly reads: () => Promise<AttorneyScheduleReads | null>;
  readonly writes: () => Promise<AttorneyScheduleWrites | null>;
  readonly clock: () => number;
};

// ---------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------

const DAY_MS = 86400000;
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

// The IANA time zones this runtime knows, for the time zone choice. The
// database validates every submitted zone again on its own.
export function knownTimeZones(): readonly string[] {
  try {
    const zones = Intl.supportedValuesOf("timeZone");
    return Object.freeze(
      zones.includes("UTC") ? [...zones] : ["UTC", ...zones],
    );
  } catch {
    return Object.freeze(["UTC"]);
  }
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64 || !ZONE.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// The one UTC instant (ISO 8601) at which a local date and HH:MM time occur
// in an IANA zone, or null when that local time does not occur there (a
// daylight-saving gap) or occurs twice (an overlap), or the input is
// malformed. The offsets in force a day before and a day after are the
// candidates, as the database's own expansion does.
export function zonedInstant(
  date: string,
  time: string,
  zone: string,
): string | null {
  if (!isDate(date) || !isLocalTime(time) || !isTimeZone(zone)) {
    return null;
  }
  const [hours, minutes] = time.split(":").map(Number);
  const local =
    Date.parse(`${date}T00:00:00Z`) + (hours * 60 + minutes) * 60000;
  const before = wallClockOf(local - DAY_MS, zone);
  const after = wallClockOf(local + DAY_MS, zone);
  if (before === null || after === null) {
    return null;
  }
  const candidates = [
    local - (before - (local - DAY_MS)),
    local - (after - (local + DAY_MS)),
  ].filter((candidate) => wallClockOf(candidate, zone) === local);
  const distinct = [...new Set(candidates)];
  return distinct.length === 1 ? new Date(distinct[0]).toISOString() : null;
}

// DEV-001 release 6 staging fixes (F6): the zone the attorney's hours are
// kept in: the latest active rule's own zone (rules are read oldest first),
// or null without hours. Each rule keeps its own zone; nothing rewrites it.
export function ruleZoneOf(rules: readonly RuleView[]): string | null {
  return rules[rules.length - 1]?.timezone ?? null;
}

// The zone the attorney's schedule is shown in (its "today" and calendar):
// the attorney's preferred time zone, else the zone their hours are kept
// in, else UTC.
export function displayZoneOf(
  rules: readonly RuleView[],
  preferred: string | null = null,
): string {
  return preferred ?? ruleZoneOf(rules) ?? "UTC";
}

// The attorney's preferred time zone as attorney_time_zone answers it: the
// zone when one is recorded and this runtime knows it, null when none is
// recorded or the answer cannot be read (a display preference: the schedule
// is then shown in its hours' zone, as before).
export function preferredZoneOf(answer: unknown): string | null {
  const rows = rowsOf(answer);
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const zone = readExact(rows[0], ["timezone_name"])?.get("timezone_name");
  return isTimeZone(zone) && knownTimeZones().includes(zone) ? zone : null;
}

// DEV-001 release 5 (pass 16e; hosted E2E D5): whether weekly hours are set:
// an active weekly (recurring) rule, as the schedule page's weekly switches
// show them. A date's extra hours (a one-time rule) are not weekly hours.
export function hasWeeklyHours(rules: readonly RuleView[]): boolean {
  return rules.some((rule) => rule.kind === "recurring");
}

const LOCAL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function isLocalTime(value: unknown): value is string {
  return typeof value === "string" && LOCAL_TIME.test(value);
}

// ---------------------------------------------------------------------------
// Read model
// ---------------------------------------------------------------------------

// DEV-001 release 6 staging fixes (P4): also a live or accepted Talk Now
// Consultation, and the preparation before and the recovery after a
// commitment (no client identity). DEV-001 release 6 staging fixes (P3,
// 20261224010000): and an active time change's held new time (state
// "pending"; no client identity).
export const ENTRY_KINDS = Object.freeze([
  "window",
  "blackout",
  "hold",
  "booking",
  "consultation",
  "preparation",
  "recovery",
  "time_change",
] as const);
export type EntryKind = (typeof ENTRY_KINDS)[number];

export type CalendarEntry = {
  readonly kind: EntryKind;
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
  // The rule's time zone (availability windows only).
  readonly timezone: string | null;
  readonly localDate: string | null;
  readonly state: string;
};

export type RuleView = {
  readonly id: string;
  readonly kind: "recurring" | "one_time";
  readonly timezone: string;
  readonly weekday: number | null;
  readonly date: string | null;
  readonly startTime: string;
  readonly endTime: string;
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
};

export type BlackoutView = {
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly removable: boolean;
};

export type InstantView = {
  readonly on: boolean;
  // DEV-001 release 6 staging fixes (P4): the derived Talk Now state (null
  // when the database reports none), its end and the next protected start.
  readonly state: TalkNowState | null;
  readonly stateUntil: string | null;
  readonly nextProtectedStart: string | null;
  // The server's own deadline for Instant mode, when it is on.
  readonly expiresAt: string | null;
  readonly sessionActive: boolean;
  readonly configured: boolean;
  readonly otherSessionsOn: number;
};

export type ScheduleView =
  | {
      readonly status: "ready";
      readonly stage: AttorneyWorkspaceStage;
      readonly today: string;
      readonly displayZone: string;
      // DEV-001 release 6 staging fixes (F6): the attorney's preferred time
      // zone (null when none is recorded) and the zone their hours are kept
      // in (null without hours).
      readonly preferredZone: string | null;
      readonly ruleZone: string | null;
      // DEV-001 release 4 (pass 14b): the server clock reading the view was
      // read at, and today's date in the display zone.
      readonly now: number;
      readonly localToday: string;
      readonly calendar: readonly CalendarEntry[];
      readonly rules: readonly RuleView[];
      readonly blackouts: readonly BlackoutView[];
      // Null when the database reports no Instant status for this session.
      readonly instant: InstantView | null;
    }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

const SIGN_IN_REQUIRED = Object.freeze({ status: "sign-in-required" } as const);
const DENIED = Object.freeze({ status: "denied" } as const);
const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);

// One calendar row read strictly (MVP-001 S11 pass 2B: also read by the
// attorney's week view).
export function readCalendarEntry(row: unknown): CalendarEntry | null {
  const fields = readExact(row, CALENDAR_COLUMNS);
  if (fields === null) {
    return null;
  }
  const kind = fields.get("entry_kind");
  const id = fields.get("entry_id");
  const startsAt = fields.get("starts_at");
  const endsAt = fields.get("ends_at");
  const timezone = fields.get("timezone_name");
  const localDate = fields.get("local_date");
  const state = fields.get("entry_state");
  if (
    !isOneOf(ENTRY_KINDS, kind) ||
    !isUuid(id) ||
    !isTimestamp(startsAt) ||
    !isTimestamp(endsAt) ||
    Date.parse(startsAt) >= Date.parse(endsAt) ||
    typeof state !== "string" ||
    (kind === "window") !== isTimeZone(timezone) ||
    (kind === "window") !== isDate(localDate)
  ) {
    return null;
  }
  return Object.freeze({
    kind,
    id,
    startsAt,
    endsAt,
    timezone: kind === "window" ? (timezone as string) : null,
    localDate: kind === "window" ? (localDate as string) : null,
    state,
  });
}

// "09:00:00" (PostgreSQL time) as "09:00"; "24:00:00" stays "24:00".
function hoursMinutes(value: unknown): string | null {
  return typeof value === "string" &&
    /^(?:[01]\d|2[0-4]):[0-5]\d:00$/.test(value)
    ? value.slice(0, 5)
    : null;
}

function readRule(row: unknown): RuleView | null {
  const fields = readExact(row, RULE_COLUMNS.split(", "));
  if (fields === null) {
    return null;
  }
  const id = fields.get("id");
  const kind = fields.get("rule_kind");
  const timezone = fields.get("timezone_name");
  const weekday = fields.get("weekday");
  const date = fields.get("specific_date");
  const startTime = hoursMinutes(fields.get("local_start_time"));
  const endTime = hoursMinutes(fields.get("local_end_time"));
  const from = fields.get("effective_from");
  const until = fields.get("effective_until");
  if (
    !isUuid(id) ||
    !isOneOf(["recurring", "one_time"] as const, kind) ||
    !isTimeZone(timezone) ||
    startTime === null ||
    endTime === null
  ) {
    return null;
  }
  if (kind === "recurring") {
    if (
      !Number.isSafeInteger(weekday) ||
      (weekday as number) < 1 ||
      (weekday as number) > 7 ||
      date !== null ||
      !isDate(from) ||
      !(until === null || isDate(until))
    ) {
      return null;
    }
  } else if (
    weekday !== null ||
    !isDate(date) ||
    from !== null ||
    until !== null
  ) {
    return null;
  }
  return Object.freeze({
    id,
    kind,
    timezone,
    weekday: kind === "recurring" ? (weekday as number) : null,
    date: kind === "one_time" ? (date as string) : null,
    startTime,
    endTime,
    effectiveFrom: kind === "recurring" ? (from as string) : null,
    effectiveUntil: kind === "recurring" ? (until as string | null) : null,
  });
}

function readBlackout(row: unknown, now: number): BlackoutView | null {
  const fields = readExact(row, BLACKOUT_COLUMNS.split(", "));
  const id = fields?.get("id");
  const startsAt = fields?.get("starts_at");
  const endsAt = fields?.get("ends_at");
  if (
    fields === null ||
    !isUuid(id) ||
    !isTimestamp(startsAt) ||
    !isTimestamp(endsAt) ||
    Date.parse(startsAt) >= Date.parse(endsAt)
  ) {
    return null;
  }
  return Object.freeze({
    id,
    startsAt,
    endsAt,
    removable: Date.parse(startsAt) > now,
  });
}

function readInstant(rows: readonly unknown[]): InstantView | null | undefined {
  if (rows.length === 0) {
    return null;
  }
  if (rows.length !== 1) {
    return undefined;
  }
  const fields = readExact(rows[0], INSTANT_STATUS_COLUMNS);
  if (fields === null) {
    return undefined;
  }
  const on = fields.get("instant_on");
  const expiresAt = fields.get("intent_expires_at");
  const sessionActive = fields.get("session_active");
  const sessionExpires = fields.get("session_expires_at");
  const configured = fields.get("presence_configured");
  const others = fields.get("other_sessions_on");
  const state = fields.get("talk_now_state");
  const stateUntil = fields.get("state_until");
  const next = fields.get("next_protected_start");
  if (
    (state !== null && !isOneOf(TALK_NOW_STATES, state)) ||
    (stateUntil !== null && !isTimestamp(stateUntil)) ||
    (next !== null && !isTimestamp(next))
  ) {
    return undefined;
  }
  if (
    typeof on !== "boolean" ||
    typeof sessionActive !== "boolean" ||
    typeof configured !== "boolean" ||
    !Number.isSafeInteger(others) ||
    (others as number) < 0 ||
    (on ? !isTimestamp(expiresAt) : expiresAt !== null) ||
    (sessionActive ? !isTimestamp(sessionExpires) : sessionExpires !== null) ||
    (on && !sessionActive)
  ) {
    return undefined;
  }
  return Object.freeze({
    on,
    expiresAt: on ? (expiresAt as string) : null,
    sessionActive,
    configured,
    otherSessionsOn: others as number,
    state: state as TalkNowState | null,
    stateUntil: stateUntil as string | null,
    nextProtectedStart: next as string | null,
  });
}

// Reads the attorney's own schedule for the current request. It never
// throws: anything that fails, cannot be read, or does not add up is
// unavailable, and nothing is shown without the attorney principal.
export async function resolveAttorneySchedule(
  sources: AttorneyScheduleSources,
): Promise<ScheduleView> {
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status === "sign-in-required") {
      return SIGN_IN_REQUIRED;
    }
    if (access.status === "denied") {
      return DENIED;
    }
    if (access.status !== "granted") {
      return UNAVAILABLE;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const now = sources.clock();
    if (!Number.isFinite(now)) {
      return UNAVAILABLE;
    }
    const today = new Date(now).toISOString().slice(0, 10);
    // The first read after a sign-in step-up or a cold start can run past its
    // deadline; one repeat of the reads (never of a write) settles it.
    const readAll = () =>
      Promise.all([
        attempt(() => reads.calendar(addDays(today, -1), CALENDAR_READ_DAYS)),
        attempt(() => reads.activeRules()),
        attempt(() => reads.blackoutsEndingAfter(new Date(now).toISOString())),
        attempt(() => reads.instantStatus()),
        attempt(() => reads.timeZone()),
      ]);
    let answers = await readAll();
    if (answers.slice(0, 4).some((answer) => rowsOf(answer) === null)) {
      answers = await readAll();
    }
    const [calendarAnswer, ruleAnswer, blackoutAnswer, instantAnswer, zone] =
      answers;
    const [calendarRows, ruleRows, blackoutRows, instantRows] = [
      calendarAnswer,
      ruleAnswer,
      blackoutAnswer,
      instantAnswer,
    ].map(rowsOf);
    if (
      calendarRows === null ||
      ruleRows === null ||
      blackoutRows === null ||
      instantRows === null ||
      ruleRows.length > MAX_RULES ||
      blackoutRows.length > MAX_BLACKOUTS
    ) {
      return UNAVAILABLE;
    }
    const calendar = calendarRows.map(readCalendarEntry);
    const rules = ruleRows.map(readRule);
    const blackouts = blackoutRows.map((row) => readBlackout(row, now));
    const instant = readInstant(instantRows);
    if (
      calendar.includes(null) ||
      rules.includes(null) ||
      blackouts.includes(null) ||
      instant === undefined
    ) {
      return UNAVAILABLE;
    }
    const ruleViews = rules as RuleView[];
    const preferredZone = preferredZoneOf(zone);
    const displayZone = displayZoneOf(ruleViews, preferredZone);
    const local = localToday(now, displayZone);
    return Object.freeze({
      status: "ready",
      stage: access.stage,
      today,
      displayZone,
      preferredZone,
      ruleZone: ruleZoneOf(ruleViews),
      now,
      localToday: local,
      calendar: Object.freeze(
        calendarSpanOf(calendar as CalendarEntry[], local),
      ),
      rules: Object.freeze(ruleViews),
      blackouts: Object.freeze(blackouts as BlackoutView[]),
      instant,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// Release 6 staging fixes: the calendar's span starts on today's date in the
// attorney's zone (localToday, as D3 does for a rule's first date), never on
// the UTC date, so an evening's own open times in a zone behind UTC are in
// it. Open times are kept by their local date (from that date, CALENDAR_DAYS
// days); Blackouts, Holds and Bookings by the span the database itself uses
// for a read from that date (from the day before to the day after the span).
export function calendarSpanOf(
  entries: readonly CalendarEntry[],
  from: string,
): readonly CalendarEntry[] {
  const until = addDays(from, CALENDAR_DAYS);
  const lo = Date.parse(`${addDays(from, -1)}T00:00:00Z`);
  const hi = Date.parse(`${addDays(until, 1)}T00:00:00Z`);
  return entries.filter((entry) =>
    entry.kind === "window"
      ? entry.localDate !== null &&
        entry.localDate >= from &&
        entry.localDate < until
      : Date.parse(entry.startsAt) < hi && Date.parse(entry.endsAt) > lo,
  );
}

// DEV-001 pass 11 (PASS3 N-A3): the zone the schedule is shown in, read alone
// for the week view: the attorney's own active rules, after the same
// admission as the schedule read; null when it cannot be read or does not
// add up (the week view then stays in UTC and says so).
export async function resolveScheduleZone(
  sources: AttorneyScheduleSources,
): Promise<string | null> {
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status !== "granted") {
      return null;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return null;
    }
    const [ruleAnswer, zone] = await Promise.all([
      attempt(() => reads.activeRules()),
      attempt(() => reads.timeZone()),
    ]);
    const rows = rowsOf(ruleAnswer);
    if (rows === null || rows.length > MAX_RULES) {
      return null;
    }
    const rules = rows.map(readRule);
    if (rules.includes(null)) {
      return null;
    }
    return displayZoneOf(rules as RuleView[], preferredZoneOf(zone));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

// The database outcomes a change can report to the attorney ("not_configured"
// is the Instant switch's answer when its configuration is unset).
export const SCHEDULE_OUTCOMES = Object.freeze([
  "rule_created",
  "rule_deactivated",
  "rule_already_inactive",
  "blackout_created",
  "blackout_removed",
  "blackout_not_removable",
  "not_found",
  "rate_limited",
  "instant_enabled",
  "instant_disabled",
  "instant_unchanged",
  "no_session",
  "not_configured",
  // DEV-001 release 4 (pass 14b): the composed changes' outcomes.
  "hours_saved",
  "hours_copied",
  "day_closed",
  "date_hours_set",
  "time_off_added",
  "zone_changed",
  "partly_saved",
  // DEV-001 release 6 staging fixes (F6): the preferred time zone.
  "zone_preference_saved",
  "zone_preference_unchanged",
  // DEV-001 release 6 staging fixes (P4): the booking settings and the
  // response hours.
  "settings_saved",
  "settings_unchanged",
  "settings_not_offered",
  "response_hours_confirmed",
  // DEV-001 release 6 staging fixes (P4, F12): a draft published as one set.
  "changes_published",
] as const);
export type ScheduleOutcome = (typeof SCHEDULE_OUTCOMES)[number];

export type ScheduleActionState =
  | { readonly status: "idle" }
  | { readonly status: "invalid"; readonly fieldErrors: FieldErrors }
  | { readonly status: "outcome"; readonly outcome: ScheduleOutcome }
  | { readonly status: "unconfirmed" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  // DEV-001 release 6 staging fixes (P4, F12): a composed change kept as a
  // draft (nothing sent): its operations and the outcome it will have.
  | {
      readonly status: "draft";
      readonly outcome: ScheduleOutcome;
      readonly operations: readonly PublishOperation[];
    }
  | StepUpRequired;

export const INITIAL_SCHEDULE_STATE: ScheduleActionState = Object.freeze({
  status: "idle",
});

const UNCONFIRMED = Object.freeze({ status: "unconfirmed" } as const);

function invalid(fieldErrors: Record<string, readonly string[]>) {
  return Object.freeze({
    status: "invalid",
    fieldErrors: Object.freeze(fieldErrors),
  } as const);
}

function outcomeState(outcome: ScheduleOutcome): ScheduleActionState {
  return Object.freeze({ status: "outcome", outcome });
}

const REJECTED_BY_DATABASE = invalid({
  submit: [
    "The schedule could not accept this change. Check it and try again.",
  ],
});

// Admits the request's attorney principal, then hands the write port to the
// change. Nothing is sent without the principal.
async function withWrites(
  sources: AttorneyScheduleSources,
  change: (writes: AttorneyScheduleWrites) => Promise<ScheduleActionState>,
): Promise<ScheduleActionState> {
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status === "sign-in-required") {
      return SIGN_IN_REQUIRED;
    }
    if (access.status === "denied") {
      return DENIED;
    }
    if (access.status !== "granted") {
      return UNAVAILABLE;
    }
    const writes = await portFrom(sources.writes);
    return writes === null ? UNAVAILABLE : await change(writes);
  } catch {
    return UNAVAILABLE;
  }
}

// Maps one answer through the change's own table of outcomes. "denied" is
// always a refusal; a database rejection inside the call committed nothing;
// anything unknown is unconfirmed.
function settle(
  answer: unknown,
  table: Readonly<Record<string, ScheduleActionState>>,
): ScheduleActionState {
  const fields = readExact(answer, ["kind", "outcome", "value"]);
  if (fields?.get("kind") === "answer") {
    const outcome = fields.get("outcome");
    if (outcome === "denied") {
      return DENIED;
    }
    if (typeof outcome === "string" && Object.hasOwn(table, outcome)) {
      return table[outcome];
    }
    return UNCONFIRMED;
  }
  return readExact(answer, ["kind"])?.get("kind") === "rejected"
    ? REJECTED_BY_DATABASE
    : UNCONFIRMED;
}

function field(
  fields: ReadonlyMap<string, string>,
  name: string,
): string | null {
  return textField(fields.get(name), 64);
}

// A recurring or one-time availability rule from the submitted form.
export function readRuleForm(
  formData: FormData,
  today: string,
):
  | { readonly ok: true; readonly input: RuleInput }
  | ReturnType<typeof invalid> {
  const fields = readFormFields(formData);
  const errors: Record<string, string[]> = {};
  const kind = field(fields, "kind");
  const timezone = field(fields, "timezone");
  const startTime = field(fields, "start_time");
  const endTime = field(fields, "end_time");
  if (kind !== "recurring" && kind !== "one_time") {
    errors.kind = ["Choose a weekly or a single-date rule."];
  }
  if (!isTimeZone(timezone) || !knownTimeZones().includes(timezone)) {
    errors.timezone = ["Choose a time zone from the list."];
  }
  const endOk = isLocalTime(endTime) || endTime === "24:00";
  if (!isLocalTime(startTime)) {
    errors.start_time = ["Enter a start time as HH:MM."];
  }
  if (!endOk) {
    errors.end_time = ["Enter an end time as HH:MM."];
  } else if (isLocalTime(startTime) && (endTime as string) <= startTime) {
    errors.end_time = ["The end time must be after the start time."];
  }
  let weekday: number | null = null;
  let date: string | null = null;
  let effectiveFrom: string | null = null;
  let effectiveUntil: string | null = null;
  if (kind === "recurring") {
    const day = field(fields, "weekday");
    weekday = day !== null && /^[1-7]$/.test(day) ? Number(day) : null;
    if (weekday === null) {
      errors.weekday = ["Choose a day of the week."];
    }
    const from = field(fields, "effective_from");
    effectiveFrom = from === "" ? today : from;
    if (!isDate(effectiveFrom)) {
      errors.effective_from = ["Enter the first date as YYYY-MM-DD."];
    }
    const until = field(fields, "effective_until");
    effectiveUntil = until === "" ? null : until;
    if (
      effectiveUntil !== null &&
      (!isDate(effectiveUntil) ||
        (isDate(effectiveFrom) && effectiveUntil < effectiveFrom))
    ) {
      errors.effective_until = [
        "Enter a last date on or after the first date, or leave it empty.",
      ];
    }
  } else if (kind === "one_time") {
    date = field(fields, "date");
    if (!isDate(date)) {
      errors.date = ["Enter the date as YYYY-MM-DD."];
    }
  }
  if (Object.keys(errors).length > 0) {
    return invalid(errors);
  }
  return Object.freeze({
    ok: true,
    input: Object.freeze({
      kind: kind as RuleInput["kind"],
      timezone: timezone as string,
      weekday,
      date,
      startTime: startTime as string,
      endTime: endTime as string,
      effectiveFrom: kind === "recurring" ? effectiveFrom : null,
      effectiveUntil: kind === "recurring" ? effectiveUntil : null,
    }),
  });
}

const DST_MESSAGE =
  "This time does not exist, or occurs twice, on that date in this time zone (a daylight-saving change). Choose another time.";

// A Blackout from local dates and times in a chosen time zone.
export function readBlackoutForm(
  formData: FormData,
  now: number,
):
  | { readonly ok: true; readonly input: BlackoutInput }
  | ReturnType<typeof invalid> {
  const fields = readFormFields(formData);
  const errors: Record<string, string[]> = {};
  const timezone = field(fields, "timezone");
  if (!isTimeZone(timezone) || !knownTimeZones().includes(timezone)) {
    errors.timezone = ["Choose a time zone from the list."];
    return invalid(errors);
  }
  const instantOf = (prefix: "start" | "end") => {
    const date = field(fields, `${prefix}_date`);
    const time = field(fields, `${prefix}_time`);
    if (!isDate(date)) {
      errors[`${prefix}_date`] = ["Enter the date as YYYY-MM-DD."];
      return null;
    }
    if (!isLocalTime(time)) {
      errors[`${prefix}_time`] = ["Enter the time as HH:MM."];
      return null;
    }
    const instant = zonedInstant(date, time, timezone);
    if (instant === null) {
      errors[`${prefix}_time`] = [DST_MESSAGE];
    }
    return instant;
  };
  const startsAt = instantOf("start");
  const endsAt = instantOf("end");
  if (startsAt !== null && endsAt !== null) {
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      errors.end_time = ["The end must be after the start."];
    } else if (Date.parse(endsAt) <= now) {
      errors.end_time = ["The end must be in the future."];
    }
  }
  if (Object.keys(errors).length > 0 || startsAt === null || endsAt === null) {
    return invalid(errors);
  }
  return Object.freeze({
    ok: true,
    input: Object.freeze({ startsAt, endsAt }),
  });
}

export async function createAvailabilityRule(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  // Release 6 staging fixes: a weekly rule with no first date starts today
  // in the rule's own time zone (the attorney's), never on the UTC date: an
  // evening rule in Arizona otherwise started the next day.
  const zone = field(readFormFields(formData), "timezone");
  const read = readRuleForm(
    formData,
    localToday(sources.clock(), isTimeZone(zone) ? zone : null),
  );
  if (!("ok" in read)) {
    return read;
  }
  // DEV-001 release 6 staging fixes (P4, F12): in the editor, "Add hours"
  // and "Add extra hours" are draft changes too (nothing is sent until the
  // set is published).
  if (isDraft(formData)) {
    return draftState(
      [{ kind: "create-rule", input: read.input }],
      "rule_created",
    );
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.createRule(read.input)), {
      created: outcomeState("rule_created"),
      rate_limited: outcomeState("rate_limited"),
      invalid: REJECTED_BY_DATABASE,
    }),
  );
}

function idFrom(formData: FormData, name: string): string | null {
  const value = readFormFields(formData).get(name);
  return isUuid(value) ? value : null;
}

export async function deactivateAvailabilityRule(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const ruleId = idFrom(formData, "rule");
  if (ruleId === null) {
    return outcomeState("not_found");
  }
  // DEV-001 release 6 staging fixes (P4, F12): a single removal in the
  // editor is a draft change.
  if (isDraft(formData)) {
    return draftState([{ kind: "end-rule", ruleId }], "rule_deactivated");
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.deactivateRule(ruleId)), {
      deactivated: outcomeState("rule_deactivated"),
      already_inactive: outcomeState("rule_already_inactive"),
      not_found: outcomeState("not_found"),
    }),
  );
}

export async function createBlackout(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const read = readBlackoutForm(formData, sources.clock());
  if (!("ok" in read)) {
    return read;
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.createBlackout(read.input)), {
      created: outcomeState("blackout_created"),
      rate_limited: outcomeState("rate_limited"),
      invalid: REJECTED_BY_DATABASE,
    }),
  );
}

export async function removeBlackout(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const blackoutId = idFrom(formData, "blackout");
  if (blackoutId === null) {
    return outcomeState("not_found");
  }
  // DEV-001 release 6 staging fixes (P4, F12): a single removal in the
  // editor is a draft change.
  if (isDraft(formData)) {
    return draftState(
      [{ kind: "remove-blackout", blackoutId }],
      "blackout_removed",
    );
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.removeBlackout(blackoutId)), {
      removed: outcomeState("blackout_removed"),
      not_removable: outcomeState("blackout_not_removable"),
      not_found: outcomeState("not_found"),
    }),
  );
}

export async function switchInstantMode(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const intent = readFormFields(formData).get("instant");
  if (intent !== "on" && intent !== "off") {
    return invalid({ submit: ["Choose to turn Talk Now on or off."] });
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.setInstant(intent === "on")), {
      enabled: outcomeState("instant_enabled"),
      disabled: outcomeState("instant_disabled"),
      unchanged: outcomeState("instant_unchanged"),
      no_session: outcomeState("no_session"),
      unavailable: outcomeState("not_configured"),
      invalid: REJECTED_BY_DATABASE,
    }),
  );
}

// DEV-001 release 6 staging fixes (F6): the attorney's preferred time zone.
// Choosing one records it and nothing else: the attorney's hours keep their
// own zone (moving them is moveScheduleZone, asked separately). With
// "automatic" (the browser's zone, saved when the attorney opens their
// workspace with none recorded) an existing preference is never replaced.
// The database checks the zone again (a pg_timezone_names name).
export async function chooseTimeZone(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const timezone = zoneField(fields);
  if (timezone === null) {
    return NO_ZONE;
  }
  const automatic = fields.get("automatic") === "on";
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.setTimeZone(timezone, automatic)), {
      applied: outcomeState("zone_preference_saved"),
      unchanged: outcomeState("zone_preference_unchanged"),
      invalid: NO_ZONE,
    }),
  );
}

// The attorney's own preferred time zone for the workspace frame: "set" with
// the zone, "none" when none is recorded (the browser's zone is then saved
// once), or "unknown" when it cannot be read (nothing is saved). The
// database answers only the caller's own preference.
export type PreferredZoneView =
  | { readonly status: "set"; readonly zone: string }
  | { readonly status: "none" }
  | { readonly status: "unknown" };

const ZONE_UNKNOWN: PreferredZoneView = Object.freeze({ status: "unknown" });

export async function resolvePreferredZone(
  sources: AttorneyScheduleSources,
): Promise<PreferredZoneView> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return ZONE_UNKNOWN;
    }
    const answer = await attempt(() => reads.timeZone());
    const rows = rowsOf(answer);
    const fields =
      rows !== null && rows.length === 1
        ? readExact(rows[0], ["timezone_name"])
        : null;
    if (fields === null) {
      return ZONE_UNKNOWN;
    }
    if (fields.get("timezone_name") === null) {
      return Object.freeze({ status: "none" });
    }
    const zone = preferredZoneOf(answer);
    return zone === null
      ? ZONE_UNKNOWN
      : Object.freeze({ status: "set", zone });
  } catch {
    return ZONE_UNKNOWN;
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 4 (pass 14b; Attorney.dc.html Availability & pricing): the
// month calendar's read and the availability tool's composed changes
// ---------------------------------------------------------------------------

// The most local days one calendar read covers (the database's own bound),
// and the most a composed read spans (a month's six weeks fit in two reads).
export const CALENDAR_CALL_DAYS = 31;
export const MAX_CALENDAR_SPAN = 62;

const ISO_DAY_MS = 86400000;

// A date (YYYY-MM-DD) moved by whole days.
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * ISO_DAY_MS)
    .toISOString()
    .slice(0, 10);
}

// The ISO weekday (1 Monday to 7 Sunday) of a date.
export function isoWeekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

// The attorney's own calendar for dayCount local days from fromDate (at most
// MAX_CALENDAR_SPAN, read as consecutive spans of at most CALENDAR_CALL_DAYS,
// the database's own bound), after the same admission as the schedule read.
// An entry around both spans is answered by both and kept once. Null when
// anything cannot be read or does not add up; nothing is shown without the
// attorney principal.
export async function resolveScheduleCalendar(
  sources: AttorneyScheduleSources,
  fromDate: string,
  dayCount: number,
): Promise<readonly CalendarEntry[] | null> {
  try {
    if (
      !isDate(fromDate) ||
      !Number.isSafeInteger(dayCount) ||
      dayCount < 1 ||
      dayCount > MAX_CALENDAR_SPAN
    ) {
      return null;
    }
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status !== "granted") {
      return null;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return null;
    }
    const spans: (readonly [string, number])[] = [];
    for (let offset = 0; offset < dayCount; offset += CALENDAR_CALL_DAYS) {
      spans.push([
        addDays(fromDate, offset),
        Math.min(CALENDAR_CALL_DAYS, dayCount - offset),
      ]);
    }
    const answers = (
      await Promise.all(
        spans.map(([from, days]) => attempt(() => reads.calendar(from, days))),
      )
    ).map(rowsOf);
    const kept = new Map<string, CalendarEntry>();
    for (const rows of answers) {
      if (rows === null) {
        return null;
      }
      for (const row of rows) {
        const entry = readCalendarEntry(row);
        if (entry === null) {
          return null;
        }
        kept.set(`${entry.kind}:${entry.id}:${entry.startsAt}`, entry);
      }
    }
    return Object.freeze(
      [...kept.values()].sort(
        (a, b) =>
          Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
          (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
    );
  } catch {
    return null;
  }
}

// Today's date in a zone by the schedule sources' own server clock (the
// Calendar's Today and default date); null when the clock or zone is not
// usable. It reads nothing else and reveals nothing.
export function scheduleTodayOf(
  sources: AttorneyScheduleSources,
  zone: string,
): string | null {
  try {
    const now = sources.clock();
    return Number.isFinite(now) ? zonedDateOf(now, zone) : null;
  } catch {
    return null;
  }
}

// The composed changes' own outcomes: each is a sequence of the existing
// writes (attorney_create_availability_rule,
// attorney_deactivate_availability_rule, attorney_create_blackout), and
// "partly_saved" says that a later write did not go through after an earlier
// one did (nothing is rolled back; the attorney sees the schedule as saved).
export const COMPOSED_OUTCOMES = Object.freeze([
  "hours_saved",
  "hours_copied",
  "day_closed",
  "date_hours_set",
  "time_off_added",
  "zone_changed",
  "partly_saved",
] as const);

// The most active rules a time zone move re-creates in one change.
export const MAX_ZONE_MOVE = 60;

// Admits the request's attorney principal once, then hands both ports to the
// composed change. Nothing is read or sent without the principal.
async function withPorts(
  sources: AttorneyScheduleSources,
  change: (
    writes: AttorneyScheduleWrites,
    reads: AttorneyScheduleReads,
  ) => Promise<ScheduleActionState>,
): Promise<ScheduleActionState> {
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status === "sign-in-required") {
      return SIGN_IN_REQUIRED;
    }
    if (access.status === "denied") {
      return DENIED;
    }
    if (access.status !== "granted") {
      return UNAVAILABLE;
    }
    const writes = await portFrom(sources.writes);
    const reads = await portFrom(sources.reads);
    if (writes === null || reads === null) {
      return UNAVAILABLE;
    }
    return await change(writes, reads);
  } catch {
    return UNAVAILABLE;
  }
}

// The attorney's own active rules, read strictly, or null.
async function activeRulesOf(
  reads: AttorneyScheduleReads,
): Promise<readonly RuleView[] | null> {
  const rows = rowsOf(await attempt(() => reads.activeRules()));
  if (rows === null || rows.length > MAX_RULES) {
    return null;
  }
  const rules = rows.map(readRule);
  return rules.includes(null) ? null : (rules as RuleView[]);
}

type Step =
  | { readonly kind: "create-rule"; readonly input: RuleInput }
  | { readonly kind: "end-rule"; readonly ruleId: string }
  | { readonly kind: "create-blackout"; readonly input: BlackoutInput }
  | { readonly kind: "remove-blackout"; readonly blackoutId: string };

const STEP_ANSWERS: Readonly<
  Record<Step["kind"], Readonly<Record<string, ScheduleActionState>>>
> = Object.freeze({
  "create-rule": {
    created: outcomeState("rule_created"),
    rate_limited: outcomeState("rate_limited"),
    invalid: REJECTED_BY_DATABASE,
  },
  "end-rule": {
    deactivated: outcomeState("rule_deactivated"),
    // Already gone: what this step wanted is true.
    already_inactive: outcomeState("rule_already_inactive"),
    not_found: outcomeState("not_found"),
  },
  "create-blackout": {
    created: outcomeState("blackout_created"),
    rate_limited: outcomeState("rate_limited"),
    invalid: REJECTED_BY_DATABASE,
  },
  "remove-blackout": {
    removed: outcomeState("blackout_removed"),
    not_removable: outcomeState("blackout_not_removable"),
    not_found: outcomeState("not_found"),
  },
});

const STEP_DONE: Readonly<Record<Step["kind"], readonly string[]>> =
  Object.freeze({
    "create-rule": ["rule_created"],
    "end-rule": ["rule_deactivated", "rule_already_inactive"],
    "create-blackout": ["blackout_created"],
    "remove-blackout": ["blackout_removed"],
  });

// DEV-001 release 6 staging fixes (P4, F12): a step as a publish set
// operation.
export function operationOf(step: Step): PublishOperation {
  switch (step.kind) {
    case "create-rule":
      return Object.freeze({
        op: "add_rule",
        rule_kind: step.input.kind,
        timezone_name: step.input.timezone,
        weekday: step.input.weekday,
        specific_date: step.input.date,
        local_start_time: step.input.startTime,
        local_end_time: step.input.endTime,
        effective_from: step.input.effectiveFrom,
        effective_until: step.input.effectiveUntil,
      });
    case "end-rule":
      return Object.freeze({ op: "end_rule", rule_id: step.ruleId });
    case "remove-blackout":
      return Object.freeze({
        op: "remove_blackout",
        blackout_id: step.blackoutId,
      });
    default:
      return Object.freeze({
        op: "add_blackout",
        starts_at: step.input.startsAt,
        ends_at: step.input.endsAt,
        reason_code: null,
      });
  }
}

// The answer of a refused operation, as that operation's own write answers
// it.
const OPERATION_REFUSALS: Readonly<
  Record<PublishOperation["op"], Readonly<Record<string, ScheduleActionState>>>
> = Object.freeze({
  add_rule: STEP_ANSWERS["create-rule"],
  end_rule: STEP_ANSWERS["end-rule"],
  add_blackout: STEP_ANSWERS["create-blackout"],
  remove_blackout: STEP_ANSWERS["remove-blackout"],
  set_zone: { invalid: REJECTED_BY_DATABASE },
});

// The answer of a publish set: done when applied; a refusal is the refused
// operation's own answer (nothing changed).
export function publishAnswerOf(
  answer: unknown,
  operations: readonly PublishOperation[],
  done: ScheduleOutcome,
): ScheduleActionState {
  const fields = readExact(answer, ["kind", "outcome", "value"]);
  if (fields?.get("kind") === "answer" && fields.get("outcome") === "refused") {
    const refusal = /^(\d{1,3}):([a-z_]{1,40})$/.exec(
      String(fields.get("value") ?? ""),
    );
    const operation =
      refusal === null ? undefined : operations[Number(refusal[1])];
    if (refusal === null || operation === undefined) {
      return UNCONFIRMED;
    }
    const reason = refusal[2];
    if (reason === "denied") {
      return DENIED;
    }
    const table = OPERATION_REFUSALS[operation.op];
    return Object.hasOwn(table, reason) ? table[reason] : REJECTED_BY_DATABASE;
  }
  return settle(answer, {
    applied: outcomeState(done),
    invalid: REJECTED_BY_DATABASE,
  });
}

function draftState(
  steps: readonly Step[],
  done: ScheduleOutcome,
): ScheduleActionState {
  return Object.freeze({
    status: "draft",
    outcome: done,
    operations: Object.freeze(steps.map(operationOf)),
  });
}

// DEV-001 release 6 staging fixes (P4, F12): a composed change is one set
// (all of it or nothing) when the write port offers it, else the steps run
// one by one as before.
async function runSteps(
  writes: AttorneyScheduleWrites,
  steps: readonly Step[],
  done: ScheduleOutcome,
  draft = false,
): Promise<ScheduleActionState> {
  if (draft) {
    if (steps.length > MAX_PUBLISH_OPERATIONS) {
      return outcomeState("rate_limited");
    }
    return steps.length === 0 ? outcomeState(done) : draftState(steps, done);
  }
  if (writes.publishSet !== undefined && steps.length > 0) {
    if (steps.length > MAX_PUBLISH_OPERATIONS) {
      return outcomeState("rate_limited");
    }
    const operations = steps.map(operationOf);
    return publishAnswerOf(
      await attempt(() =>
        (writes.publishSet as NonNullable<typeof writes.publishSet>)(
          operations,
        ),
      ),
      operations,
      done,
    );
  }
  // Runs the steps in order, each one existing write. The first refusal
  // stops the sequence: before any step went through it is that write's own
  // answer (nothing changed); after one went through it is "partly_saved".
  let applied = 0;
  for (const step of steps) {
    const answer = await attempt(() =>
      step.kind === "create-rule"
        ? writes.createRule(step.input)
        : step.kind === "end-rule"
          ? writes.deactivateRule(step.ruleId)
          : step.kind === "remove-blackout"
            ? writes.removeBlackout(step.blackoutId)
            : writes.createBlackout(step.input),
    );
    const state = settle(answer, STEP_ANSWERS[step.kind]);
    const ok =
      state.status === "outcome" &&
      STEP_DONE[step.kind].includes(state.outcome);
    if (!ok) {
      return applied === 0 ? state : outcomeState("partly_saved");
    }
    applied += 1;
  }
  return outcomeState(done);
}

// DEV-001 release 6 staging fixes (P4, F12): the form asks for a draft (the
// change is computed and returned, nothing is sent).
function isDraft(formData: FormData): boolean {
  return formData.get("draft") === "on";
}

function formOf(entries: Readonly<Record<string, string>>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) {
    form.set(name, value);
  }
  return form;
}

// A weekly rule's input from checked parts, through the existing parser.
function weeklyInput(
  weekday: number,
  timezone: string,
  startTime: string,
  endTime: string,
  from: string,
  until: string | null,
  today: string,
): RuleInput | ReturnType<typeof invalid> {
  const read = readRuleForm(
    formOf({
      kind: "recurring",
      weekday: String(weekday),
      timezone,
      start_time: startTime,
      end_time: endTime,
      effective_from: from,
      effective_until: until ?? "",
    }),
    today,
  );
  return "ok" in read ? read.input : read;
}

// Release 6 staging fixes: "today" for a rule is the date in the time zone
// the rule is kept in (the attorney's), never the UTC date; the UTC date only
// when no usable zone is known. The database accepts a first date from the
// day before the UTC date, so every zone's local date is accepted.
export function localToday(now: number, zone: string | null): string {
  const local = zone === null ? null : zonedDateOf(now, zone);
  return local ?? new Date(now).toISOString().slice(0, 10);
}

function todayOf(sources: AttorneyScheduleSources, zone: string): string {
  return localToday(sources.clock(), zone);
}

// The first date a re-created weekly rule takes: its own when still ahead,
// else today (the database accepts no earlier first date).
function carriedFrom(rule: RuleView, today: string): string {
  return rule.effectiveFrom !== null && rule.effectiveFrom > today
    ? rule.effectiveFrom
    : today;
}

function carriedUntil(rule: RuleView, from: string): string | null {
  return rule.effectiveUntil !== null && rule.effectiveUntil >= from
    ? rule.effectiveUntil
    : null;
}

function weekdayField(fields: ReadonlyMap<string, string>): number | null {
  const day = field(fields, "weekday");
  return day !== null && /^[1-7]$/.test(day) ? Number(day) : null;
}

function zoneField(fields: ReadonlyMap<string, string>): string | null {
  const zone = field(fields, "timezone");
  return isTimeZone(zone) && knownTimeZones().includes(zone) ? zone : null;
}

const NO_ZONE = invalid({ timezone: ["Choose your time zone from the list."] });

// Editing one weekly chip: the weekday's new hours replace one of its rules.
// The new rule is created first (in the attorney's time zone, keeping the old
// rule's first and last dates when still ahead), then the old one is ended,
// so a refusal never leaves the weekday without its hours.
export async function replaceWeeklyHours(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const ruleId = fields.get("rule");
  const weekday = weekdayField(fields);
  const timezone = zoneField(fields);
  if (!isUuid(ruleId) || weekday === null) {
    return outcomeState("not_found");
  }
  if (timezone === null) {
    return NO_ZONE;
  }
  const today = todayOf(sources, timezone);
  return withPorts(sources, async (writes, reads) => {
    const rules = await activeRulesOf(reads);
    if (rules === null) {
      return UNAVAILABLE;
    }
    const old = rules.find(
      (rule) =>
        rule.id === ruleId &&
        rule.kind === "recurring" &&
        rule.weekday === weekday,
    );
    if (old === undefined) {
      return outcomeState("not_found");
    }
    const from = carriedFrom(old, today);
    const input = weeklyInput(
      weekday,
      timezone,
      field(fields, "start_time") ?? "",
      field(fields, "end_time") ?? "",
      from,
      carriedUntil(old, from),
      today,
    );
    if ("status" in input) {
      return input;
    }
    return runSteps(
      writes,
      [
        { kind: "create-rule", input },
        { kind: "end-rule", ruleId: old.id },
      ],
      "hours_saved",
      isDraft(formData),
    );
  });
}

// The weekday switch turned off: every weekly rule of that weekday ends.
export async function closeWeekday(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const weekday = weekdayField(readFormFields(formData));
  if (weekday === null) {
    return invalid({ weekday: ["Choose a day of the week."] });
  }
  return withPorts(sources, async (writes, reads) => {
    const rules = await activeRulesOf(reads);
    if (rules === null) {
      return UNAVAILABLE;
    }
    return runSteps(
      writes,
      rules
        .filter((rule) => rule.kind === "recurring" && rule.weekday === weekday)
        .map((rule) => ({ kind: "end-rule", ruleId: rule.id })),
      "day_closed",
      isDraft(formData),
    );
  });
}

const WORKDAYS = Object.freeze([1, 2, 3, 4, 5]);

function timesOf(rules: readonly RuleView[]): string {
  return rules
    .map((rule) => `${rule.timezone} ${rule.startTime}-${rule.endTime}`)
    .sort()
    .join(",");
}

// "Copy to Mon–Fri": the chosen weekday's weekly hours become the hours of
// every other weekday from Monday to Friday. For each of those days whose
// hours differ, the copies are created first (in the attorney's time zone)
// and then that day's own weekly rules end.
export async function copyWeeklyHours(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const weekday = weekdayField(fields);
  const timezone = zoneField(fields);
  if (weekday === null) {
    return invalid({ weekday: ["Choose a day of the week."] });
  }
  if (timezone === null) {
    return NO_ZONE;
  }
  const today = todayOf(sources, timezone);
  return withPorts(sources, async (writes, reads) => {
    const rules = await activeRulesOf(reads);
    if (rules === null) {
      return UNAVAILABLE;
    }
    const weekly = rules.filter((rule) => rule.kind === "recurring");
    const source = weekly.filter((rule) => rule.weekday === weekday);
    if (source.length === 0) {
      return invalid({ submit: ["Add hours to this day first."] });
    }
    const wanted = source.map((rule) => ({
      ...rule,
      timezone,
    }));
    const steps: Step[] = [];
    for (const target of WORKDAYS) {
      if (target === weekday) {
        continue;
      }
      const own = weekly.filter((rule) => rule.weekday === target);
      if (timesOf(own) === timesOf(wanted)) {
        continue;
      }
      for (const rule of wanted) {
        const input = weeklyInput(
          target,
          timezone,
          rule.startTime,
          rule.endTime,
          today,
          null,
          today,
        );
        if ("status" in input) {
          return input;
        }
        steps.push({ kind: "create-rule", input });
      }
      for (const rule of own) {
        steps.push({ kind: "end-rule", ruleId: rule.id });
      }
    }
    return runSteps(writes, steps, "hours_copied", isDraft(formData));
  });
}

// The instant a local date and time ("24:00" being the next midnight) occur
// in a zone, or null.
function localInstant(date: string, time: string, zone: string): number | null {
  const at =
    time === "24:00"
      ? zonedInstant(addDays(date, 1), "00:00", zone)
      : zonedInstant(date, time, zone);
  return at === null ? null : Date.parse(at);
}

// "Set hours" on one date: clients can request only these hours that day,
// and other weeks keep their weekly hours. The database adds a date's own
// hours to its weekly hours and takes time off away from both, so the
// change is: the date's new hours (a one-time rule), then time off for each
// part of that date's weekly hours outside them (only what is still ahead),
// then the date's earlier one-time rules end.
export async function setDateHours(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const timezone = zoneField(fields);
  if (timezone === null) {
    return NO_ZONE;
  }
  const date = field(fields, "date");
  const startTime = field(fields, "start_time") ?? "";
  const endTime = field(fields, "end_time") ?? "";
  const now = sources.clock();
  const today = localToday(now, timezone);
  const read = readRuleForm(
    formOf({
      kind: "one_time",
      date: date ?? "",
      timezone,
      start_time: startTime,
      end_time: endTime,
    }),
    today,
  );
  if (!("ok" in read)) {
    return read;
  }
  const day = read.input.date as string;
  const from = localInstant(day, startTime, timezone);
  const until = localInstant(day, endTime, timezone);
  if (from === null || until === null || until <= from) {
    return invalid({ start_time: [DST_MESSAGE] });
  }
  return withPorts(sources, async (writes, reads) => {
    const rules = await activeRulesOf(reads);
    if (rules === null) {
      return UNAVAILABLE;
    }
    const weekday = isoWeekdayOf(day);
    const pieces: [number, number][] = [];
    for (const rule of rules) {
      if (
        rule.kind !== "recurring" ||
        rule.weekday !== weekday ||
        (rule.effectiveFrom !== null && rule.effectiveFrom > day) ||
        (rule.effectiveUntil !== null && rule.effectiveUntil < day)
      ) {
        continue;
      }
      const start = localInstant(day, rule.startTime, rule.timezone);
      const end = localInstant(day, rule.endTime, rule.timezone);
      if (start === null || end === null || end <= start) {
        continue;
      }
      for (const [a, b] of [
        [start, Math.min(end, from)],
        [Math.max(start, until), end],
      ] as const) {
        const begin = Math.max(a, now);
        if (b > begin) {
          pieces.push([begin, b]);
        }
      }
    }
    const steps: Step[] = [{ kind: "create-rule", input: read.input }];
    for (const [a, b] of mergedIntervals(pieces)) {
      steps.push({
        kind: "create-blackout",
        input: Object.freeze({
          startsAt: new Date(a).toISOString(),
          endsAt: new Date(b).toISOString(),
        }),
      });
    }
    for (const rule of rules) {
      if (rule.kind === "one_time" && rule.date === day) {
        steps.push({ kind: "end-rule", ruleId: rule.id });
      }
    }
    return runSteps(writes, steps, "date_hours_set", isDraft(formData));
  });
}

function mergedIntervals(
  intervals: readonly (readonly [number, number])[],
): [number, number][] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && a <= last[1]) {
      last[1] = Math.max(last[1], b);
    } else {
      merged.push([a, b]);
    }
  }
  return merged;
}

// The most days one time-off entry spans (the database's own bound is 366).
export const MAX_TIME_OFF_DAYS = 366;

// "Add time off" on one date: all day (optionally through a later date) or
// between two times that day, entered in the attorney's time zone and sent as
// one Blackout through the existing parser and write.
export async function createTimeOff(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const timezone = zoneField(fields);
  if (timezone === null) {
    return NO_ZONE;
  }
  const date = field(fields, "date");
  if (!isDate(date)) {
    return invalid({ date: ["Choose a date."] });
  }
  const allDay = fields.get("all_day") === "on";
  let entries: Record<string, string>;
  if (allDay) {
    const through = field(fields, "through");
    const last = through === null || through === "" ? date : through;
    if (
      !isDate(last) ||
      last < date ||
      Date.parse(`${last}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`) >=
        MAX_TIME_OFF_DAYS * ISO_DAY_MS
    ) {
      return invalid({
        through: [
          "Choose a last day on or after this date, within a year of it.",
        ],
      });
    }
    entries = {
      timezone,
      start_date: date,
      start_time: "00:00",
      end_date: addDays(last, 1),
      end_time: "00:00",
    };
  } else {
    const startTime = field(fields, "start_time") ?? "";
    const endTime = field(fields, "end_time") ?? "";
    if (!isLocalTime(startTime)) {
      return invalid({ start_time: ["Choose a start time."] });
    }
    if (
      !(isLocalTime(endTime) || endTime === "24:00") ||
      endTime <= startTime
    ) {
      return invalid({ end_time: ["The end must be after the start."] });
    }
    entries = {
      timezone,
      start_date: date,
      start_time: startTime,
      end_date: endTime === "24:00" ? addDays(date, 1) : date,
      end_time: endTime === "24:00" ? "00:00" : endTime,
    };
  }
  if (isDraft(formData)) {
    const read = readBlackoutForm(formOf(entries), sources.clock());
    if (!("ok" in read)) {
      return read;
    }
    return draftState(
      [{ kind: "create-blackout", input: read.input }],
      "time_off_added",
    );
  }
  return createBlackout(sources, formOf(entries)).then((state) =>
    state.status === "outcome" && state.outcome === "blackout_created"
      ? outcomeState("time_off_added")
      : state,
  );
}

// "Your time zone" for an attorney whose hours are kept in another zone:
// every active rule still ahead is re-created in the chosen zone with the
// same local times (9 AM stays 9 AM), then the old one ends. A one-time rule
// for a date already past, and a weekly rule whose last date has passed, are
// left as they are. Time off is a pair of instants and does not move.
export async function moveScheduleZone(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const timezone = zoneField(readFormFields(formData));
  if (timezone === null) {
    return NO_ZONE;
  }
  const today = todayOf(sources, timezone);
  return withPorts(sources, async (writes, reads) => {
    const rules = await activeRulesOf(reads);
    if (rules === null) {
      return UNAVAILABLE;
    }
    const moving = rules.filter(
      (rule) =>
        rule.timezone !== timezone &&
        (rule.kind === "recurring"
          ? rule.effectiveUntil === null || rule.effectiveUntil >= today
          : (rule.date as string) >= today),
    );
    if (moving.length > MAX_ZONE_MOVE) {
      return outcomeState("rate_limited");
    }
    const steps: Step[] = [];
    for (const rule of moving) {
      let input: RuleInput | ReturnType<typeof invalid>;
      if (rule.kind === "recurring") {
        const from = carriedFrom(rule, today);
        input = weeklyInput(
          rule.weekday as number,
          timezone,
          rule.startTime,
          rule.endTime,
          from,
          carriedUntil(rule, from),
          today,
        );
      } else {
        const read = readRuleForm(
          formOf({
            kind: "one_time",
            date: rule.date as string,
            timezone,
            start_time: rule.startTime,
            end_time: rule.endTime,
          }),
          today,
        );
        input = "ok" in read ? read.input : read;
      }
      if ("status" in input) {
        return input;
      }
      steps.push({ kind: "create-rule", input });
      steps.push({ kind: "end-rule", ruleId: rule.id });
    }
    return runSteps(writes, steps, "zone_changed", isDraft(formData));
  });
}

// ---------------------------------------------------------------------------
// The heartbeat
// ---------------------------------------------------------------------------

export type HeartbeatState =
  | { readonly status: "observed"; readonly instant: InstantView | null }
  | { readonly status: "no-session" }
  | { readonly status: "refused" }
  | { readonly status: "unavailable" }
  | StepUpRequired;

const HEARTBEAT_NO_SESSION = Object.freeze({ status: "no-session" } as const);
const HEARTBEAT_REFUSED = Object.freeze({ status: "refused" } as const);
const HEARTBEAT_UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);

// Asks the server to observe this session (renewing Instant mode's server
// lease when it is on), then reads the server's own status. The browser sends
// nothing but the request itself.
export async function observeScheduleSession(
  sources: AttorneyScheduleSources,
): Promise<HeartbeatState> {
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status === "sign-in-required" || access.status === "denied") {
      return HEARTBEAT_REFUSED;
    }
    if (access.status !== "granted") {
      return HEARTBEAT_UNAVAILABLE;
    }
    const writes = await portFrom(sources.writes);
    const reads = await portFrom(sources.reads);
    if (writes === null || reads === null) {
      return HEARTBEAT_UNAVAILABLE;
    }
    const answer = readExact(await attempt(() => writes.touchSession()), [
      "kind",
      "outcome",
      "value",
    ]);
    if (answer?.get("kind") !== "answer") {
      return HEARTBEAT_UNAVAILABLE;
    }
    switch (answer.get("outcome")) {
      case "observed": {
        const rows = rowsOf(await attempt(() => reads.instantStatus()));
        const instant = rows === null ? undefined : readInstant(rows);
        return instant === undefined
          ? HEARTBEAT_UNAVAILABLE
          : Object.freeze({ status: "observed", instant });
      }
      case "no_session":
        return HEARTBEAT_NO_SESSION;
      case "denied":
        return HEARTBEAT_REFUSED;
      default:
        return HEARTBEAT_UNAVAILABLE;
    }
  } catch {
    return HEARTBEAT_UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P4): the attorney's own scheduling settings
// (preparation, recovery, minimum notice, response hours). Every value is the
// attorney's choice among the options the jurisdiction's scheduling policy
// offers; none is held here.
// ---------------------------------------------------------------------------

export type WeeklySpans = Readonly<
  Record<string, readonly (readonly [string, string])[]>
>;

export type SchedulingSettingsView = {
  readonly preparation: number | null;
  readonly recovery: number | null;
  readonly notice: number | null;
  readonly confirmedAt: string | null;
  readonly responseHours: WeeklySpans;
  readonly zone: string | null;
};

export type SchedulingJurisdictionView = {
  readonly id: string;
  readonly name: string;
  readonly selected: boolean;
  readonly preparation: number | null;
  readonly recovery: number | null;
  readonly notice: number | null;
  readonly policyPreparation: number | null;
  readonly policyRecovery: number | null;
  readonly policyNotice: number | null;
  readonly preparationOptions: readonly number[] | null;
  readonly recoveryOptions: readonly number[] | null;
  readonly noticeOptions: readonly number[] | null;
  readonly horizonDays: number | null;
  readonly gridMinutes: number | null;
  readonly suggestedHours: WeeklySpans | null;
  // Whether the response-hours model applies here (Model S).
  readonly hoursApply: boolean;
  readonly receiving: boolean | null;
};

export type SchedulingSettingsPage =
  | {
      readonly status: "ready";
      readonly settings: SchedulingSettingsView;
      readonly jurisdictions: readonly SchedulingJurisdictionView[];
    }
  | { readonly status: "unavailable" };

const SETTINGS_COLUMNS = Object.freeze([
  "preparation_buffer_seconds",
  "recovery_buffer_seconds",
  "minimum_notice_seconds",
  "response_hours_confirmed_at",
  "response_hours",
  "timezone_name",
]);
const POLICY_COLUMNS = Object.freeze([
  "jurisdiction_id",
  "jurisdiction_name",
  "outcome",
  "preparation_buffer_seconds",
  "recovery_buffer_seconds",
  "minimum_notice_seconds",
  "policy_preparation_buffer_seconds",
  "policy_recovery_buffer_seconds",
  "policy_minimum_notice_seconds",
  "preparation_options",
  "recovery_options",
  "notice_options",
  "booking_horizon_days",
  "start_grid_minutes",
  "suggested_response_hours",
  "response_hours_apply",
  "receiving",
]);

const SPAN_TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const WEEK_KEYS = Object.freeze([
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
]);

function secondsOrNull(value: unknown): number | null | undefined {
  if (value === null) {
    return null;
  }
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 31536000
    ? value
    : undefined;
}

function optionsOrNull(value: unknown): readonly number[] | null | undefined {
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value) || value.length > 10) {
    return undefined;
  }
  const list = value.map(secondsOrNull);
  return list.every((entry) => typeof entry === "number")
    ? Object.freeze(list as number[])
    : undefined;
}

// A weekly schedule in the policy's shape (days mon..sun, each at most four
// ordered, non-overlapping "HH:MM" spans, an end up to "24:00"), or null.
export function weeklySpansOf(value: unknown): WeeklySpans | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, readonly (readonly [string, string])[]> = {};
  for (const [day, spans] of Object.entries(value)) {
    if (!WEEK_KEYS.includes(day) || !Array.isArray(spans) || spans.length > 4) {
      return null;
    }
    let previous = "";
    const list: (readonly [string, string])[] = [];
    for (const span of spans) {
      if (
        !Array.isArray(span) ||
        span.length !== 2 ||
        typeof span[0] !== "string" ||
        typeof span[1] !== "string" ||
        !SPAN_TIME.test(span[0]) ||
        !(SPAN_TIME.test(span[1]) || span[1] === "24:00") ||
        span[0] >= span[1] ||
        span[0] < previous
      ) {
        return null;
      }
      previous = span[1];
      list.push(Object.freeze([span[0], span[1]] as const));
    }
    if (list.length > 0) {
      out[day] = Object.freeze(list);
    }
  }
  return Object.freeze(out);
}

function readSettings(row: unknown): SchedulingSettingsView | null {
  const fields = readExact(row, SETTINGS_COLUMNS);
  if (fields === null) {
    return null;
  }
  const preparation = secondsOrNull(fields.get("preparation_buffer_seconds"));
  const recovery = secondsOrNull(fields.get("recovery_buffer_seconds"));
  const notice = secondsOrNull(fields.get("minimum_notice_seconds"));
  const confirmed = fields.get("response_hours_confirmed_at");
  const hours = weeklySpansOf(fields.get("response_hours"));
  const zone = fields.get("timezone_name");
  if (
    preparation === undefined ||
    recovery === undefined ||
    notice === undefined ||
    !(confirmed === null || isTimestamp(confirmed)) ||
    hours === null ||
    !(zone === null || isTimeZone(zone))
  ) {
    return null;
  }
  return Object.freeze({
    preparation,
    recovery,
    notice,
    confirmedAt: confirmed as string | null,
    responseHours: hours,
    zone: zone as string | null,
  });
}

function readPolicy(row: unknown): SchedulingJurisdictionView | null {
  const fields = readExact(row, POLICY_COLUMNS);
  if (fields === null) {
    return null;
  }
  const id = fields.get("jurisdiction_id");
  const name = fields.get("jurisdiction_name");
  const outcome = fields.get("outcome");
  const numbers = [
    "preparation_buffer_seconds",
    "recovery_buffer_seconds",
    "minimum_notice_seconds",
    "policy_preparation_buffer_seconds",
    "policy_recovery_buffer_seconds",
    "policy_minimum_notice_seconds",
    "booking_horizon_days",
    "start_grid_minutes",
  ].map((key) => secondsOrNull(fields.get(key)));
  const options = [
    "preparation_options",
    "recovery_options",
    "notice_options",
  ].map((key) => optionsOrNull(fields.get(key)));
  const suggested = fields.get("suggested_response_hours");
  const suggestedHours = suggested === null ? null : weeklySpansOf(suggested);
  const apply = fields.get("response_hours_apply");
  const receiving = fields.get("receiving");
  if (
    !isUuid(id) ||
    typeof name !== "string" ||
    !(outcome === null || typeof outcome === "string") ||
    numbers.includes(undefined) ||
    options.includes(undefined) ||
    (suggested !== null && suggestedHours === null) ||
    !(apply === null || typeof apply === "boolean") ||
    !(receiving === null || typeof receiving === "boolean")
  ) {
    return null;
  }
  const [
    prep,
    rec,
    notice,
    policyPrep,
    policyRec,
    policyNotice,
    horizon,
    grid,
  ] = numbers as (number | null)[];
  const [prepOptions, recOptions, noticeOptions] = options as (
    readonly number[] | null
  )[];
  return Object.freeze({
    id,
    name,
    selected: outcome === "selected",
    preparation: prep,
    recovery: rec,
    notice,
    policyPreparation: policyPrep,
    policyRecovery: policyRec,
    policyNotice,
    preparationOptions: prepOptions,
    recoveryOptions: recOptions,
    noticeOptions,
    horizonDays: horizon,
    gridMinutes: grid,
    suggestedHours,
    hoursApply: apply === true,
    receiving: receiving as boolean | null,
  });
}

export async function resolveSchedulingSettings(
  sources: AttorneyScheduleSources,
): Promise<SchedulingSettingsPage> {
  const unavailable = Object.freeze({ status: "unavailable" } as const);
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return unavailable;
    }
    const [settingsAnswer, policyAnswer] = await Promise.all([
      attempt(() => reads.schedulingSettings()),
      attempt(() => reads.schedulingPolicy()),
    ]);
    const settingsRows = rowsOf(settingsAnswer);
    const policyRows = rowsOf(policyAnswer);
    if (
      settingsRows === null ||
      settingsRows.length !== 1 ||
      policyRows === null
    ) {
      return unavailable;
    }
    const settings = readSettings(settingsRows[0]);
    const jurisdictions = policyRows.map(readPolicy);
    if (settings === null || jurisdictions.includes(null)) {
      return unavailable;
    }
    return Object.freeze({
      status: "ready",
      settings,
      jurisdictions: Object.freeze(
        jurisdictions as SchedulingJurisdictionView[],
      ),
    });
  } catch {
    return unavailable;
  }
}

// DEV-001 release 6 staging fixes (final retest): the response hours for the
// activation checklist, as the schedule's Response hours section reads them:
// not applicable where no selected jurisdiction applies the response-hours
// model; confirmed once confirmed and receiving scheduled requests;
// otherwise not confirmed; null when they can't be read.
export function responseHoursFactOf(
  page: SchedulingSettingsPage | null,
): "confirmed" | "unconfirmed" | "not-applicable" | null {
  if (page === null || page.status !== "ready") {
    return null;
  }
  const applying = page.jurisdictions.filter((j) => j.selected && j.hoursApply);
  if (applying.length === 0) {
    return "not-applicable";
  }
  return page.settings.confirmedAt !== null &&
    applying.some((j) => j.receiving === true)
    ? "confirmed"
    : "unconfirmed";
}

export type SettingKind = "preparation" | "recovery" | "notice";

// One booking setting as the page offers it: the attorney's current choice
// (null: Rosuno's setting), Rosuno's value in each selected jurisdiction,
// and the choices every selected jurisdiction offers (null: no choice).
export type SettingChoice = {
  readonly current: number | null;
  readonly policyValues: readonly (number | null)[];
  readonly options: readonly number[] | null;
};

export function settingChoiceOf(
  page: Extract<SchedulingSettingsPage, { status: "ready" }>,
  kind: SettingKind,
): SettingChoice {
  const selected = page.jurisdictions.filter((j) => j.selected);
  const policy = (j: SchedulingJurisdictionView) =>
    kind === "preparation"
      ? j.policyPreparation
      : kind === "recovery"
        ? j.policyRecovery
        : j.policyNotice;
  const optionsOf = (j: SchedulingJurisdictionView) =>
    kind === "preparation"
      ? j.preparationOptions
      : kind === "recovery"
        ? j.recoveryOptions
        : j.noticeOptions;
  let options: number[] | null = null;
  for (const j of selected) {
    const own = optionsOf(j);
    if (own === null) {
      options = null;
      break;
    }
    const allowed =
      kind === "notice"
        ? own.filter((value) => value >= (j.policyNotice ?? 0))
        : own;
    options =
      options === null
        ? [...allowed]
        : options.filter((value) => allowed.includes(value));
  }
  return Object.freeze({
    current:
      kind === "preparation"
        ? page.settings.preparation
        : kind === "recovery"
          ? page.settings.recovery
          : page.settings.notice,
    policyValues: Object.freeze([...new Set(selected.map(policy))]),
    options:
      selected.length === 0 || options === null || options.length === 0
        ? null
        : Object.freeze([...options].sort((a, b) => a - b)),
  });
}

const SETTING_FIELDS: Readonly<Record<SettingKind, string>> = Object.freeze({
  preparation: "preparation",
  recovery: "recovery",
  notice: "notice",
});

function settingField(
  fields: ReadonlyMap<string, string>,
  kind: SettingKind,
): number | null | undefined {
  const raw = fields.get(SETTING_FIELDS[kind]);
  if (raw === undefined || raw === "" || raw === "policy") {
    return null;
  }
  if (!/^\d{1,8}$/.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return value <= 31536000 ? value : undefined;
}

const SETTINGS_INVALID = invalid({
  submit: ["Choose one of the listed times for each setting."],
});

export async function saveSchedulingSettings(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const fields = readFormFields(formData);
  const preparation = settingField(fields, "preparation");
  const recovery = settingField(fields, "recovery");
  const notice = settingField(fields, "notice");
  if (
    preparation === undefined ||
    recovery === undefined ||
    notice === undefined
  ) {
    return SETTINGS_INVALID;
  }
  return withWrites(sources, async (writes) =>
    settle(
      await attempt(() =>
        writes.setSchedulingSettings(preparation, recovery, notice),
      ),
      {
        applied: outcomeState("settings_saved"),
        unchanged: outcomeState("settings_unchanged"),
        not_offered: outcomeState("settings_not_offered"),
        invalid: SETTINGS_INVALID,
      },
    ),
  );
}

const HOURS_INVALID = invalid({
  submit: [
    "Each day can have up to four spans, each starting before it ends, in order and not overlapping.",
  ],
});

export async function confirmResponseHours(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const raw = formData.get("response_hours");
  if (typeof raw !== "string" || raw.length > 4000) {
    return HOURS_INVALID;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return HOURS_INVALID;
  }
  const spans = weeklySpansOf(parsed);
  if (spans === null) {
    return HOURS_INVALID;
  }
  return withWrites(sources, async (writes) =>
    settle(await attempt(() => writes.confirmResponseHours(spans)), {
      applied: outcomeState("response_hours_confirmed"),
      invalid: HOURS_INVALID,
    }),
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P4, F12): the draft and its publication
// ---------------------------------------------------------------------------

const UUID_TEXT = (value: unknown): value is string => isUuid(value);
const NULLABLE_DATE = (value: unknown) => value === null || isDate(value);
const TIME_TEXT = (value: unknown): value is string =>
  isLocalTime(value) || value === "24:00";
const INSTANT_TEXT = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 40 &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  ) &&
  Number.isFinite(Date.parse(value));

// One submitted operation read strictly (its exact keys and shapes), or null.
// The database checks every value and the attorney's ownership again.
function publishOperationOf(value: unknown): PublishOperation | null {
  const op =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).op
      : undefined;
  switch (op) {
    case "add_rule": {
      const f = readExact(value, [
        "op",
        "rule_kind",
        "timezone_name",
        "weekday",
        "specific_date",
        "local_start_time",
        "local_end_time",
        "effective_from",
        "effective_until",
      ]);
      const kind = f?.get("rule_kind");
      const weekday = f?.get("weekday");
      if (
        f === null ||
        (kind !== "recurring" && kind !== "one_time") ||
        !isTimeZone(f.get("timezone_name")) ||
        !(
          weekday === null ||
          (typeof weekday === "number" &&
            Number.isInteger(weekday) &&
            weekday >= 1 &&
            weekday <= 7)
        ) ||
        !NULLABLE_DATE(f.get("specific_date")) ||
        !TIME_TEXT(f.get("local_start_time")) ||
        !TIME_TEXT(f.get("local_end_time")) ||
        !NULLABLE_DATE(f.get("effective_from")) ||
        !NULLABLE_DATE(f.get("effective_until"))
      ) {
        return null;
      }
      return Object.freeze({
        op: "add_rule",
        rule_kind: kind,
        timezone_name: f.get("timezone_name") as string,
        weekday: weekday as number | null,
        specific_date: f.get("specific_date") as string | null,
        local_start_time: f.get("local_start_time") as string,
        local_end_time: f.get("local_end_time") as string,
        effective_from: f.get("effective_from") as string | null,
        effective_until: f.get("effective_until") as string | null,
      });
    }
    case "end_rule": {
      const id = readExact(value, ["op", "rule_id"])?.get("rule_id");
      return UUID_TEXT(id) ? Object.freeze({ op, rule_id: id }) : null;
    }
    case "add_blackout": {
      const f = readExact(value, ["op", "starts_at", "ends_at", "reason_code"]);
      const from = f?.get("starts_at");
      const until = f?.get("ends_at");
      return f !== null &&
        INSTANT_TEXT(from) &&
        INSTANT_TEXT(until) &&
        f.get("reason_code") === null
        ? Object.freeze({
            op,
            starts_at: from,
            ends_at: until,
            reason_code: null,
          })
        : null;
    }
    case "remove_blackout": {
      const id = readExact(value, ["op", "blackout_id"])?.get("blackout_id");
      return UUID_TEXT(id) ? Object.freeze({ op, blackout_id: id }) : null;
    }
    case "set_zone": {
      const zone = readExact(value, ["op", "timezone_name"])?.get(
        "timezone_name",
      );
      return isTimeZone(zone)
        ? Object.freeze({ op, timezone_name: zone })
        : null;
    }
    default:
      return null;
  }
}

// The submitted draft ("operations": a JSON array of 1 to 100 operations)
// read strictly, or null.
export function publishOperationsOf(
  formData: FormData,
): readonly PublishOperation[] | null {
  const raw = formData.get("operations");
  if (typeof raw !== "string" || raw.length > 60000) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length < 1 ||
    parsed.length > MAX_PUBLISH_OPERATIONS
  ) {
    return null;
  }
  const operations: PublishOperation[] = [];
  for (const item of parsed) {
    const operation = publishOperationOf(item);
    if (operation === null) {
      return null;
    }
    operations.push(operation);
  }
  return Object.freeze(operations);
}

const DRAFT_INVALID = invalid({
  submit: ["These changes could not be read. Refresh the page and try again."],
});

// "Publish changes": the whole draft in one set. A refusal names nothing
// applied (the refused change's own answer); the draft stays on the page.
export async function publishAvailability(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ScheduleActionState> {
  const operations = publishOperationsOf(formData);
  if (operations === null) {
    return DRAFT_INVALID;
  }
  return withWrites(sources, async (writes) => {
    if (writes.publishSet === undefined) {
      return UNAVAILABLE;
    }
    const publish = writes.publishSet;
    return publishAnswerOf(
      await attempt(() => publish(operations)),
      operations,
      "changes_published",
    );
  });
}

// One overlap the publish dialog names: a confirmed Booking or a held
// Request awaiting the attorney that the draft would newly place outside the
// hours or inside time off. No client name is read.
export type AvailabilityImpact = {
  readonly kind: "booking" | "held_request";
  readonly startsAt: string;
};

export type ImpactsState =
  | { readonly status: "idle" }
  | {
      readonly status: "impacts";
      readonly impacts: readonly AvailabilityImpact[];
    }
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" };

export function availabilityImpactsOf(
  rows: readonly unknown[],
): readonly AvailabilityImpact[] | null {
  if (rows.length > 500) {
    return null;
  }
  const impacts: AvailabilityImpact[] = [];
  for (const row of rows) {
    const f = readExact(row, ["kind", "starts_at", "client_first_name"]);
    const kind = f?.get("kind");
    const at = f?.get("starts_at");
    if (
      f === null ||
      (kind !== "booking" && kind !== "held_request") ||
      typeof at !== "string" ||
      !Number.isFinite(Date.parse(at)) ||
      f.get("client_first_name") !== null
    ) {
      return null;
    }
    impacts.push(Object.freeze({ kind, startsAt: at }));
  }
  return Object.freeze(impacts);
}

export async function previewAvailabilityImpacts(
  sources: AttorneyScheduleSources,
  formData: FormData,
): Promise<ImpactsState> {
  const operations = publishOperationsOf(formData);
  if (operations === null) {
    return Object.freeze({ status: "invalid" });
  }
  const unavailable: ImpactsState = Object.freeze({ status: "unavailable" });
  try {
    const access = await resolveAttorneyWorkspaceAccess({
      session: sources.session,
      attorney: sources.attorney,
    });
    if (access.status !== "granted") {
      return unavailable;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null || reads.availabilityImpacts === undefined) {
      return unavailable;
    }
    const result = await reads.availabilityImpacts(operations);
    const impacts =
      result.kind === "rows" ? availabilityImpactsOf(result.rows) : null;
    return impacts === null
      ? unavailable
      : Object.freeze({ status: "impacts", impacts });
  } catch {
    return unavailable;
  }
}
