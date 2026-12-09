// DEV-001 release 6 staging fixes, phase P2: the reference consultation
// timing as the participants see it (consultation timing, joining and
// ending; the reference prototype's joinWin, rv and End facts).
//
// Pure and injectable. The database decides every instant and every
// transition (consultation_timing_view and the P2 commands); this module only
// reads the stored instants and presence the server answered, works out which
// one deadline window and which room stage the viewer is in at the server's
// own clock reading, and maps each command's fixed outcome to a closed union.
// No timer here decides anything: a countdown at zero asks the server for a
// fresh render, and the server decides again on every submission.
//
// A Consultation without a timing row is the legacy model ("legacy"): every
// legacy screen and command stays as it is.

import type { JoinActionState } from "./consultations.ts";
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
// The view (consultation_timing_view and consultation_timing_views)
// ---------------------------------------------------------------------------

export const TIMING_COLUMNS = Object.freeze([
  "consultation_id",
  "model",
  "request_path",
  "server_now",
  "state",
  "duration_minutes",
  "scheduled_start_at",
  "opens_at",
  "latest_full_start_at",
  "auto_start_until_at",
  "report_from_at",
  "review_at",
  "joinable_at",
  "grace_end_at",
  "arrival_deadline_at",
  "ready_by_at",
  "verification_deadline_at",
  "readiness_at",
  "wait_kind",
  "wait_until_at",
  "second_opportunity_end_at",
  "paid_start_at",
  "start_kind",
  "fixed_end_at",
  "room_closes_at",
  "first_join_cutoff_at",
  "client_absence_recorded_at",
  "client_first_joined_at",
  "attorney_presence",
  "client_presence",
  "attorney_ever_present",
  "attorney_arrived_at",
  "absence_reported_at",
  "absence_report_superseded",
  "opportunity_ended_at",
  "opportunity_end_reason",
  "recovery_choice",
  "refund_review_requested",
  "flagged_for_review",
  "session_ended_at",
  "ended_at",
  "ended_by",
  "end_mode",
  "used_seconds",
  "remaining_seconds",
  "before_first_join",
  "reason_code",
  "proposal_id",
  "proposed_by",
  "proposed_at",
  "proposed_by_me",
  "viewer_role",
] as const);

const INSTANT_COLUMNS = Object.freeze([
  "scheduled_start_at",
  "opens_at",
  "latest_full_start_at",
  "auto_start_until_at",
  "report_from_at",
  "review_at",
  "joinable_at",
  "grace_end_at",
  "arrival_deadline_at",
  "ready_by_at",
  "verification_deadline_at",
  "readiness_at",
  "wait_until_at",
  "second_opportunity_end_at",
  "paid_start_at",
  "fixed_end_at",
  "room_closes_at",
  "first_join_cutoff_at",
  "client_absence_recorded_at",
  "client_first_joined_at",
  "attorney_arrived_at",
  "absence_reported_at",
  "opportunity_ended_at",
  "session_ended_at",
  "ended_at",
  "proposed_at",
] as const);

type InstantColumn = (typeof INSTANT_COLUMNS)[number];

export const TIMING_MODELS = Object.freeze(["legacy", "reference_v1"] as const);
export type TimingModel = (typeof TIMING_MODELS)[number];
export const PRESENCES = Object.freeze([
  "confirmed",
  "uncertain",
  "absent",
] as const);
export type Presence = (typeof PRESENCES)[number];
export const VIEWER_ROLES = Object.freeze(["client", "attorney"] as const);
export type ViewerRole = (typeof VIEWER_ROLES)[number];
export const END_REASONS = Object.freeze([
  "answered",
  "asked",
  "technical",
  "other",
] as const);
export type EndReason = (typeof END_REASONS)[number];
export const RECOVERY_CHOICES = Object.freeze([
  "new_time",
  "another_attorney",
  "refund_review",
] as const);
export type RecoveryChoice = (typeof RECOVERY_CHOICES)[number];
const WAIT_KINDS = Object.freeze(["grace", "second"] as const);
const START_KINDS = Object.freeze([
  "on_time",
  "auto_late",
  "client_late_start",
  "talk_now_readiness",
  "talk_now_client_join",
  "talk_now_wait_end",
] as const);
const OPPORTUNITY_END_REASONS = Object.freeze([
  "client_stopped_waiting",
  "no_full_fit",
  "attorney_unavailable",
  "verification_timeout",
  "ready_by_passed",
  "arrival_deadline",
] as const);
const ENDED_BY = Object.freeze([
  "attorney",
  "client",
  "both",
  "system",
] as const);
const END_MODES = Object.freeze(["unilateral", "agreed", "fixed_end"] as const);
const PROPOSERS = Object.freeze(["client", "attorney"] as const);
const PATHS = Object.freeze(["instant", "scheduled"] as const);
const STATE = /^[a-z][a-z_]{1,31}$/;

// One timing view, every instant in milliseconds since the epoch.
export type TimingView = Readonly<Record<InstantColumn, number | null>> & {
  readonly consultation_id: string;
  readonly model: TimingModel;
  readonly request_path: "instant" | "scheduled";
  readonly server_now: number;
  readonly state: string | null;
  readonly duration_minutes: number | null;
  readonly wait_kind: (typeof WAIT_KINDS)[number] | null;
  readonly start_kind: (typeof START_KINDS)[number] | null;
  readonly attorney_presence: Presence | null;
  readonly client_presence: Presence | null;
  readonly attorney_ever_present: boolean | null;
  readonly absence_report_superseded: boolean | null;
  readonly opportunity_end_reason:
    (typeof OPPORTUNITY_END_REASONS)[number] | null;
  readonly recovery_choice: RecoveryChoice | null;
  readonly refund_review_requested: boolean | null;
  readonly flagged_for_review: boolean | null;
  readonly ended_by: (typeof ENDED_BY)[number] | null;
  readonly end_mode: (typeof END_MODES)[number] | null;
  readonly used_seconds: number | null;
  readonly remaining_seconds: number | null;
  readonly before_first_join: boolean | null;
  readonly reason_code: EndReason | null;
  readonly proposal_id: string | null;
  readonly proposed_by: (typeof PROPOSERS)[number] | null;
  readonly proposed_by_me: boolean | null;
  readonly viewer_role: ViewerRole;
  // PS-A7: the Talk Now client cutoff, in seconds, frozen with the row (the
  // earlier fixed 600 s when the database does not answer it).
  readonly client_cutoff_seconds: number;
};

const nullableOf =
  <T extends string>(list: readonly T[]) =>
  (value: unknown): value is T | null =>
    value === null || isOneOf(list, value);
const nullableBoolean = (value: unknown): value is boolean | null =>
  value === null || typeof value === "boolean";
const nullableWhole = (value: unknown): value is number | null =>
  value === null ||
  (typeof value === "number" && Number.isInteger(value) && value >= 0);

// One row of the timing view, or null when anything is unexpected (an extra
// or missing column, an unknown value, an instant that is not one).
export function readTimingView(row: unknown): TimingView | null {
  // PS-A7: client_cutoff_seconds is the one column a database without the
  // configuration migration does not answer; the view reads either way.
  let exact = row;
  let cutoffSeconds: unknown = DEFAULT_TALK_NOW_CLIENT_CUTOFF_SECONDS;
  if (
    typeof row === "object" &&
    row !== null &&
    !Array.isArray(row) &&
    "client_cutoff_seconds" in row
  ) {
    const { client_cutoff_seconds: answered, ...rest } = row as Record<
      string,
      unknown
    >;
    exact = rest;
    cutoffSeconds =
      answered === null ? DEFAULT_TALK_NOW_CLIENT_CUTOFF_SECONDS : answered;
  }
  if (
    typeof cutoffSeconds !== "number" ||
    !Number.isInteger(cutoffSeconds) ||
    cutoffSeconds < 1 ||
    cutoffSeconds > 86400
  ) {
    return null;
  }
  const fields = readExact(exact, TIMING_COLUMNS);
  if (fields === null) {
    return null;
  }
  const value = (key: (typeof TIMING_COLUMNS)[number]) => fields.get(key);
  const instants: Partial<Record<InstantColumn, number | null>> = {};
  for (const column of INSTANT_COLUMNS) {
    const instant = value(column);
    if (instant === null) {
      instants[column] = null;
    } else if (isTimestamp(instant)) {
      instants[column] = Date.parse(instant);
    } else {
      return null;
    }
  }
  const serverNow = value("server_now");
  const state = value("state");
  const checks = [
    isUuid(value("consultation_id")),
    isOneOf(TIMING_MODELS, value("model")),
    isOneOf(PATHS, value("request_path")),
    isTimestamp(serverNow),
    state === null || (typeof state === "string" && STATE.test(state)),
    nullableWhole(value("duration_minutes")),
    nullableOf(WAIT_KINDS)(value("wait_kind")),
    nullableOf(START_KINDS)(value("start_kind")),
    nullableOf(PRESENCES)(value("attorney_presence")),
    nullableOf(PRESENCES)(value("client_presence")),
    nullableBoolean(value("attorney_ever_present")),
    nullableBoolean(value("absence_report_superseded")),
    nullableOf(OPPORTUNITY_END_REASONS)(value("opportunity_end_reason")),
    nullableOf(RECOVERY_CHOICES)(value("recovery_choice")),
    nullableBoolean(value("refund_review_requested")),
    nullableBoolean(value("flagged_for_review")),
    nullableOf(ENDED_BY)(value("ended_by")),
    nullableOf(END_MODES)(value("end_mode")),
    nullableWhole(value("used_seconds")),
    nullableWhole(value("remaining_seconds")),
    nullableBoolean(value("before_first_join")),
    nullableOf(END_REASONS)(value("reason_code")),
    value("proposal_id") === null || isUuid(value("proposal_id")),
    nullableOf(PROPOSERS)(value("proposed_by")),
    nullableBoolean(value("proposed_by_me")),
    isOneOf(VIEWER_ROLES, value("viewer_role")),
  ];
  if (checks.some((check) => !check)) {
    return null;
  }
  const view = Object.fromEntries(
    TIMING_COLUMNS.map((column) => [column, value(column)]),
  );
  return Object.freeze({
    ...view,
    ...instants,
    server_now: Date.parse(serverNow as string),
    client_cutoff_seconds: cutoffSeconds,
  }) as TimingView;
}

export const isReference = (view: TimingView | null): view is TimingView =>
  view !== null && view.model === "reference_v1";

// ---------------------------------------------------------------------------
// The one deadline window (the reference's joinWin, MAIN:3821-3842)
// ---------------------------------------------------------------------------

// PS-A7: the client may first join until the configured cutoff after the
// readiness (frozen with the row; 10 minutes where the database does not
// answer it, the figure that applied before the configuration existed).
const DEFAULT_TALK_NOW_CLIENT_CUTOFF_SECONDS = 600;
// TN-S1: a second opportunity shorter than this is announced as shorter.
const SHORT_SECOND_MS = 120_000;

export type JoinWindowKind =
  | "confirming"
  | "join"
  | "att_late"
  | "att_late_full"
  | "start_now"
  | "client_join"
  | "client_late";

export type JoinWindow = {
  readonly kind: JoinWindowKind;
  readonly scheduled: boolean;
  readonly from: number | null;
  readonly until: number | null;
  // When the engine opens its review case if the window ends unmet.
  readonly caseAt: number | null;
  // Talk Now: the attorney-arrival deadline AD.
  readonly lateUntil: number | null;
  // Scheduled: from when the client may report the attorney absent.
  readonly reportAt: number | null;
  // Scheduled: when the client's absence was recorded.
  readonly recAt: number | null;
  // Talk Now: until when the client may still first join.
  readonly joinBy: number | null;
  readonly second: boolean;
  readonly short: boolean;
};

// Whether the paid time has ended for good (the End record or the session
// end), or the Consultation is otherwise over.
export function timingOver(view: TimingView): boolean {
  return (
    view.session_ended_at !== null ||
    view.ended_at !== null ||
    (view.state !== null &&
      ["completed", "cancelled", "no_show", "technical_failure"].includes(
        view.state,
      ))
  );
}

// The client did not first join by the cutoff.
export function cutoffPassed(view: TimingView, now: number): boolean {
  return (
    view.first_join_cutoff_at !== null &&
    view.client_first_joined_at === null &&
    now >= view.first_join_cutoff_at
  );
}

const cannotGoAhead = (view: TimingView) =>
  view.request_path === "instant" && view.opportunity_ended_at !== null;

const isLive = (view: TimingView, now: number) =>
  view.paid_start_at !== null && now >= view.paid_start_at;

// The scheduled S + auto start (the view answers min and max of it with R).
function autoEndOf(view: TimingView): number | null {
  const until = view.auto_start_until_at;
  const review = view.review_at;
  if (until === null || review === null) {
    return null;
  }
  const full = view.latest_full_start_at;
  return full !== null && full > until ? until : review;
}

function talkNowJoinBy(view: TimingView): number | null {
  if (view.first_join_cutoff_at !== null) {
    return view.first_join_cutoff_at;
  }
  return view.readiness_at === null
    ? null
    : view.readiness_at + view.client_cutoff_seconds * 1000;
}

const windowOf = (
  kind: JoinWindowKind,
  scheduled: boolean,
  fields: Partial<Omit<JoinWindow, "kind" | "scheduled">>,
): JoinWindow =>
  Object.freeze({
    kind,
    scheduled,
    from: null,
    until: null,
    caseAt: null,
    lateUntil: null,
    reportAt: null,
    recAt: null,
    joinBy: null,
    second: false,
    short: false,
    ...fields,
  });

export function joinWindowOf(view: TimingView, now: number): JoinWindow | null {
  if (
    !isReference(view) ||
    timingOver(view) ||
    cutoffPassed(view, now) ||
    cannotGoAhead(view)
  ) {
    return null;
  }
  if (view.request_path === "instant") {
    if (isLive(view, now)) {
      const joinBy = talkNowJoinBy(view);
      return view.client_first_joined_at === null && joinBy !== null
        ? windowOf("client_late", false, {
            from: view.paid_start_at,
            until: joinBy,
            caseAt: joinBy,
          })
        : null;
    }
    const j0 = view.joinable_at;
    if (j0 === null) {
      return windowOf("confirming", false, {});
    }
    if (view.wait_kind !== null && view.paid_start_at === null) {
      const second = view.wait_kind === "second";
      return windowOf("client_join", false, {
        from: second ? view.readiness_at : j0,
        until: view.wait_until_at,
        joinBy: talkNowJoinBy(view),
        second,
        short:
          second &&
          view.second_opportunity_end_at !== null &&
          view.readiness_at !== null &&
          view.second_opportunity_end_at - view.readiness_at < SHORT_SECOND_MS,
      });
    }
    if (view.readiness_at === null) {
      const g = view.grace_end_at;
      const ad = view.arrival_deadline_at;
      return g !== null && now < g
        ? windowOf("join", false, {
            from: j0,
            until: g,
            lateUntil: ad,
            caseAt: ad,
          })
        : windowOf("att_late", false, { from: g, until: ad, caseAt: ad });
    }
    return null;
  }
  const opens = view.opens_at;
  if (opens === null || now < opens || view.opportunity_ended_at !== null) {
    return null;
  }
  if (isLive(view, now)) {
    return view.client_first_joined_at === null &&
      view.first_join_cutoff_at !== null
      ? windowOf("client_late", true, {
          from: view.paid_start_at,
          until: view.first_join_cutoff_at,
          caseAt: view.first_join_cutoff_at,
          recAt: view.client_absence_recorded_at,
        })
      : null;
  }
  const start = view.scheduled_start_at;
  const autoEnd = autoEndOf(view);
  if (view.paid_start_at !== null || start === null || autoEnd === null) {
    return null;
  }
  if (now < start) {
    return null;
  }
  const full = view.latest_full_start_at ?? autoEnd;
  const caseAt = Math.max(autoEnd, full);
  const attorneyIn = view.attorney_presence === "confirmed";
  if (now < autoEnd) {
    return attorneyIn
      ? null
      : windowOf("att_late", true, {
          from: start,
          until: Math.min(autoEnd, full),
          caseAt,
          reportAt: view.report_from_at,
        });
  }
  return windowOf(attorneyIn ? "start_now" : "att_late_full", true, {
    from: autoEnd,
    until: full,
    caseAt,
  });
}

// ---------------------------------------------------------------------------
// The room stage (the reference's rv, MAIN:4789-4905)
// ---------------------------------------------------------------------------

export type RoomPhase =
  | "cant"
  | "ended"
  | "released"
  | "recovery"
  | "cutoff"
  | "not_open"
  | "check"
  | "away"
  | "waiting"
  | "live";

export type RoomStage = {
  readonly phase: RoomPhase;
  // The viewer is connected (their presence is confirmed).
  readonly joined: boolean;
  // The other participant is connected.
  readonly otherIn: boolean;
  readonly live: boolean;
  // Whether the viewer may open the media room now (the server decides
  // again on submission).
  readonly joinable: boolean;
  // Whether the End control is offered (the paid time is running).
  readonly canEnd: boolean;
};

export function roomStageOf(view: TimingView, now: number): RoomStage {
  const isAttorney = view.viewer_role === "attorney";
  const attorneyIn = view.attorney_presence === "confirmed";
  const clientIn = view.client_presence === "confirmed";
  const joined = isAttorney ? attorneyIn : clientIn;
  const otherIn = isAttorney ? clientIn : attorneyIn;
  const live = isLive(view, now) && !timingOver(view);
  const stage = (
    phase: RoomPhase,
    joinable: boolean,
    canEnd = false,
  ): RoomStage =>
    Object.freeze({ phase, joined, otherIn, live, joinable, canEnd });
  if (cannotGoAhead(view)) {
    return stage("cant", false);
  }
  if (timingOver(view)) {
    return stage("ended", false);
  }
  if (view.opportunity_ended_at !== null) {
    return stage(isAttorney ? "released" : "recovery", false);
  }
  if (!isAttorney && cutoffPassed(view, now)) {
    return stage("cutoff", false);
  }
  const opens =
    view.request_path === "scheduled" ? view.opens_at : view.joinable_at;
  const open = opens !== null && now >= opens;
  if (!joined) {
    if (view.request_path === "scheduled" && !open) {
      return stage("not_open", false);
    }
    const everJoined = isAttorney
      ? view.attorney_ever_present === true
      : view.client_first_joined_at !== null;
    return stage(live && everJoined ? "away" : "check", open);
  }
  return live ? stage("live", true, true) : stage("waiting", true);
}

// ---------------------------------------------------------------------------
// The End facts (the reference's endFacts, MAIN:4810-4822)
// ---------------------------------------------------------------------------

// Whole minutes left, rounded up (the design's minutesLeft).
export function minutesLeft(end: number, now: number): number {
  return Math.max(Math.ceil((end - now) / 60_000), 0);
}

// Whole minutes remaining, rounded down: the rounding of the End record's
// remaining time (remaining_seconds, whole minutes), so the End dialog's
// "{N} minutes remain" and the recorded time remaining agree (final
// retest).
export function remainingMinutes(end: number, now: number): number {
  return Math.max(Math.floor((end - now) / 60_000), 0);
}

export type EndFacts = {
  readonly early: boolean;
  readonly startedAt: number | null;
  readonly endedAt: number;
  readonly usedMinutes: number;
  // Only for an early end.
  readonly remainingMinutes: number | null;
  // Who ended it, from the viewer's side.
  readonly endedBy: "you" | "other" | "both" | "scheduled";
  // The attorney's own reason (their end or an agreed end), for the attorney
  // only.
  readonly reason: EndReason | null;
};

export function endFactsOf(view: TimingView, now: number): EndFacts | null {
  if (!isReference(view) || !timingOver(view)) {
    return null;
  }
  const end =
    view.ended_at ?? view.session_ended_at ?? view.fixed_end_at ?? now;
  const started = view.paid_start_at;
  const fixed = view.fixed_end_at;
  const byPerson =
    view.ended_by !== null &&
    view.ended_by !== "system" &&
    view.end_mode !== "fixed_end";
  const early = byPerson && fixed !== null && end < fixed;
  const role = view.viewer_role;
  const endedBy: EndFacts["endedBy"] = !byPerson
    ? "scheduled"
    : view.ended_by === "both"
      ? "both"
      : view.ended_by === role
        ? "you"
        : "other";
  return Object.freeze({
    early,
    startedAt: started,
    endedAt: end,
    usedMinutes:
      view.used_seconds !== null
        ? Math.floor(view.used_seconds / 60)
        : Math.floor(Math.max(0, end - (started ?? end)) / 60_000),
    // The recorded remaining time in whole minutes (as the End dialog
    // rounds it; final retest).
    remainingMinutes:
      early && fixed !== null
        ? view.remaining_seconds !== null
          ? Math.floor(view.remaining_seconds / 60)
          : remainingMinutes(fixed, end)
        : null,
    endedBy,
    // The attorney's own reason, also on an end by agreement the attorney
    // took part in (final retest).
    reason:
      role === "attorney" &&
      (view.ended_by === "attorney" || view.ended_by === "both")
        ? view.reason_code
        : null,
  });
}

// ---------------------------------------------------------------------------
// Commands: each one's fixed outcomes (anything else is unconfirmed)
// ---------------------------------------------------------------------------

const COMPLETION_OUTCOMES = [
  "completed",
  "conflict",
  "configuration_unavailable",
  "not_live",
] as const;

export const TIMING_COMMAND_OUTCOMES = Object.freeze({
  join: Object.freeze([
    "present",
    "waiting",
    "started",
    "live",
    "not_open_yet",
    "ended",
    "join_closed",
    "legacy",
    "not_found",
    "configuration_unavailable",
  ] as const),
  tick: Object.freeze(["ok", "not_joined", "ended", "not_found"] as const),
  report_absence: Object.freeze([
    "recorded",
    "already_recorded",
    "too_early",
    "attorney_present",
    "not_applicable",
    "not_found",
  ] as const),
  client_start: Object.freeze([
    "started",
    "too_early",
    "attorney_not_present",
    "no_full_fit",
    "opportunity_ended",
    "already_started",
    "not_applicable",
    "not_found",
    "ended",
    "not_ready",
    "configuration_unavailable",
    "not_open_yet",
    "window_passed",
    "attorney_in_consultation",
    "payment_not_ready",
    "not_eligible",
    "eligibility_unavailable",
    "conflict",
  ] as const),
  stop_waiting: Object.freeze([
    "stopped",
    "too_early",
    "already_ended",
    "already_started",
    "not_applicable",
    "not_found",
  ] as const),
  recovery_choice: Object.freeze([
    "recorded",
    "already_recorded",
    "not_applicable",
    "not_found",
  ] as const),
  end_early: Object.freeze([
    ...COMPLETION_OUTCOMES,
    "session_ended",
    "not_found",
    "legacy",
    "ended",
    "not_started",
    "not_early",
    "reason_required",
  ] as const),
  client_end: Object.freeze([
    ...COMPLETION_OUTCOMES,
    "not_found",
    "confirmation_required",
    "not_applicable",
    "ended",
    "not_started",
    "not_early",
  ] as const),
  propose_end: Object.freeze([
    "proposed",
    "already_proposed",
    "not_live",
    "not_found",
  ] as const),
  answer_proposal: Object.freeze([
    "accepted",
    "declined",
    "lapsed",
    "not_found",
    "configuration_unavailable",
  ] as const),
  withdraw_proposal: Object.freeze(["withdrawn", "not_found"] as const),
});

export type TimingCommand = keyof typeof TIMING_COMMAND_OUTCOMES;
export type TimingOutcome<C extends TimingCommand = TimingCommand> =
  (typeof TIMING_COMMAND_OUTCOMES)[C][number];

// One call's answer as the adapter reports it: the outcome text the database
// answered (a scalar or the "outcome" of its one row) and, for the tick,
// whether anything changed.
export type TimingCallAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly changed: boolean;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type TimingArguments = {
  readonly consultationId?: string;
  readonly proposalId?: string;
  readonly reasonCode?: EndReason | null;
  readonly reasonNote?: string | null;
  readonly choice?: RecoveryChoice;
  readonly confirmed?: boolean;
  readonly accept?: boolean;
};

export type TimingPort = {
  readonly view: (consultationId: string) => Promise<RowsResult>;
  readonly views: (consultationIds: readonly string[]) => Promise<RowsResult>;
  readonly call: (
    command: TimingCommand,
    args: TimingArguments,
  ) => Promise<TimingCallAnswer>;
  // Staff (manage_consultation_operations, decided by the database): the
  // timeline read and the audited read of an "Other" description.
  readonly staffTiming: (consultationId: string) => Promise<RowsResult>;
  readonly staffNote: (consultationId: string) => Promise<RowsResult>;
};

export type TimingActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly command: TimingCommand;
      readonly outcome: TimingOutcome;
      readonly changed: boolean;
    }
  | { readonly status: "invalid" }
  | { readonly status: "unconfirmed" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | StepUpRequired;

export const INITIAL_TIMING_STATE: TimingActionState = Object.freeze({
  status: "idle",
});

const T_INVALID = Object.freeze({ status: "invalid" } as const);
const T_UNCONFIRMED = Object.freeze({ status: "unconfirmed" } as const);
const T_DENIED = Object.freeze({ status: "denied" } as const);
const T_UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const T_SIGN_IN = Object.freeze({ status: "sign-in-required" } as const);

// Maps one call's answer through the command's fixed outcomes. "denied" and
// "invalid" are always refusals; a database rejection inside the call
// committed nothing; anything unknown is unconfirmed.
export function settleTiming(
  command: TimingCommand,
  answer: unknown,
): TimingActionState {
  const fields = readExact(answer, ["kind", "outcome", "changed"]);
  if (fields?.get("kind") === "answer") {
    const outcome = fields.get("outcome");
    const changed = fields.get("changed") === true;
    if (outcome === "denied") {
      return T_DENIED;
    }
    if (outcome === "invalid") {
      return T_INVALID;
    }
    const outcomes: readonly string[] = TIMING_COMMAND_OUTCOMES[command];
    if (typeof outcome === "string" && outcomes.includes(outcome)) {
      return Object.freeze({
        status: "outcome",
        command,
        outcome: outcome as TimingOutcome,
        changed,
      });
    }
    return T_UNCONFIRMED;
  }
  return readExact(answer, ["kind"])?.get("kind") === "rejected"
    ? T_UNAVAILABLE
    : T_UNCONFIRMED;
}

// ---------------------------------------------------------------------------
// Use cases
// ---------------------------------------------------------------------------

export type TimingAdmission =
  | "granted"
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export type TimingSources = {
  // Re-establishes the verified participant on the server.
  readonly admit: () => Promise<TimingAdmission>;
  // Whether the deployment's environment binding is recorded and matches.
  readonly bound: () => Promise<boolean>;
  readonly timing: () => Promise<TimingPort | null>;
};

export type TimingRead =
  | { readonly status: "reference"; readonly view: TimingView }
  | { readonly status: "legacy" }
  | { readonly status: "unavailable" };

const LEGACY_READ = Object.freeze({ status: "legacy" } as const);
const UNAVAILABLE_READ = Object.freeze({ status: "unavailable" } as const);

// The viewer's timing of one of their own Consultations. A legacy
// Consultation reads "legacy"; nothing readable reads "unavailable". It
// never throws.
export async function resolveTiming(
  sources: Pick<TimingSources, "admit" | "timing">,
  consultationId: unknown,
): Promise<TimingRead> {
  try {
    if (!isUuid(consultationId) || (await sources.admit()) !== "granted") {
      return UNAVAILABLE_READ;
    }
    const port = await portFrom(sources.timing);
    if (port === null) {
      return UNAVAILABLE_READ;
    }
    const rows = rowsOf(await attempt(() => port.view(consultationId)));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE_READ;
    }
    const view = readTimingView(rows[0]);
    if (view === null || view.consultation_id !== consultationId) {
      return UNAVAILABLE_READ;
    }
    return view.model === "legacy"
      ? LEGACY_READ
      : Object.freeze({ status: "reference", view });
  } catch {
    return UNAVAILABLE_READ;
  }
}

// The most Consultations one batched read covers (the database's own bound).
export const MAX_TIMING_VIEWS = 200;

// The reference-model timings of several of the viewer's Consultations, by
// id (legacy ones are left out); an empty map when nothing is readable.
export async function resolveTimingViews(
  sources: Pick<TimingSources, "admit" | "timing">,
  consultationIds: readonly string[],
): Promise<ReadonlyMap<string, TimingView>> {
  const empty: ReadonlyMap<string, TimingView> = new Map();
  try {
    const ids = [...new Set(consultationIds)].filter(isUuid);
    if (
      ids.length === 0 ||
      ids.length > MAX_TIMING_VIEWS ||
      (await sources.admit()) !== "granted"
    ) {
      return empty;
    }
    const port = await portFrom(sources.timing);
    if (port === null) {
      return empty;
    }
    const rows = rowsOf(await attempt(() => port.views(ids)));
    if (rows === null || rows.length > ids.length) {
      return empty;
    }
    const views = new Map<string, TimingView>();
    for (const row of rows) {
      const view = readTimingView(row);
      if (view === null || !ids.includes(view.consultation_id)) {
        return empty;
      }
      if (view.model === "reference_v1") {
        views.set(view.consultation_id, view);
      }
    }
    return views;
  } catch {
    return empty;
  }
}

// The arguments of one submitted command, from the form, or null when the
// form is not exactly what the command takes.
export function timingArgumentsOf(
  command: TimingCommand,
  formData: FormData,
): TimingArguments | null {
  const fields = readFormFields(formData);
  const single = (name: string) =>
    formData.getAll(name).length === 1 ? fields.get(name) : undefined;
  if (command === "answer_proposal" || command === "withdraw_proposal") {
    const proposalId = single("proposal");
    if (!isUuid(proposalId)) {
      return null;
    }
    if (command === "withdraw_proposal") {
      return Object.freeze({ proposalId });
    }
    const accept = single("accept");
    return accept === "yes" || accept === "no"
      ? Object.freeze({ proposalId, accept: accept === "yes" })
      : null;
  }
  const consultationId = single("consultation");
  if (!isUuid(consultationId)) {
    return null;
  }
  switch (command) {
    case "recovery_choice": {
      const choice = single("choice");
      return isOneOf(RECOVERY_CHOICES, choice)
        ? Object.freeze({ consultationId, choice })
        : null;
    }
    case "client_end":
      return Object.freeze({
        consultationId,
        confirmed: single("confirmed") === "yes",
      });
    case "end_early":
    case "propose_end": {
      const reason = single("reason");
      if (reason === undefined || reason === "") {
        // The client's proposal carries no reason; the attorney's needs one
        // (the database refuses it otherwise).
        return Object.freeze({
          consultationId,
          reasonCode: null,
          reasonNote: null,
        });
      }
      if (!isOneOf(END_REASONS, reason)) {
        return null;
      }
      const note = (single("note") ?? "").trim();
      if (reason === "other") {
        return note === "" || note.length > 1000
          ? null
          : Object.freeze({
              consultationId,
              reasonCode: reason,
              reasonNote: note,
            });
      }
      return Object.freeze({
        consultationId,
        reasonCode: reason,
        reasonNote: null,
      });
    }
    default:
      return Object.freeze({ consultationId });
  }
}

// One P2 command for the verified participant, after the environment
// binding check. It never throws.
export async function runTimingCommand(
  sources: TimingSources,
  command: TimingCommand,
  formData: FormData,
): Promise<TimingActionState> {
  try {
    const args = timingArgumentsOf(command, formData);
    if (args === null) {
      return T_INVALID;
    }
    const admission = await sources.admit();
    if (admission !== "granted") {
      return admission.status === "sign-in-required"
        ? T_SIGN_IN
        : admission.status === "denied"
          ? T_DENIED
          : T_UNAVAILABLE;
    }
    const port = await portFrom(sources.timing);
    if (port === null || !(await sources.bound())) {
      return T_UNAVAILABLE;
    }
    return settleTiming(command, await attempt(() => port.call(command, args)));
  } catch {
    return T_UNAVAILABLE;
  }
}

// The commands each participant may send.
export const CLIENT_TIMING_COMMANDS: readonly TimingCommand[] = Object.freeze([
  "join",
  "tick",
  "report_absence",
  "client_start",
  "stop_waiting",
  "recovery_choice",
  "client_end",
  "propose_end",
  "answer_proposal",
  "withdraw_proposal",
]);
export const ATTORNEY_TIMING_COMMANDS: readonly TimingCommand[] = Object.freeze(
  [
    "join",
    "tick",
    "end_early",
    "propose_end",
    "answer_proposal",
    "withdraw_proposal",
  ],
);

// The reference join: once consultation_join answered that the participant
// may be in the room ("present", "waiting", "started", "live"; "legacy" for a
// Consultation without a timing row) the media access follows ("proceed");
// otherwise the join's own fixed answer.
export function joinStateOf(
  state: TimingActionState,
): JoinActionState | "proceed" {
  switch (state.status) {
    case "outcome":
      switch (state.outcome) {
        case "present":
        case "waiting":
        case "started":
        case "live":
        case "legacy":
          return "proceed";
        case "not_open_yet":
        case "ended":
        case "join_closed":
        case "not_found":
        case "configuration_unavailable":
          return Object.freeze({ status: "outcome", outcome: state.outcome });
        default:
          return T_UNCONFIRMED;
      }
    case "invalid":
      return Object.freeze({ status: "outcome", outcome: "not_found" });
    case "idle":
      return T_UNCONFIRMED;
    default:
      return state;
  }
}

// One of the participant's own commands from a form: exactly one "command"
// field naming a command in the participant's list (never the join or the
// tick, which have their own actions). Anything else is invalid and nothing
// is sent.
export async function runTimingForm(
  sources: TimingSources,
  allowed: readonly TimingCommand[],
  formData: FormData,
): Promise<TimingActionState> {
  const command = formData.get("command");
  if (
    formData.getAll("command").length !== 1 ||
    typeof command !== "string" ||
    command === "join" ||
    command === "tick" ||
    !allowed.includes(command as TimingCommand)
  ) {
    return T_INVALID;
  }
  return runTimingCommand(sources, command as TimingCommand, formData);
}

// The reference join: consultation_join first; only when it answers that the
// participant may be in the room does the media access (the participant's
// legacy join use case, given here) follow.
export async function joinReferenceConsultation(
  sources: TimingSources,
  formData: FormData,
  mediaJoin: (formData: FormData) => Promise<JoinActionState>,
): Promise<JoinActionState> {
  const joined = joinStateOf(await runTimingCommand(sources, "join", formData));
  return joined === "proceed" ? mediaJoin(formData) : joined;
}

// The presence tick's answer to the page: "changed" asks for one fresh
// render (a transition the server made, the end, an end-by-agreement
// proposal made or answered since the render the page shows, or a paid start
// the render does not show: final retest, a start made by the participant's
// own join, the other participant's call or the timer, which this tick's
// own answer does not report as changed).
export type PresenceTickState =
  { readonly status: "changed" } | { readonly status: "unchanged" };

const TICK_CHANGED: PresenceTickState = Object.freeze({ status: "changed" });
const TICK_UNCHANGED: PresenceTickState = Object.freeze({
  status: "unchanged",
});
const PROPOSAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function presenceTick(
  sources: TimingSources,
  consultationId: string,
  knownProposal: string | null,
  knownStarted: boolean,
): Promise<PresenceTickState> {
  if (
    typeof consultationId !== "string" ||
    typeof knownStarted !== "boolean" ||
    (knownProposal !== null &&
      (typeof knownProposal !== "string" || !PROPOSAL_ID.test(knownProposal)))
  ) {
    return TICK_UNCHANGED;
  }
  const form = new FormData();
  form.set("consultation", consultationId);
  const state = await runTimingCommand(sources, "tick", form);
  if (state.status !== "outcome") {
    return TICK_UNCHANGED;
  }
  if (state.changed || state.outcome === "ended") {
    return TICK_CHANGED;
  }
  if (state.outcome !== "ok") {
    return TICK_UNCHANGED;
  }
  const read = await resolveTiming(sources, consultationId);
  return read.status === "reference" &&
    (read.view.proposal_id !== knownProposal ||
      (read.view.paid_start_at !== null) !== knownStarted)
    ? TICK_CHANGED
    : TICK_UNCHANGED;
}

// ---------------------------------------------------------------------------
// Staff: the timeline (staff_consultation_timing) and the audited "Other"
// description (staff_consultation_end_reason_note)
// ---------------------------------------------------------------------------

export type TimelineEvent =
  | "attorney_joined"
  | "attorney_left"
  | "attorney_uncertain"
  | "client_connected"
  | "client_left"
  | "client_lost"
  | "absence_reported"
  | "client_started"
  | "client_stopped_waiting"
  | "recovery_choice"
  | "client_ended"
  | "attorney_ended"
  | "both_ended"
  | "fixed_end"
  | "observation"
  | "flagged";

export type TimelineEntry = {
  readonly at: number;
  readonly event: TimelineEvent;
  // recovery_choice: the choice; observation: what was observed; flagged:
  // the rule.
  readonly detail: string | null;
};

export const STAFF_DEADLINE_KEYS = Object.freeze([
  "scheduled_start_at",
  "latest_full_start_at",
  "paid_start_at",
  "fixed_end_at",
  "first_join_cutoff_at",
  "joinable_at",
  "grace_end_at",
  "arrival_deadline_at",
  "ready_by_at",
] as const);

export type StaffTimeline = {
  readonly consultationId: string;
  readonly path: "instant" | "scheduled";
  readonly deadlines: readonly {
    readonly key: (typeof STAFF_DEADLINE_KEYS)[number];
    readonly at: number;
  }[];
  readonly entries: readonly TimelineEntry[];
  readonly end: {
    readonly endedBy: string;
    readonly mode: string;
    readonly reasonCode: EndReason | null;
    readonly notePresent: boolean;
    readonly beforeFirstJoin: boolean;
    readonly usedSeconds: number | null;
    readonly early: boolean;
  } | null;
};

const own = (value: unknown, key: string): unknown =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

// An instant of the staff read, or null (absent or not one).
const instantOf = (value: unknown): number | null =>
  isTimestamp(value) ? Date.parse(value) : null;

// One staff timing row: null when it is malformed; "legacy" without a
// timing row.
export function readStaffTiming(row: unknown): StaffTimeline | "legacy" | null {
  const fields = readExact(row, [
    "consultation_id",
    "jurisdiction_id",
    "model",
    "timing",
  ]);
  if (fields === null || !isUuid(fields.get("consultation_id"))) {
    return null;
  }
  const model = fields.get("model");
  const timing = fields.get("timing");
  if (model === "legacy" && timing === null) {
    return "legacy";
  }
  const t = own(timing, "row");
  const path = own(t, "request_path");
  if (model !== "reference_v1" || !isOneOf(PATHS, path)) {
    return null;
  }
  const at = (key: string) => instantOf(own(t, key));
  const deadlines = STAFF_DEADLINE_KEYS.flatMap((key) => {
    const instant = at(key);
    return instant === null ? [] : [{ key, at: instant }];
  });
  const entries: TimelineEntry[] = [];
  const add = (
    instant: number | null,
    event: TimelineEvent,
    detail: string | null = null,
  ) => {
    if (instant !== null) {
      entries.push(Object.freeze({ at: instant, event, detail }));
    }
  };
  const spans = own(timing, "spans");
  if (!Array.isArray(spans)) {
    return null;
  }
  const presence = {
    attorney: own(timing, "attorney_presence"),
    client: own(timing, "client_presence"),
  };
  spans.forEach((span, index) => {
    const party = own(span, "party");
    const first = instantOf(own(span, "first_seen_at"));
    const last = instantOf(own(span, "last_seen_at"));
    if ((party !== "attorney" && party !== "client") || first === null) {
      return;
    }
    add(first, party === "attorney" ? "attorney_joined" : "client_connected");
    const latest = !spans
      .slice(index + 1)
      .some((other) => own(other, "party") === party);
    const current = presence[party];
    if (latest && current === "confirmed") {
      return;
    }
    add(
      last,
      latest && current === "uncertain"
        ? party === "attorney"
          ? "attorney_uncertain"
          : "client_lost"
        : party === "attorney"
          ? "attorney_left"
          : "client_left",
    );
  });
  add(at("absence_reported_at"), "absence_reported");
  if (own(t, "start_kind") === "client_late_start") {
    add(at("paid_start_at"), "client_started");
  }
  if (own(t, "opportunity_end_reason") === "client_stopped_waiting") {
    add(at("opportunity_ended_at"), "client_stopped_waiting");
  }
  const choice = own(t, "recovery_choice");
  if (isOneOf(RECOVERY_CHOICES, choice)) {
    add(at("recovery_choice_at"), "recovery_choice", choice);
  }
  const observation = own(t, "attorney_observation");
  if (typeof observation === "string") {
    add(at("attorney_observed_at"), "observation", observation);
  }
  const rule = own(t, "review_rule");
  if (typeof rule === "string") {
    add(at("review_flagged_at"), "flagged", rule);
  }
  const record = own(timing, "end_record");
  let end: StaffTimeline["end"] = null;
  if (record !== null && record !== undefined) {
    const endedBy = own(record, "ended_by");
    const mode = own(record, "mode");
    const reason = own(record, "reason_code");
    const ended = instantOf(own(record, "ended_at"));
    const used = own(record, "used_seconds");
    if (
      typeof endedBy !== "string" ||
      typeof mode !== "string" ||
      ended === null ||
      !(reason === null || isOneOf(END_REASONS, reason))
    ) {
      return null;
    }
    const fixed = at("fixed_end_at");
    end = Object.freeze({
      endedBy,
      mode,
      reasonCode: reason as EndReason | null,
      notePresent: own(record, "reason_note_present") === true,
      beforeFirstJoin: own(record, "before_first_join") === true,
      usedSeconds: typeof used === "number" ? used : null,
      early: mode !== "fixed_end" && fixed !== null && ended < fixed,
    });
    add(
      ended,
      mode === "fixed_end"
        ? "fixed_end"
        : endedBy === "client"
          ? "client_ended"
          : endedBy === "both"
            ? "both_ended"
            : "attorney_ended",
    );
  }
  entries.sort((x, y) => x.at - y.at);
  return Object.freeze({
    consultationId: fields.get("consultation_id") as string,
    path,
    deadlines: Object.freeze(deadlines),
    entries: Object.freeze(entries),
    end,
  });
}

export type StaffTimingRead =
  | { readonly status: "reference"; readonly timeline: StaffTimeline }
  | { readonly status: "legacy" }
  | { readonly status: "unavailable" };

// The staff timeline of one Consultation. The database decides the staff
// capability (an unauthorized caller reads nothing: unavailable). It never
// throws.
export async function resolveStaffTiming(
  sources: Pick<TimingSources, "timing">,
  consultationId: unknown,
): Promise<StaffTimingRead> {
  try {
    if (!isUuid(consultationId)) {
      return UNAVAILABLE_READ;
    }
    const port = await portFrom(sources.timing);
    if (port === null) {
      return UNAVAILABLE_READ;
    }
    const rows = rowsOf(await attempt(() => port.staffTiming(consultationId)));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE_READ;
    }
    const timeline = readStaffTiming(rows[0]);
    if (timeline === "legacy") {
      return LEGACY_READ;
    }
    return timeline === null || timeline.consultationId !== consultationId
      ? UNAVAILABLE_READ
      : Object.freeze({ status: "reference", timeline });
  } catch {
    return UNAVAILABLE_READ;
  }
}

export type EndNoteState =
  | { readonly status: "idle" }
  | { readonly status: "note"; readonly note: string }
  | { readonly status: "none" }
  | { readonly status: "unavailable" }
  | StepUpRequired;

export const INITIAL_END_NOTE_STATE: EndNoteState = Object.freeze({
  status: "idle",
});

// The audited read of the attorney's "Other" description for staff: the
// database records the view and answers the note (or nothing).
export async function revealEndReasonNote(
  sources: Pick<TimingSources, "timing" | "bound">,
  formData: FormData,
): Promise<EndNoteState> {
  const unavailable = Object.freeze({ status: "unavailable" } as const);
  try {
    const consultationId = readFormFields(formData).get("consultation");
    if (
      !isUuid(consultationId) ||
      formData.getAll("consultation").length !== 1
    ) {
      return unavailable;
    }
    const port = await portFrom(sources.timing);
    if (port === null || !(await sources.bound())) {
      return unavailable;
    }
    const rows = rowsOf(await attempt(() => port.staffNote(consultationId)));
    if (rows === null || rows.length > 1) {
      return unavailable;
    }
    if (rows.length === 0) {
      return Object.freeze({ status: "none" });
    }
    const fields = readExact(rows[0], [
      "consultation_id",
      "reason_code",
      "reason_note",
    ]);
    const note = fields?.get("reason_note");
    if (fields === null || fields.get("consultation_id") !== consultationId) {
      return unavailable;
    }
    return typeof note === "string" && note !== ""
      ? Object.freeze({ status: "note", note })
      : Object.freeze({ status: "none" });
  } catch {
    return unavailable;
  }
}
