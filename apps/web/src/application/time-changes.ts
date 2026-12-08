// DEV-001 release 6 staging fixes, phase P3: rescheduling as a time change
// (the reference design: the client picks a new time, the current Booking
// stays confirmed while the attorney answers by the response deadline, an
// accepted change supersedes it with a new confirmed Booking and the fee is
// unchanged; the client may withdraw a pending change in one tap, AMB-R7).
//
// Pure and injectable. The database decides every deadline, refusal and
// transition (client_request_time_change, attorney_decide_time_change,
// client_withdraw_time_change and the reads); this module reads the rows the
// server answered strictly, works out what the viewer may do at the server's
// own clock reading, and maps each command's fixed outcome to a closed union
// (anything else is "outcome-unknown"). No timer here decides anything: a
// change due at its deadline reads lapsed, and the server decides again on
// every submission. Money never moves here: the consequences of a move
// (AC-1), attorney-initiated changes (AC-2) and cancellation money (AC-3,
// AC-4) stay with the locked authority and counsel.

import { isTimeZone } from "./attorney-schedule.ts";
import { readFormFields } from "./form-operation.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
} from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";

// ---------------------------------------------------------------------------
// Vocabulary (the relation's own checks, 20261224010000)
// ---------------------------------------------------------------------------

export const TIME_CHANGE_STATES = Object.freeze([
  "awaiting_attorney",
  "accepted",
  "declined",
  "lapsed",
  "closed",
] as const);
export type TimeChangeState = (typeof TIME_CHANGE_STATES)[number];

export const CLOSED_REASONS = Object.freeze([
  "client_withdrawal",
  "consultation_ready",
  "consultation_live",
  "consultation_completed",
  "consultation_cancelled",
  "consultation_no_show",
  "consultation_technical_failure",
] as const);
export type ClosedReason = (typeof CLOSED_REASONS)[number];

export const RESPOND_BY_BASES = Object.freeze([
  "response_window",
  "new_slot_cutoff",
  "current_start_cap",
] as const);
export type RespondByBasis = (typeof RESPOND_BY_BASES)[number];

// Why the client may not request a change now (consultation_time_change_states).
export const REQUEST_UNAVAILABLE = Object.freeze([
  "not_reschedulable",
  "ended",
  "too_late",
  "change_pending",
  "policy_unavailable",
  "payment_unsettled",
] as const);
export type RequestUnavailable = (typeof REQUEST_UNAVAILABLE)[number];

const VIEWER_ROLES = Object.freeze(["client", "attorney"] as const);

// ---------------------------------------------------------------------------
// The participants' view (consultation_time_change_states)
// ---------------------------------------------------------------------------

export const STATE_COLUMNS = Object.freeze([
  "consultation_id",
  "viewer_role",
  "server_now",
  "time_change_id",
  "state",
  "closed_reason",
  "initiated_by",
  "from_start",
  "from_end",
  "to_start",
  "to_end",
  "requested_at",
  "respond_by",
  "respond_by_basis",
  "decided_at",
  "moved_from_start",
  "moved_from_end",
  "moved_at",
  "request_open",
  "request_unavailable",
  "request_closes_at",
  "withdraw_open",
  "decision_open",
] as const);

const STATE_INSTANTS = Object.freeze([
  "from_start",
  "from_end",
  "to_start",
  "to_end",
  "requested_at",
  "respond_by",
  "decided_at",
  "moved_from_start",
  "moved_from_end",
  "moved_at",
  "request_closes_at",
] as const);
type StateInstant = (typeof STATE_INSTANTS)[number];

// One Consultation's time-change view. Instants stay ISO text (the display
// formats them in the viewer's zone); serverNow is milliseconds.
export type TimeChangeView = Readonly<Record<StateInstant, string | null>> & {
  readonly consultationId: string;
  readonly viewerRole: "client" | "attorney";
  readonly serverNow: number;
  readonly timeChangeId: string | null;
  // The effective state (a due awaiting change reads lapsed), or null when
  // the Consultation has never had a change.
  readonly state: TimeChangeState | null;
  readonly closedReason: ClosedReason | null;
  readonly requestOpen: boolean;
  readonly requestUnavailable: RequestUnavailable | null;
  readonly withdrawOpen: boolean;
  readonly decisionOpen: boolean;
};

const nullableInstant = (value: unknown): value is string | null =>
  value === null || isTimestamp(value);

// One row read strictly, or null when anything is unexpected.
export function readTimeChangeView(row: unknown): TimeChangeView | null {
  const fields = readExact(row, STATE_COLUMNS);
  if (fields === null) {
    return null;
  }
  const value = (key: (typeof STATE_COLUMNS)[number]) => fields.get(key);
  const instants: Partial<Record<StateInstant, string | null>> = {};
  for (const column of STATE_INSTANTS) {
    const instant = value(column);
    if (!nullableInstant(instant)) {
      return null;
    }
    instants[column] = instant;
  }
  const id = value("time_change_id");
  const state = value("state");
  const reason = value("closed_reason");
  const unavailable = value("request_unavailable");
  const serverNow = value("server_now");
  const checks = [
    isUuid(value("consultation_id")),
    isOneOf(VIEWER_ROLES, value("viewer_role")),
    isTimestamp(serverNow),
    id === null || isUuid(id),
    state === null || isOneOf(TIME_CHANGE_STATES, state),
    // A change and its state come together.
    (id === null) === (state === null),
    reason === null || isOneOf(CLOSED_REASONS, reason),
    (reason !== null) === (state === "closed"),
    value("initiated_by") === null || value("initiated_by") === "client",
    value("respond_by_basis") === null ||
      isOneOf(RESPOND_BY_BASES, value("respond_by_basis")),
    typeof value("request_open") === "boolean",
    unavailable === null || isOneOf(REQUEST_UNAVAILABLE, unavailable),
    typeof value("withdraw_open") === "boolean",
    typeof value("decision_open") === "boolean",
    // Open exactly when nothing stands in the way (the client's own view).
    value("request_open") !== true || unavailable === null,
  ];
  if (checks.some((check) => !check)) {
    return null;
  }
  return Object.freeze({
    ...(instants as Record<StateInstant, string | null>),
    consultationId: value("consultation_id") as string,
    viewerRole: value("viewer_role") as "client" | "attorney",
    serverNow: Date.parse(serverNow as string),
    timeChangeId: id as string | null,
    state: state as TimeChangeState | null,
    closedReason: reason as ClosedReason | null,
    requestOpen: value("request_open") === true,
    requestUnavailable: unavailable as RequestUnavailable | null,
    withdrawOpen: value("withdraw_open") === true,
    decisionOpen: value("decision_open") === true,
  });
}

// The effective state at the server's clock reading: an awaiting change at
// or after its deadline is lapsed (the server would answer it so).
export function effectiveState(
  row: {
    readonly state: TimeChangeState | null;
    readonly respond_by: string | null;
  },
  serverNow: number,
): TimeChangeState | null {
  if (
    row.state === "awaiting_attorney" &&
    row.respond_by !== null &&
    Date.parse(row.respond_by) <= serverNow
  ) {
    return "lapsed";
  }
  return row.state;
}

// Whether the client may pick a new time now: the server said so, no change
// is pending, and the request window has not closed at the server's clock.
export function canPickNewTime(
  view: TimeChangeView | null,
  serverNow: number,
): boolean {
  if (view === null || view.viewerRole !== "client" || !view.requestOpen) {
    return false;
  }
  if (effectiveState(view, serverNow) === "awaiting_attorney") {
    return false;
  }
  return (
    view.request_closes_at === null ||
    Date.parse(view.request_closes_at) > serverNow
  );
}

// The client's time-change status block on the consultation page. A change
// that did not move the Consultation (declined, lapsed, withdrawn) says so
// only until the join window opens (the Consultation is ready): from then on
// it is no longer the latest relevant state (final retest; P3 2.4: the cap
// ends every change before the join window opens). A pending change and a
// move stay shown.
export type ClientTimeChangeStatusKind =
  "pending" | "moved" | "not_moved" | "withdrawn" | "none";

export function clientTimeChangeStatusOf(
  view: TimeChangeView,
  serverNow: number,
  joinOpen: boolean,
): ClientTimeChangeStatusKind {
  const state = effectiveState(view, serverNow);
  if (state === "awaiting_attorney") {
    return "pending";
  }
  if (state === "accepted") {
    return "moved";
  }
  if (joinOpen) {
    return "none";
  }
  if (state === "declined" || state === "lapsed") {
    return "not_moved";
  }
  return state === "closed" && view.closedReason === "client_withdrawal"
    ? "withdrawn"
    : "none";
}

// Whether a change is pending at the server's clock reading.
export function pendingChange(
  view: TimeChangeView | null,
  serverNow: number,
): boolean {
  return (
    view !== null && effectiveState(view, serverNow) === "awaiting_attorney"
  );
}

// ---------------------------------------------------------------------------
// The attorney's list (attorney_time_changes) and the staff read
// ---------------------------------------------------------------------------

const ATTORNEY_COLUMNS = Object.freeze([
  "time_change_id",
  "consultation_id",
  "from_start",
  "from_end",
  "to_start",
  "to_end",
  "requested_at",
  "respond_by",
  "state",
  "closed_reason",
  "decided_at",
  "server_now",
] as const);

export type AttorneyTimeChange = {
  readonly id: string;
  readonly consultationId: string;
  readonly fromStart: string | null;
  readonly fromEnd: string | null;
  readonly toStart: string;
  readonly toEnd: string;
  readonly requestedAt: string;
  readonly respondBy: string;
  readonly state: TimeChangeState;
  readonly closedReason: ClosedReason | null;
  readonly decidedAt: string | null;
  readonly serverNow: number;
};

export function readAttorneyTimeChange(
  row: unknown,
): AttorneyTimeChange | null {
  const fields = readExact(row, ATTORNEY_COLUMNS);
  if (fields === null) {
    return null;
  }
  const value = (key: (typeof ATTORNEY_COLUMNS)[number]) => fields.get(key);
  const state = value("state");
  const reason = value("closed_reason");
  if (
    !isUuid(value("time_change_id")) ||
    !isUuid(value("consultation_id")) ||
    !nullableInstant(value("from_start")) ||
    !nullableInstant(value("from_end")) ||
    !isTimestamp(value("to_start")) ||
    !isTimestamp(value("to_end")) ||
    !isTimestamp(value("requested_at")) ||
    !isTimestamp(value("respond_by")) ||
    !isOneOf(TIME_CHANGE_STATES, state) ||
    !(reason === null || isOneOf(CLOSED_REASONS, reason)) ||
    (reason !== null) !== (state === "closed") ||
    !nullableInstant(value("decided_at")) ||
    !isTimestamp(value("server_now"))
  ) {
    return null;
  }
  return Object.freeze({
    id: value("time_change_id") as string,
    consultationId: value("consultation_id") as string,
    fromStart: value("from_start") as string | null,
    fromEnd: value("from_end") as string | null,
    toStart: value("to_start") as string,
    toEnd: value("to_end") as string,
    requestedAt: value("requested_at") as string,
    respondBy: value("respond_by") as string,
    state,
    closedReason: reason as ClosedReason | null,
    decidedAt: value("decided_at") as string | null,
    serverNow: Date.parse(value("server_now") as string),
  });
}

const STAFF_COLUMNS = Object.freeze([
  "entry_kind",
  "entry_id",
  "starts_at",
  "ends_at",
  "state",
  "closed_reason",
  "requested_at",
  "respond_by",
  "respond_by_basis",
  "decided_at",
  "supersedes_booking_id",
  "new_booking_id",
  "created_at",
] as const);

const BOOKING_STATES = Object.freeze([
  "confirmed",
  "cancelled",
  "superseded",
] as const);

export type StaffTimeChangeEntry =
  | {
      readonly kind: "time_change";
      readonly id: string;
      readonly startsAt: string;
      readonly endsAt: string;
      readonly state: TimeChangeState;
      readonly closedReason: ClosedReason | null;
      readonly requestedAt: string;
      readonly respondBy: string;
      readonly decidedAt: string | null;
      readonly createdAt: string;
    }
  | {
      readonly kind: "booking";
      readonly id: string;
      readonly startsAt: string;
      readonly endsAt: string;
      readonly state: string;
      readonly supersedesBookingId: string | null;
      readonly createdAt: string;
    };

export function readStaffTimeChangeEntry(
  row: unknown,
): StaffTimeChangeEntry | null {
  const fields = readExact(row, STAFF_COLUMNS);
  if (fields === null) {
    return null;
  }
  const value = (key: (typeof STAFF_COLUMNS)[number]) => fields.get(key);
  const kind = value("entry_kind");
  const shared =
    isUuid(value("entry_id")) &&
    isTimestamp(value("starts_at")) &&
    isTimestamp(value("ends_at")) &&
    isTimestamp(value("created_at"));
  if (!shared) {
    return null;
  }
  if (kind === "time_change") {
    const state = value("state");
    const reason = value("closed_reason");
    if (
      !isOneOf(TIME_CHANGE_STATES, state) ||
      !(reason === null || isOneOf(CLOSED_REASONS, reason)) ||
      !isTimestamp(value("requested_at")) ||
      !isTimestamp(value("respond_by")) ||
      !nullableInstant(value("decided_at"))
    ) {
      return null;
    }
    return Object.freeze({
      kind,
      id: value("entry_id") as string,
      startsAt: value("starts_at") as string,
      endsAt: value("ends_at") as string,
      state,
      closedReason: reason as ClosedReason | null,
      requestedAt: value("requested_at") as string,
      respondBy: value("respond_by") as string,
      decidedAt: value("decided_at") as string | null,
      createdAt: value("created_at") as string,
    });
  }
  const supersedes = value("supersedes_booking_id");
  if (
    kind !== "booking" ||
    typeof value("state") !== "string" ||
    !(supersedes === null || isUuid(supersedes))
  ) {
    return null;
  }
  return Object.freeze({
    kind,
    id: value("entry_id") as string,
    startsAt: value("starts_at") as string,
    endsAt: value("ends_at") as string,
    state: value("state") as string,
    supersedesBookingId: supersedes as string | null,
    createdAt: value("created_at") as string,
  });
}

// The staff summary of one Consultation's changes: the latest change and the
// first Booking's start when the Booking was moved.
export type StaffTimeChangeSummary = {
  readonly latest: Extract<
    StaffTimeChangeEntry,
    { kind: "time_change" }
  > | null;
  readonly movedFrom: string | null;
  readonly moves: number;
};

export function staffSummaryOf(
  entries: readonly StaffTimeChangeEntry[],
): StaffTimeChangeSummary {
  const changes = entries
    .filter(
      (
        entry,
      ): entry is Extract<StaffTimeChangeEntry, { kind: "time_change" }> =>
        entry.kind === "time_change",
    )
    .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt));
  const bookings = entries
    .filter(
      (entry): entry is Extract<StaffTimeChangeEntry, { kind: "booking" }> =>
        entry.kind === "booking",
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const moves = bookings.filter((b) => b.supersedesBookingId !== null).length;
  const latestBooking = bookings.at(-1) ?? null;
  const previous =
    latestBooking?.supersedesBookingId == null
      ? null
      : (bookings.find((b) => b.id === latestBooking.supersedesBookingId) ??
        null);
  return Object.freeze({
    latest: changes.at(-1) ?? null,
    movedFrom: previous?.startsAt ?? null,
    moves,
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export const TIME_CHANGE_OUTCOMES = Object.freeze({
  request: Object.freeze([
    "requested",
    "invalid",
    "configuration_unavailable",
    "not_found",
    "not_reschedulable",
    "ended",
    "too_late",
    "change_pending",
    "policy_unavailable",
    "payment_unsettled",
    "not_available",
  ] as const),
  decide: Object.freeze([
    "accepted",
    "declined",
    "invalid",
    "denied",
    "configuration_unavailable",
    "not_found",
    "expired",
    "already_decided",
    "not_available",
    "eligibility_unavailable",
    "not_eligible",
    "payment_unsettled",
  ] as const),
  withdraw: Object.freeze([
    "withdrawn",
    "invalid",
    "configuration_unavailable",
    "not_found",
    "expired",
    "already_decided",
  ] as const),
});

export type TimeChangeCommand = keyof typeof TIME_CHANGE_OUTCOMES;
export type TimeChangeOutcome<C extends TimeChangeCommand = TimeChangeCommand> =
  (typeof TIME_CHANGE_OUTCOMES)[C][number];

// Every database outcome of the command, or "outcome-unknown".
export function parseTimeChangeOutcome<C extends TimeChangeCommand>(
  command: C,
  outcome: unknown,
): TimeChangeOutcome<C> | "outcome-unknown" {
  const outcomes: readonly string[] = TIME_CHANGE_OUTCOMES[command];
  return typeof outcome === "string" && outcomes.includes(outcome)
    ? (outcome as TimeChangeOutcome<C>)
    : "outcome-unknown";
}

// A refusal's problem: a code, or a code and a detail ("not_feasible:blackout").
const PROBLEM = /^[a-z][a-z_]{0,62}(?::[a-z][a-z_]{0,62})?$/;

// One call's answer as the adapter reports it.
export type TimeChangeCallAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly problem: string | null;
      // respond_by (request), starts_at (decide: the new start, or the
      // deadline of an expired change), or null.
      readonly at: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type TimeChangeArguments = {
  readonly consultationId?: string;
  readonly newStart?: string;
  readonly timeChangeId?: string;
  readonly decision?: "accept" | "decline";
};

export type TimeChangePort = {
  readonly states: (consultationIds: readonly string[]) => Promise<RowsResult>;
  readonly starts: (
    consultationId: string,
    from: string,
    to: string,
  ) => Promise<RowsResult>;
  readonly attorneyChanges: () => Promise<RowsResult>;
  readonly staffChanges: (consultationId: string) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P3 limitations): the clients' effective
  // zones of 1 to 100 of the attorney's own Consultations
  // (attorney_consultation_client_zones) and the attorney's cancelled, moved
  // and completed Booking times over a range (attorney_released_times).
  readonly clientZones: (
    consultationIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly releasedTimes: (from: string, to: string) => Promise<RowsResult>;
  readonly call: (
    command: TimeChangeCommand,
    args: TimeChangeArguments,
  ) => Promise<TimeChangeCallAnswer>;
};

export type TimeChangeAdmission =
  | "granted"
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export type TimeChangeSources = {
  readonly admit: () => Promise<TimeChangeAdmission>;
  readonly bound: () => Promise<boolean>;
  readonly port: () => Promise<TimeChangePort | null>;
};

export type TimeChangeActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly command: TimeChangeCommand;
      readonly outcome: TimeChangeOutcome;
      readonly problem: string | null;
      readonly at: string | null;
      // The page to open next (the action's own fixed choice), or null.
      readonly destination: string | null;
    }
  | { readonly status: "outcome-unknown" }
  | { readonly status: "invalid" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | StepUpRequired;

export const INITIAL_TIME_CHANGE_STATE: TimeChangeActionState = Object.freeze({
  status: "idle",
});

const S_INVALID = Object.freeze({ status: "invalid" } as const);
const S_UNKNOWN = Object.freeze({ status: "outcome-unknown" } as const);
const S_DENIED = Object.freeze({ status: "denied" } as const);
const S_UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const S_SIGN_IN = Object.freeze({ status: "sign-in-required" } as const);

// Maps one call's answer through the command's fixed outcomes; a rejected
// call committed nothing ("unavailable"); anything else is unknown.
export function settleTimeChange(
  command: TimeChangeCommand,
  answer: unknown,
  destinationOf: (
    outcome: TimeChangeOutcome,
    problem: string | null,
  ) => string | null = () => null,
): TimeChangeActionState {
  const fields = readExact(answer, ["kind", "outcome", "problem", "at"]);
  if (fields?.get("kind") === "answer") {
    const outcome = parseTimeChangeOutcome(command, fields.get("outcome"));
    const problem = fields.get("problem");
    const at = fields.get("at");
    if (
      outcome === "outcome-unknown" ||
      !(
        problem === null ||
        (typeof problem === "string" && PROBLEM.test(problem))
      ) ||
      !(at === null || isTimestamp(at))
    ) {
      return S_UNKNOWN;
    }
    if (outcome === "denied") {
      return S_DENIED;
    }
    if (outcome === "invalid") {
      return S_INVALID;
    }
    return Object.freeze({
      status: "outcome",
      command,
      outcome,
      problem: problem as string | null,
      at: at as string | null,
      destination: destinationOf(outcome, problem as string | null),
    });
  }
  return readExact(answer, ["kind"])?.get("kind") === "rejected"
    ? S_UNAVAILABLE
    : S_UNKNOWN;
}

// A start as a whole UTC minute: the booking panel's own key
// ("YYYYMMDDHHMM") or an ISO instant on the minute ("...T15:00Z",
// "...T15:00:00Z", "...T15:00:00.000Z").
const SLOT_KEY = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const SLOT_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::00(?:\.000)?)?Z$/;

export function slotInstantOf(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const key = SLOT_KEY.exec(value);
  const text =
    key !== null
      ? `${key[1]}-${key[2]}-${key[3]}T${key[4]}:${key[5]}:00Z`
      : SLOT_ISO.test(value)
        ? value
        : null;
  if (text === null) {
    return null;
  }
  const at = Date.parse(text);
  if (Number.isNaN(at) || at % 60_000 !== 0) {
    return null;
  }
  const iso = new Date(at).toISOString();
  // A calendar value that does not exist (a 31st of a 30-day month) rolls
  // over in Date.parse; it is refused.
  return key !== null && iso.slice(0, 16) !== text.slice(0, 16) ? null : iso;
}

// The booking panel's key of an instant ("YYYYMMDDHHMM").
export function slotKeyOf(instant: string): string {
  const iso = new Date(instant).toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

// The arguments of one submitted command, or null when the form is not
// exactly what the command takes.
export function timeChangeArgumentsOf(
  command: TimeChangeCommand,
  formData: FormData,
): TimeChangeArguments | null {
  const fields = readFormFields(formData);
  const single = (name: string) =>
    formData.getAll(name).length === 1 ? fields.get(name) : undefined;
  if (command === "request") {
    const consultationId = single("consultation");
    const newStart = slotInstantOf(single("slot"));
    return isUuid(consultationId) && newStart !== null
      ? Object.freeze({ consultationId, newStart })
      : null;
  }
  const timeChangeId = single("time_change");
  if (!isUuid(timeChangeId)) {
    return null;
  }
  if (command === "withdraw") {
    return Object.freeze({ timeChangeId });
  }
  const decision = single("decision");
  return decision === "accept" || decision === "decline"
    ? Object.freeze({ timeChangeId, decision })
    : null;
}

async function admitted(
  sources: TimeChangeSources,
): Promise<TimeChangePort | TimeChangeActionState> {
  const admission = await sources.admit();
  if (admission !== "granted") {
    return admission.status === "sign-in-required"
      ? S_SIGN_IN
      : admission.status === "denied"
        ? S_DENIED
        : S_UNAVAILABLE;
  }
  const port = await portFrom(sources.port);
  if (port === null || !(await sources.bound())) {
    return S_UNAVAILABLE;
  }
  return port;
}

const isState = (value: unknown): value is TimeChangeActionState =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as { status?: unknown }).status === "string";

// One time-change command for the verified participant, after the
// environment binding check. It never throws.
export async function runTimeChangeCommand(
  sources: TimeChangeSources,
  command: TimeChangeCommand,
  formData: FormData,
  destinationOf?: (
    args: TimeChangeArguments,
    outcome: TimeChangeOutcome,
    problem: string | null,
  ) => string | null,
): Promise<TimeChangeActionState> {
  try {
    const args = timeChangeArgumentsOf(command, formData);
    if (args === null) {
      return S_INVALID;
    }
    const port = await admitted(sources);
    if (isState(port)) {
      return port;
    }
    return settleTimeChange(
      command,
      await attempt(() => port.call(command, args)),
      destinationOf === undefined
        ? undefined
        : (outcome, problem) => destinationOf(args, outcome, problem),
    );
  } catch {
    return S_UNAVAILABLE;
  }
}

// The client's request: a requested change (or one already pending) opens
// the Consultation page; a time no longer available opens the picker again
// with the notice.
export function requestDestinationOf(
  args: TimeChangeArguments,
  outcome: TimeChangeOutcome,
): string | null {
  if (args.consultationId === undefined) {
    return null;
  }
  if (outcome === "requested" || outcome === "change_pending") {
    return `/client/consultations/${args.consultationId}`;
  }
  if (outcome === "not_available") {
    return `/client/consultations/${args.consultationId}/reschedule?gone=1`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export const MAX_TIME_CHANGE_VIEWS = 50;

// The viewer's time-change views of several of their own Consultations, by
// id; an empty map when nothing is readable (the pages then show no change).
export async function resolveTimeChangeViews(
  sources: Pick<TimeChangeSources, "admit" | "port">,
  consultationIds: readonly string[],
): Promise<ReadonlyMap<string, TimeChangeView>> {
  const empty: ReadonlyMap<string, TimeChangeView> = new Map();
  try {
    const ids = [...new Set(consultationIds)].filter(isUuid);
    if (ids.length === 0 || (await sources.admit()) !== "granted") {
      return empty;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return empty;
    }
    const views = new Map<string, TimeChangeView>();
    for (let index = 0; index < ids.length; index += MAX_TIME_CHANGE_VIEWS) {
      const batch = ids.slice(index, index + MAX_TIME_CHANGE_VIEWS);
      const rows = rowsOf(await attempt(() => port.states(batch)));
      if (rows === null || rows.length > batch.length) {
        return empty;
      }
      for (const row of rows) {
        const view = readTimeChangeView(row);
        if (view === null || !batch.includes(view.consultationId)) {
          return empty;
        }
        views.set(view.consultationId, view);
      }
    }
    return views;
  } catch {
    return empty;
  }
}

// One Consultation's view: "ready" with the view, "none" when the server
// answered no row for it (not the viewer's), or "unavailable".
export type TimeChangeRead =
  | { readonly status: "ready"; readonly view: TimeChangeView }
  | { readonly status: "none" }
  | { readonly status: "unavailable" };

export async function resolveTimeChangeView(
  sources: Pick<TimeChangeSources, "admit" | "port">,
  consultationId: unknown,
): Promise<TimeChangeRead> {
  try {
    if (!isUuid(consultationId) || (await sources.admit()) !== "granted") {
      return Object.freeze({ status: "unavailable" });
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const rows = rowsOf(await attempt(() => port.states([consultationId])));
    if (rows === null || rows.length > 1) {
      return Object.freeze({ status: "unavailable" });
    }
    if (rows.length === 0) {
      return Object.freeze({ status: "none" });
    }
    const view = readTimeChangeView(rows[0]);
    return view === null || view.consultationId !== consultationId
      ? Object.freeze({ status: "unavailable" })
      : Object.freeze({ status: "ready", view });
  } catch {
    return Object.freeze({ status: "unavailable" });
  }
}

// The most days one starts read covers (the database's own bound).
export const MAX_STARTS_DAYS = 32;

export type StartsRead =
  | { readonly status: "ready"; readonly starts: readonly string[] }
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" };

// The client's selectable new starts for one of their own Consultations in
// [from, to) (at most 32 days), as ISO instants in time order.
export async function resolveTimeChangeStarts(
  sources: Pick<TimeChangeSources, "admit" | "port">,
  consultationId: unknown,
  from: unknown,
  to: unknown,
): Promise<StartsRead> {
  try {
    if (
      !isUuid(consultationId) ||
      !isTimestamp(from) ||
      !isTimestamp(to) ||
      Date.parse(to) <= Date.parse(from) ||
      Date.parse(to) - Date.parse(from) > MAX_STARTS_DAYS * 86_400_000
    ) {
      return Object.freeze({ status: "invalid" });
    }
    if ((await sources.admit()) !== "granted") {
      return Object.freeze({ status: "unavailable" });
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const rows = rowsOf(
      await attempt(() => port.starts(consultationId, from, to)),
    );
    if (rows === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const starts: string[] = [];
    for (const row of rows) {
      const fields = readExact(row, ["slot_start", "slot_end"]);
      const start = fields?.get("slot_start");
      const end = fields?.get("slot_end");
      if (
        !isTimestamp(start) ||
        !isTimestamp(end) ||
        Date.parse(end) <= Date.parse(start)
      ) {
        return Object.freeze({ status: "unavailable" });
      }
      starts.push(new Date(Date.parse(start)).toISOString());
    }
    starts.sort();
    return Object.freeze({ status: "ready", starts: Object.freeze(starts) });
  } catch {
    return Object.freeze({ status: "unavailable" });
  }
}

export type AttorneyTimeChangesRead =
  | {
      readonly status: "ready";
      readonly changes: readonly AttorneyTimeChange[];
    }
  | { readonly status: "unavailable" };

// The attorney's awaiting changes and the most recently ended ones (aal2,
// decided by the database).
export async function resolveAttorneyTimeChanges(
  sources: Pick<TimeChangeSources, "admit" | "port">,
): Promise<AttorneyTimeChangesRead> {
  try {
    if ((await sources.admit()) !== "granted") {
      return Object.freeze({ status: "unavailable" });
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const rows = rowsOf(await attempt(() => port.attorneyChanges()));
    if (rows === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const changes: AttorneyTimeChange[] = [];
    for (const row of rows) {
      const change = readAttorneyTimeChange(row);
      if (change === null) {
        return Object.freeze({ status: "unavailable" });
      }
      changes.push(change);
    }
    return Object.freeze({ status: "ready", changes: Object.freeze(changes) });
  } catch {
    return Object.freeze({ status: "unavailable" });
  }
}

// The attorney's change list split at the server's clock: the awaiting
// changes (soonest deadline first) and the ended ones (latest first).
export function attorneyChangeGroups(changes: readonly AttorneyTimeChange[]): {
  readonly awaiting: readonly AttorneyTimeChange[];
  readonly ended: readonly AttorneyTimeChange[];
} {
  const awaiting = changes
    .filter(
      (change) =>
        effectiveState(
          { state: change.state, respond_by: change.respondBy },
          change.serverNow,
        ) === "awaiting_attorney",
    )
    .sort((a, b) => Date.parse(a.respondBy) - Date.parse(b.respondBy));
  const ended = changes
    .filter((change) => !awaiting.includes(change))
    .sort(
      (a, b) =>
        Date.parse(b.decidedAt ?? b.respondBy) -
        Date.parse(a.decidedAt ?? a.respondBy),
    );
  return Object.freeze({
    awaiting: Object.freeze(awaiting),
    ended: Object.freeze(ended),
  });
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P3 limitations): the client's zone beside
// a proposed or new time (P4 4.6's dual-zone line), and the calendar's
// released times over the displayed range
// ---------------------------------------------------------------------------

export const MAX_CLIENT_ZONES = 100;

// The client's effective zone of each of the attorney's own Consultations
// named (null: none stored), by id; an empty map when nothing is readable (the
// screens then show the attorney's time alone). Display only; never throws.
export async function resolveAttorneyClientZones(
  sources: Pick<TimeChangeSources, "admit" | "port">,
  consultationIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  const empty: ReadonlyMap<string, string | null> = new Map();
  try {
    const ids = [...new Set(consultationIds)].filter(isUuid);
    if (ids.length === 0 || (await sources.admit()) !== "granted") {
      return empty;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return empty;
    }
    const zones = new Map<string, string | null>();
    for (let index = 0; index < ids.length; index += MAX_CLIENT_ZONES) {
      const batch = ids.slice(index, index + MAX_CLIENT_ZONES);
      const rows = rowsOf(await attempt(() => port.clientZones(batch)));
      if (rows === null || rows.length > batch.length) {
        return empty;
      }
      for (const row of rows) {
        const fields = readExact(row, ["consultation_id", "timezone_name"]);
        const id = fields?.get("consultation_id");
        const zone = fields?.get("timezone_name");
        if (
          fields === null ||
          !isUuid(id) ||
          !batch.includes(id) ||
          zones.has(id) ||
          !(zone === null || isTimeZone(zone))
        ) {
          return empty;
        }
        zones.set(id, zone as string | null);
      }
    }
    return zones;
  } catch {
    return empty;
  }
}

export const RELEASED_KINDS = Object.freeze([
  "cancelled",
  "moved",
  "completed",
] as const);
export type ReleasedKind = (typeof RELEASED_KINDS)[number];

export type ReleasedTime = {
  readonly kind: ReleasedKind;
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
};

export type ReleasedTimesRead =
  | { readonly status: "ready"; readonly times: readonly ReleasedTime[] }
  | { readonly status: "unavailable" };

// The most days one released-times read covers (the database's own bound).
export const MAX_RELEASED_DAYS = 33;
const MAX_RELEASED_ROWS = 2000;

// The attorney's cancelled, moved and completed Booking times meeting
// [from, to) (aal2, decided by the database); never busy.
export async function resolveReleasedTimes(
  sources: Pick<TimeChangeSources, "admit" | "port">,
  from: string,
  to: string,
): Promise<ReleasedTimesRead> {
  const unavailable = Object.freeze({ status: "unavailable" } as const);
  try {
    const a = Date.parse(from);
    const b = Date.parse(to);
    if (
      !isTimestamp(from) ||
      !isTimestamp(to) ||
      !(a < b) ||
      b - a > MAX_RELEASED_DAYS * 86400000 ||
      (await sources.admit()) !== "granted"
    ) {
      return unavailable;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return unavailable;
    }
    const rows = rowsOf(await attempt(() => port.releasedTimes(from, to)));
    if (rows === null || rows.length > MAX_RELEASED_ROWS) {
      return unavailable;
    }
    const times: ReleasedTime[] = [];
    for (const row of rows) {
      const fields = readExact(row, [
        "entry_kind",
        "entry_id",
        "starts_at",
        "ends_at",
      ]);
      const kind = fields?.get("entry_kind");
      const id = fields?.get("entry_id");
      const startsAt = fields?.get("starts_at");
      const endsAt = fields?.get("ends_at");
      if (
        fields === null ||
        !isOneOf(RELEASED_KINDS, kind) ||
        !isUuid(id) ||
        !isTimestamp(startsAt) ||
        !isTimestamp(endsAt) ||
        !(Date.parse(startsAt) < Date.parse(endsAt))
      ) {
        return unavailable;
      }
      times.push(Object.freeze({ kind, id, startsAt, endsAt }));
    }
    return Object.freeze({ status: "ready", times: Object.freeze(times) });
  } catch {
    return unavailable;
  }
}

export type StaffTimeChangesRead =
  | {
      readonly status: "ready";
      readonly entries: readonly StaffTimeChangeEntry[];
    }
  | { readonly status: "unavailable" };

// Staff: every change and Booking of one Consultation (the capability is the
// database's decision; the page passed the staff gate).
export async function resolveStaffTimeChanges(
  sources: Pick<TimeChangeSources, "port">,
  consultationId: unknown,
): Promise<StaffTimeChangesRead> {
  try {
    if (!isUuid(consultationId)) {
      return Object.freeze({ status: "unavailable" });
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const rows = rowsOf(await attempt(() => port.staffChanges(consultationId)));
    if (rows === null) {
      return Object.freeze({ status: "unavailable" });
    }
    const entries: StaffTimeChangeEntry[] = [];
    for (const row of rows) {
      const entry = readStaffTimeChangeEntry(row);
      if (entry === null) {
        return Object.freeze({ status: "unavailable" });
      }
      entries.push(entry);
    }
    return Object.freeze({ status: "ready", entries: Object.freeze(entries) });
  } catch {
    return Object.freeze({ status: "unavailable" });
  }
}
