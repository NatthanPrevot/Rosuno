// DEV-001 release 6 staging fixes, phase P3: every fixed string of
// rescheduling as a time change and of the cancellation experience (P3 spec
// section 4; the owner's reference prototype P8 Main, Client, Request,
// Attorney and Staff). "{first}" is the other party's first name; when it is
// not known the sentence names "your attorney" or "the client". Times are
// never part of these strings: each page draws them in the viewer's zone
// (LocalTime, DualZoneTime) beside them. Display only: the database decides
// every deadline, refusal and transition.

import type { Tone } from "./design-system.tsx";
import type {
  ClosedReason,
  TimeChangeActionState,
  TimeChangeState,
} from "../application/time-changes.ts";

export type Message = {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
};

// The other party's first name at the start of a sentence, or a neutral one.
export const attorneyLead = (first: string | null): string =>
  first ?? "Your attorney";
// ... and inside a sentence.
export const attorneyInner = (first: string | null): string =>
  first ?? "your attorney";

// ---------------------------------------------------------------------------
// Client: "Reschedule or cancel" (replaces the CS 18 gate; CLI:796, 810-812)
// ---------------------------------------------------------------------------

export const RESCHEDULE_HEADING = "Reschedule";
export const CANCEL_HEADING = "Cancel";
export const rescheduleBody = (first: string | null): string =>
  `Rescheduling keeps the same consultation with a new time. Your current time stays booked until ${attorneyInner(first)} accepts. The fee doesn’t change.`;
export const PICK_NEW_TIME = "Pick a new time";
export const pendingOneAtATime = (first: string | null): string =>
  `One time change at a time. ${attorneyLead(first)} is reviewing your request.`;
// The fail-closed interim while the rescheduling minimum is not configured.
// The same line as consultation-labels.ts RESCHEDULE_GATE.
export const RESCHEDULE_UNAVAILABLE = "Rescheduling isn’t available yet.";
export const WITHDRAW_TIME_CHANGE = "Withdraw time change";

// ---------------------------------------------------------------------------
// Client: the status block (MAIN:4266-4269; REQ:106, 308; CLI:783, 820)
// ---------------------------------------------------------------------------

export const PILL_CONFIRMED = "Confirmed";
export const TAG_TIME_CHANGE_REQUESTED = "Time change requested";
export const PENDING_TITLE = "Time change requested";
export const ROW_CURRENT = "Current time · confirmed";
export const rowRequested = (first: string | null): string =>
  `Requested time · waiting for ${attorneyInner(first)}`;
export const respondsBy = (first: string | null): string =>
  `${attorneyLead(first)} responds by`;
export const pendingSub = (first: string | null): string =>
  `If ${attorneyInner(first)} doesn’t accept by then, your current time stays booked.`;
export const TIMELINE_CONFIRMED = "Consultation confirmed";
export const timelineReviews = (first: string | null): string =>
  `${attorneyLead(first)} reviews the change`;
export const TIMELINE_NEW_TIME = "New time confirmed";
export const timelineIfAccepts = (first: string | null): string =>
  `If ${attorneyInner(first)} accepts`;
export const TIMELINE_BY = "By";
// Accepted: "Moved — your consultation is now {new}."
export const MOVED_LEAD = "Moved — your consultation is now";
export const RESCHEDULED_FROM = "Rescheduled from";
// Declined or lapsed: "{first} couldn't move your consultation. Your
// original time, {orig}, is unchanged."
export const notMovedLead = (first: string | null): string =>
  `${attorneyLead(first)} couldn’t move your consultation. Your original time,`;
export const NOT_MOVED_TAIL = "is unchanged.";
// Withdrawn by the client (AMB-R7).
export const WITHDRAWN_NOTE =
  "You withdrew your time change request. Your current time stays booked.";
// Confirmed, moved earlier: "Confirmed by {first}. Rescheduled from {was}."
export const confirmedMovedLead = (first: string | null): string =>
  `Confirmed by ${attorneyInner(first)}. Rescheduled from`;

// The reference's time-left format (MAIN:4250): "52 min left",
// "1 h 5 min left", "1 h left"; nothing at or after the deadline.
export function timeLeftText(deadline: number, now: number): string {
  const ms = deadline - now;
  if (!Number.isFinite(ms) || ms <= 0) {
    return "";
  }
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return `${rest} min left`;
  }
  return rest === 0 ? `${hours} h left` : `${hours} h ${rest} min left`;
}

// ---------------------------------------------------------------------------
// Client: pick and review (MAIN:4458, 4476; REQ:281; MAIN:4296)
// ---------------------------------------------------------------------------

export const RESCHEDULE_PAGE_TITLE = "Pick a new time";
export const pickerIntro = (first: string | null): string =>
  `Your current time stays booked until ${attorneyInner(first)} accepts. The fee doesn’t change.`;
export const KEPT_NOTE =
  "The booking’s length and format are kept (fee unchanged).";
export const pickerHoldNote = (first: string | null): string =>
  `The new time is held while ${attorneyInner(first)} reviews your request. Your current time stays booked until they accept.`;
export const REVIEW_LEAD = "Request to move your consultation to";
export const reviewNote = (first: string | null): string =>
  `Your current time stays booked until ${attorneyInner(first)} accepts. The fee doesn’t change.`;
export const SEND_REQUEST = "Send request";
export const VIEW_CONSULTATION = "View consultation";
export const CURRENT_TIME_TERM = "Current time";
export const NEW_TIME_TERM = "New time";
export const TIME_GONE =
  "This time is no longer available. Nothing has been sent. Choose another time.";
export const CANNOT_BE_MOVED =
  "This consultation can no longer be moved. Nothing was changed.";
export const CANT_MOVE_NOW =
  "This consultation can’t be moved right now. Nothing was changed.";

const SHARED: Readonly<Record<string, Message>> = Object.freeze({
  invalid: {
    tone: "warning",
    title: "Check the form",
    body: "Something in the form is missing or not valid. Nothing was sent.",
  },
  unknown: {
    tone: "error",
    title: "Could not be confirmed",
    body: "The answer could not be confirmed. Reload the page to see the current state before trying again.",
  },
  sign_in: {
    tone: "warning",
    title: "Sign in again",
    body: "Your session has ended. Sign in again to continue.",
  },
  denied: {
    tone: "warning",
    title: "Not available",
    body: "This is not available for this account.",
  },
  unavailable: {
    tone: "error",
    title: "Unavailable",
    body: "This could not be completed right now. Nothing was changed. Please try again later.",
  },
  step_up: {
    tone: "warning",
    title: "Confirm your sign-in",
    body: "Nothing was sent. This needs a sign-in confirmed with a code from your authenticator app. Reload this page to confirm it, then try again.",
  },
  not_found: {
    tone: "warning",
    title: "Not found",
    body: "This could not be found. Nothing was changed.",
  },
  configuration: {
    tone: "error",
    title: "Not available right now",
    body: "This cannot be done right now. Nothing was changed.",
  },
});

function sharedOf(state: TimeChangeActionState): Message | null {
  switch (state.status) {
    case "idle":
      return null;
    case "invalid":
      return SHARED.invalid;
    case "outcome-unknown":
      return SHARED.unknown;
    case "sign-in-required":
      return SHARED.sign_in;
    case "denied":
      return SHARED.denied;
    case "unavailable":
      return SHARED.unavailable;
    case "step-up-required":
      return SHARED.step_up;
    default:
      return null;
  }
}

// The client's request answer (the picker and review).
export function requestMessage(state: TimeChangeActionState): Message | null {
  if (state.status !== "outcome") {
    return sharedOf(state);
  }
  switch (state.outcome) {
    case "requested":
      return {
        tone: "success",
        title: "Request sent",
        body: "Your time change request was sent. Your current time stays booked until it’s accepted.",
      };
    case "change_pending":
      return {
        tone: "neutral",
        title: "A request is already waiting",
        body: "One time change at a time. Nothing new was sent.",
      };
    case "not_available":
      return {
        tone: "warning",
        title: "Time no longer available",
        body: TIME_GONE,
      };
    case "too_late":
    case "ended":
    case "not_reschedulable":
      return {
        tone: "warning",
        title: "Can’t be moved",
        body: CANNOT_BE_MOVED,
      };
    case "payment_unsettled":
      return {
        tone: "warning",
        title: "Can’t be moved right now",
        body: CANT_MOVE_NOW,
      };
    case "policy_unavailable":
      return {
        tone: "neutral",
        title: "Not available yet",
        body: RESCHEDULE_UNAVAILABLE,
      };
    case "not_found":
      return SHARED.not_found;
    case "configuration_unavailable":
      return SHARED.configuration;
    default:
      return SHARED.unknown;
  }
}

// The client's withdrawal answer (AMB-R7).
export function withdrawMessage(state: TimeChangeActionState): Message | null {
  if (state.status !== "outcome") {
    return sharedOf(state);
  }
  switch (state.outcome) {
    case "withdrawn":
      return {
        tone: "success",
        title: "Time change withdrawn",
        body: "Your request was withdrawn. Your current time stays booked.",
      };
    case "expired":
      return {
        tone: "neutral",
        title: "Already expired",
        body: "This request had already expired. Your current time stays booked.",
      };
    case "already_decided":
      return {
        tone: "neutral",
        title: "Already answered",
        body:
          state.problem === "accepted"
            ? "This request was already accepted, so it can’t be withdrawn. Your consultation shows its new time."
            : "This request has already ended. Nothing was changed.",
      };
    case "not_found":
      return SHARED.not_found;
    case "configuration_unavailable":
      return SHARED.configuration;
    default:
      return SHARED.unknown;
  }
}

// ---------------------------------------------------------------------------
// Client: lists and request page (CLI:783; REQ:282, 299, 364; MAIN:2990, 4309)
// ---------------------------------------------------------------------------

export const LIST_RESCHEDULED_FROM = "Rescheduled from";
export const REQUESTED_CHANGE_TERM = "Requested change";
export const waitingFor = (first: string | null): string =>
  `waiting for ${attorneyInner(first)}`;
export const notWithdrawable = (first: string | null): string =>
  `${attorneyLead(first)} has already accepted, so this request can’t be withdrawn. You can reschedule or cancel it from the consultation.`;
export const RESCHEDULE_OR_CANCEL_LINK = "Reschedule or cancel";
export const TIMELINE_MOVED = "Moved to a new time";
export const TIMELINE_WAS = "was";

// ---------------------------------------------------------------------------
// Attorney (ATT:281, 896, 1345, 1351, 1388, 1503, 1857, 2187; MAIN:4301-4303,
// 4343; CON section 14)
// ---------------------------------------------------------------------------

export const TIME_CHANGE_ITEM_LEAD = "Time change ·";
export const RESPOND_BY = "Respond by";
export const ACCEPT_LABEL = "Accept";
export const DECLINE_LABEL = "Decline";
export const DECLINE_CONFIRM =
  "Decline this request? They’re told, and the held time is released.";
export const KEEP_LABEL = "Keep";
export const DECLINE_REQUEST_LABEL = "Decline request";
export const CALENDAR_DECLINE_CONFIRM =
  "Decline? The held time is released and the client is told.";
// The calendar's cancelled and moved times (ATT:350, 1930): drawn, never
// counted as booked.
export const CALENDAR_CANCELLED = "Cancelled";
export const CALENDAR_MOVED = "Moved";
export const LEGEND_CANCELLED_MOVED = "Cancelled / moved";
export const FILTER_CANCELLED_MOVED = "Cancelled & moved";
// DEV-001 release 6 staging fixes (P3 limitations; ATT:305, 350, 1930): the
// completed Bookings' times and the calendar's "Show on calendar" filter,
// one toggle per kind of time (the reference's own labels).
export const CALENDAR_COMPLETED = "Completed";
export const LEGEND_COMPLETED = "Completed";
export const SHOW_ON_CALENDAR = "Show on calendar";
export const FILTER_CONFIRMED = "Confirmed";
export const FILTER_HELD = "Held requests";
export const FILTER_COMPLETED = "Completed";
export const FILTER_TIME_OFF = "Time off";
export const TAG_MOVED = "Moved";
export const TAG_RESCHEDULED = "Rescheduled";
export const FILTER_RESCHEDULED = "Rescheduled";
export const TIME_CHANGES_HEADING = "Time changes";
export const TIME_CHANGES_NOTE =
  "A client asked to move a confirmed consultation. The current time stays booked until you accept; the fee doesn’t change.";
export const NO_TIME_CHANGES = "No time change is waiting for you.";
export const RECENT_TIME_CHANGES = "Recently answered";
// "The request stays open until {Dr} (your time)."
export const NOT_AVAILABLE_LEAD =
  "This time no longer fits your schedule, so it can’t be accepted. The request stays open until";
export const NOT_AVAILABLE_TAIL =
  "(your time). You can decline it, or free up the time and try again.";
// "This request expired at {Dr} and can no longer be accepted."
export const EXPIRED_LEAD = "This request expired at";
export const EXPIRED_TAIL = "and can no longer be accepted.";
// Closed lines.
export const MOVED_TO_LEAD = "Moved to";
export const DECLINED_LINE = "Declined — the original time stays booked.";
export const EXPIRED_LINE = "Expired";
export const WITHDRAWN_LINE =
  "Withdrawn by the client — the original time stays booked.";
export const CLOSED_LINE = "Closed with the consultation.";
// The consultation page's history after a move.
export const RESCHEDULED_ON = "Rescheduled on";
export const WAS_LEAD = "Was";
export const WAS_TAIL = "— same consultation, one current time";

// The attorney's decision answer (the time-dependent refusals are drawn by
// the form with the deadline beside their lead and tail).
export function decideMessage(state: TimeChangeActionState): Message | null {
  if (state.status !== "outcome") {
    return sharedOf(state);
  }
  switch (state.outcome) {
    case "accepted":
      return {
        tone: "success",
        title: "Time change accepted",
        body: "The consultation moved to the new time. The client is told.",
      };
    case "declined":
      return {
        tone: "success",
        title: "Time change declined",
        body: "The original time stays booked and the held time is released. The client is told.",
      };
    case "not_available":
      return {
        tone: "warning",
        title: "Can’t be accepted",
        body: NOT_AVAILABLE_LEAD,
      };
    case "expired":
      return { tone: "warning", title: "Request expired", body: EXPIRED_LEAD };
    case "already_decided":
      return {
        tone: "neutral",
        title: "Already answered",
        body:
          state.problem === "closed"
            ? "This request is no longer open (the client withdrew it, or the consultation changed). Nothing was changed."
            : "This request has already been answered. Nothing was changed.",
      };
    case "eligibility_unavailable":
      return {
        tone: "error",
        title: "Can’t be checked right now",
        body: "Your eligibility could not be checked right now. The request stays open; please try again.",
      };
    case "not_eligible":
      return {
        tone: "warning",
        title: "Can’t be accepted",
        body: "You’re not eligible to take this consultation at the new time. You can decline the request.",
      };
    case "payment_unsettled":
      return {
        tone: "warning",
        title: "Can’t be accepted right now",
        body: "The payment for this consultation isn’t settled, so the time can’t move now. You can decline the request.",
      };
    case "not_found":
      return SHARED.not_found;
    case "configuration_unavailable":
      return SHARED.configuration;
    default:
      return SHARED.unknown;
  }
}

// The line of an ended change in the attorney's lists (the time drawn beside
// "Moved to").
export function attorneyEndedLine(
  state: TimeChangeState,
  reason: ClosedReason | null,
): string {
  switch (state) {
    case "accepted":
      return MOVED_TO_LEAD;
    case "declined":
      return DECLINED_LINE;
    case "lapsed":
      return EXPIRED_LINE;
    case "closed":
      return reason === "client_withdrawal" ? WITHDRAWN_LINE : CLOSED_LINE;
    default:
      return TAG_TIME_CHANGE_REQUESTED;
  }
}

// ---------------------------------------------------------------------------
// Staff (MAIN:3004; STF:620, 1366)
// ---------------------------------------------------------------------------

export const STAFF_TIME_CHANGE_TERM = "Time change";
export const STAFF_MOVED_FROM = "Moved from";

// The tail after "Time change · {from} → {to}" (the deadline drawn beside
// "respond by" while waiting).
export function staffStateTail(
  state: TimeChangeState,
  reason: ClosedReason | null,
): string {
  switch (state) {
    case "awaiting_attorney":
      return "· waiting for the attorney (respond by";
    case "accepted":
      return "· accepted";
    case "declined":
      return "· declined — current time kept";
    case "lapsed":
      return "· not answered in time — current time kept";
    case "closed":
      return reason === "client_withdrawal"
        ? "· withdrawn by the client — current time kept"
        : "· closed with the consultation";
  }
}

// ---------------------------------------------------------------------------
// The cancellation experience (P3 spec section 4.6; CLI:697, 824, 853-856;
// ATT:1184, 1388, 1511, 1827)
// ---------------------------------------------------------------------------

export const CLIENT_CANCELLED_RECORD = "This consultation was cancelled.";
export const CANCELLED_PAYMENT_FACT = "Per cancellation policy";
export const CANCELLED_PAYMENT_NOTE =
  "We’ll review your payment and let you know.";
// The interim placeholder while cancellation outcomes stay with counsel
// (AC-3; SPEC:378).
export const CANCELLED_OUTCOME_PLACEHOLDER =
  "[cancellation outcome — per policy]";
export const TIMELINE_CANCELLED = "Consultation cancelled";
export const CANCELLED_BY_CLIENT_ON = "Cancelled by the client on";
export const CANCELLED_BY_YOU_ON = "Cancelled by you on";
export const CANCELLED_DETAIL =
  "This time is open again · outcome per cancellation policy";
export const EARNINGS_CANCELLED = "Per cancellation policy";
export const LEDGER_CANCELLED =
  "Cancelled — any fee outcome follows cancellation policy.";
// Final retest L9 (owner direction): user-facing wording in place of the
// internal open-item placeholder. The fee outcome of a cancellation stays
// with Rosuno staff's payment review (AC-3; counsel-dependent): nothing here
// states an amount, a refund or a fee.
export const CANCELLED_PAYMENT_REVIEW_NOTE =
  "Rosuno staff review the payment before any outcome is confirmed.";
// The cancellation modal's extra line while a change is pending (C3).
export const CLIENT_CANCEL_CLOSES_CHANGE =
  "Your time change request will be closed too.";
export const ATTORNEY_CANCEL_CLOSES_CHANGE =
  "The client’s time change request will be closed too.";
