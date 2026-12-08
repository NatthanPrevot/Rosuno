// Consultation workspace labels (MVP-001 S9).
//
// Fixed, plain wording for the client's and the attorney's Consultation
// workspaces, the waiting room and the media room. Nothing here recommends,
// ranks or matches anyone (MBS section 10; Packet rule 11), claims a live or
// approved regulatory status (MBS section 17), writes legal text (MB section
// 47: counsel review) or describes either participant. The server decides
// every state, window and time; these labels only show what it reports
// (instants in UTC). Recording is not offered (MBS section 14). The provider
// is never named: the room is "the consultation room".

import type {
  CommandActionState,
  CommandOutcome,
  ConsultationPhase,
  DisplayState,
  JoinActionState,
  JoinOutcome,
} from "../application/consultations.ts";
import type { MediaRoomState } from "../application/media-provider.ts";
import type { Tone } from "./design-system.tsx";

import { durationText, modalityText } from "./request-labels.ts";

export { durationText, modalityText, utcText } from "./request-labels.ts";

type Message = {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
};

export const CLIENT_STATE_LABELS: Readonly<
  Record<DisplayState, { readonly label: string; readonly tone: Tone }>
> = Object.freeze({
  created: { label: "Being set up", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "information" },
  ready: { label: "Waiting for the attorney to start", tone: "information" },
  live: { label: "In progress", tone: "success" },
  completed: { label: "Ended", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  no_show: { label: "Did not take place", tone: "neutral" },
  technical_failure: { label: "Ended by a technical problem", tone: "warning" },
});

export const ATTORNEY_STATE_LABELS: Readonly<
  Record<DisplayState, { readonly label: string; readonly tone: Tone }>
> = Object.freeze({
  created: { label: "Being set up", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "information" },
  ready: { label: "Ready to start", tone: "information" },
  live: { label: "In progress", tone: "success" },
  completed: { label: "Ended", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  no_show: { label: "Did not take place", tone: "neutral" },
  technical_failure: { label: "Ended by a technical problem", tone: "warning" },
});

// DEV-001 release 5, pass 16c: a consultation's recorded state in words
// for staff (the attorney's own words), never the raw code.
export function consultationStateText(state: string): string {
  return Object.hasOwn(ATTORNEY_STATE_LABELS, state)
    ? ATTORNEY_STATE_LABELS[state as DisplayState].label
    : "State not recognised";
}

export const MEDIA_STATE_LABELS: Readonly<Record<MediaRoomState, string>> =
  Object.freeze({
    pending: "Being prepared",
    open: "Open",
    closing: "Closing",
    closed: "Closed",
  });

// DEV-001 release 6 staging fixes (F19): the room's state as the details
// show it. Once the window has closed or the consultation has ended, the room
// takes no one in, so a room still recorded as being prepared or open (its
// close is recorded after the provider confirms it) reads Closed, as the
// page's own note says; closing and closed read as recorded.
export function roomStateText(
  state: MediaRoomState,
  phase: ConsultationPhase,
): string {
  const over =
    phase === "closed_live" ||
    phase === "closed_unstarted" ||
    phase === "ended";
  return over && (state === "pending" || state === "open")
    ? MEDIA_STATE_LABELS.closed
    : MEDIA_STATE_LABELS[state];
}

export const PATH_LABELS: Readonly<Record<"instant" | "scheduled", string>> =
  Object.freeze({
    instant: "As soon as possible",
    scheduled: "At a scheduled time",
  });

export const COMPLETION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 17).
    normal: "Completed on time",
  });

// The completion screen's "Time remaining" of an early end (display only):
// whole minutes, or less than a minute.
export const TIME_REMAINING_TERM = "Time remaining";
export function remainingText(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  return minutes < 1 ? "Less than a minute" : durationText(minutes);
}

// DEV-001 release 6 pass 18e: the times on these pages are shown in the
// viewer's own time zone (LocalTime), so the note no longer says UTC.
export const WORKSPACE_NOTE =
  "Times are shown in your own time zone and come from the server. The consultation room opens at the time shown and is never recorded.";
// DEV-001: the page refreshes itself while the client waits (the design's
// "This page updates on its own").
export const CLIENT_WAITING_NOTE =
  "You are in the waiting room. The consultation room opens once the attorney starts the consultation. This page updates on its own; Join appears here then.";
export const ATTORNEY_READY_NOTE =
  "Start the consultation when you are ready; the consultation room then opens for you and the client.";
export const NOT_OPEN_NOTE = "The consultation room is not open yet.";
export const WINDOW_PASSED_NOTE =
  "The time for this consultation has passed. The room is no longer open.";
export const ENDED_NOTE = "This consultation has ended.";
export const NO_CONSULTATIONS = "You have no upcoming or current consultation.";
export const LIST_INTRO =
  "Your scheduled, ready and current consultations, as the server reports them.";
export const EVIDENCE_NOTE =
  "Attendance is recorded from the consultation room and does not change the consultation by itself.";

// DEV-001 pass 3 (N-C6, N-C8, N-A2; Room.dc.html): the design's waiting room,
// join window, late join, cutoff and closing states. Each only shows what
// the server's instants say; nothing here starts, ends or flags anything.
export const WAITING_SPIN = "You’re in the waiting room";
export const WAITING_UPDATES = "This page updates on its own.";
export const WAITING_SOON_TITLE = "Your consultation starts soon";
export function waitingForTitle(name: string | null): string {
  return `Waiting for ${name ?? "your attorney"} to join`;
}
export function talkNowWaitingSub(first: string | null): string {
  return `${first ?? "Your attorney"} accepted. You can join as soon as they start.`;
}
// The name to use in a sentence about the attorney ("… until Maya Chen
// accepts"), or null. DEV-001 release 4 (pass 15c): a display name has no
// reliable first name (it is one recorded field, sometimes a firm's or a
// synthetic label's), so the whole display name is used as recorded, never
// its first word.
export function firstNameOf(name: string | null): string | null {
  if (name === null) {
    return null;
  }
  const presentable = name.trim().replace(/\s+/g, " ");
  return presentable === "" ? null : presentable;
}
export function roomMetaText(
  path: "instant" | "scheduled",
  durationMinutes: number | null,
  modality: string,
): string {
  return [
    path === "scheduled" ? "Scheduled" : "Talk now",
    durationMinutes === null ? null : `${durationMinutes} min`,
    modalityText(modality),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}
export const JOIN_OPENS_LABEL = "Opens in";
export function joinOpensSub(minutes: number | null): string {
  return minutes === null
    ? "The room opens at the time shown."
    : `${minutes === 1 ? "1 minute" : `${minutes} minutes`} before the start.`;
}
export const LATE_JOIN_TITLE = "Your consultation has started";
export const CUTOFF_TITLE = "The time to join has passed.";
export const CUTOFF_SUB = "Had a technical problem? Tell us what happened.";
export const CUTOFF_ACTION = "Tell us what happened";
export const CLIENT_CLOSED_LIVE_NOTE =
  "The consultation room has closed. Your attorney completes the consultation.";
export const ATTORNEY_CLOSED_UNSTARTED_NOTE =
  "This consultation didn’t start in its window. Rosuno staff will review it.";
export const ATTORNEY_CLOSED_LIVE_NOTE =
  "The room has closed. End the consultation to complete it.";
export const ATTORNEY_SOON_NOTE = "Your consultation starts soon.";
export const ATTORNEY_LATE_NOTE = "You’re running late — start now.";
export const OVERRUN_TITLE = "Scheduled time is over";
export const OVERRUN_LABEL = "Room closes in";
export const END_TO_COMPLETE = "End the consultation to complete it.";
// The design's End confirmation (CD-I2); no reason is collected (A20).
export const END_CONFIRM_TITLE = "End the consultation?";
export const END_CONFIRM_BODY =
  "This ends it for both of you and can’t be undone.";
export const END_KEEP_LABEL = "Keep going";
export const END_CONFIRM_LABEL = "End consultation";
export const END_EARLY_CONFIRM_LABEL = "End early by agreement";
// The design's record action (CLI:812).
export const RESCHEDULE_OR_CANCEL = "Reschedule or cancel";
// DEV-001 release 6 staging fixes (P3, R10: supersedes CORRECTIONS-SPEC item
// 18's gate text and its placeholder): the fail-closed line while the
// rescheduling minimum is not configured; the rescheduling itself is built
// (time-change-labels.ts).
export const RESCHEDULE_GATE = "Rescheduling isn’t available yet.";

export const JOIN_LABEL = "Join the consultation room";
export const REJOIN_LABEL = "Rejoin the consultation room";
// DEV-001: Start opens the consultation room at once.
export const START_LABEL = "Start and join the consultation";
export const END_LABEL = "End the consultation";
export const FRAME_TITLE = "Consultation room";

// The camera, microphone, autoplay and screen sharing the room needs.
export const FRAME_ALLOW = "camera; microphone; autoplay; display-capture";

const SHARED_MESSAGES = Object.freeze({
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
    body: "This could not be completed right now. Please try again later.",
  },
  step_up: {
    tone: "warning",
    title: "Confirm your sign-in",
    body: "Nothing was sent. This needs a sign-in confirmed with a code from your authenticator app. Reload this page to confirm it, then try again.",
  },
} satisfies Record<string, Message>);

export const JOIN_OUTCOME_MESSAGES: Readonly<Record<JoinOutcome, Message>> =
  Object.freeze({
    waiting: {
      tone: "information",
      title: "Waiting for the start",
      body: "The consultation room opens once the attorney starts the consultation. Please try again then.",
    },
    preparing: {
      tone: "information",
      title: "The room is being prepared",
      body: "The consultation room is being prepared. Please try again in a moment.",
    },
    not_open_yet: {
      tone: "information",
      title: "Not open yet",
      body: "The consultation room is not open yet. Please come back at the time shown.",
    },
    ended: {
      tone: "neutral",
      title: "The room is closed",
      body: "The consultation room is closed for this consultation.",
    },
    configuration_unavailable: {
      tone: "error",
      title: "Not available right now",
      body: "The consultation room is not available right now. Nothing was changed.",
    },
    media_unavailable: {
      tone: "error",
      title: "The room service is unavailable",
      body: "The consultation room service is not available right now. Please try again later.",
    },
    not_found: {
      tone: "warning",
      title: "Consultation not found",
      body: "This consultation could not be found.",
    },
    // DEV-001 release 6 staging fixes (P2): the cutoff title (spec 4.3).
    join_closed: {
      tone: "warning",
      title: "The time to join has passed.",
      body: "Had a technical problem? Tell us what happened.",
    },
  });

// DEV-001 release 6 staging fixes (final retest): the attorney's own words
// while the room waits for the start (the waiting stage's "You're ready.
// Waiting for the client." and "Please stay on this page."); the client's
// "opens once the attorney starts" is never shown to the attorney.
export const ATTORNEY_JOIN_WAITING: Message = Object.freeze({
  tone: "information",
  title: "You’re ready. Waiting for the client.",
  body: "The consultation room opens as soon as your consultation starts. Please stay on this page.",
});

export function joinMessage(
  state: JoinActionState,
  role: "client" | "attorney" = "client",
): Message | null {
  switch (state.status) {
    case "idle":
    case "granted":
      return null;
    case "outcome":
      return role === "attorney" && state.outcome === "waiting"
        ? ATTORNEY_JOIN_WAITING
        : JOIN_OUTCOME_MESSAGES[state.outcome];
    case "unconfirmed":
      return {
        tone: "error",
        title: "Could not be confirmed",
        body: "The room could not be opened. Reload the page and try again.",
      };
    case "sign-in-required":
      return SHARED_MESSAGES.sign_in;
    case "denied":
      return SHARED_MESSAGES.denied;
    case "unavailable":
      return SHARED_MESSAGES.unavailable;
    case "step-up-required":
      return SHARED_MESSAGES.step_up;
    default:
      return null;
  }
}

export const COMMAND_OUTCOME_MESSAGES: Readonly<
  Record<CommandOutcome, Message>
> = Object.freeze({
  consultation_started: {
    tone: "success",
    title: "Consultation started",
    body: "The consultation is in progress.",
  },
  consultation_completed: {
    tone: "success",
    title: "Consultation ended",
    body: "The consultation has ended and the room is closing.",
  },
  not_found: {
    tone: "warning",
    title: "Consultation not found",
    body: "This consultation could not be found.",
  },
  ended: {
    tone: "neutral",
    title: "Already ended",
    body: "This consultation has already ended. Nothing was changed.",
  },
  already_started: {
    tone: "neutral",
    title: "Already started",
    body: "This consultation is already in progress. Nothing was changed.",
  },
  not_ready: {
    tone: "information",
    title: "Not ready yet",
    body: "This consultation cannot be started yet. Nothing was changed.",
  },
  not_started: {
    tone: "information",
    title: "Not started",
    body: "This consultation has not started, so it cannot be ended. Nothing was changed.",
  },
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 14): the server's
  // answer when End reaches it before the scheduled end.
  early: {
    tone: "information",
    title: "Before the scheduled end",
    body: "The scheduled time hasn’t ended yet, so ending now is an early end: use End early by agreement. Nothing was changed.",
  },
  configuration_unavailable: {
    tone: "error",
    title: "Not available right now",
    body: "This cannot be done right now. Nothing was changed.",
  },
  not_open_yet: {
    tone: "information",
    title: "Not open yet",
    body: "The consultation cannot be started before the time shown. Nothing was changed.",
  },
  window_passed: {
    tone: "warning",
    title: "The time has passed",
    body: "The time for this consultation has passed, or starting it now would run into your next booking, so it cannot be started. Nothing was changed.",
  },
  attorney_in_consultation: {
    tone: "warning",
    title: "Another consultation is in progress",
    body: "End your current consultation before starting this one. Nothing was changed.",
  },
  // DEV-001 pass 3 (N-A1): after a Talk Now acceptance the client's payment
  // is confirmed in the background (the design: "Accepted — confirming the
  // client's payment").
  payment_not_ready: {
    tone: "information",
    title: "Confirming the client’s payment",
    body: "Confirming the client’s payment — try again in a moment. Nothing was changed.",
  },
  not_eligible: {
    tone: "warning",
    title: "Cannot be started",
    body: "This consultation cannot be started at this time. Nothing was changed. Your professional records are shown in professional setup.",
  },
  eligibility_unavailable: {
    tone: "error",
    title: "Could not be checked",
    body: "The consultation could not be checked right now. Nothing was changed. Please try again later.",
  },
  conflict: {
    tone: "error",
    title: "Could not be completed",
    body: "This could not be completed. Nothing was changed. Reload the page and try again.",
  },
});

export function commandMessage(state: CommandActionState): Message | null {
  switch (state.status) {
    case "idle":
      return null;
    case "outcome":
      return COMMAND_OUTCOME_MESSAGES[state.outcome];
    case "invalid":
      return {
        tone: "error",
        title: "Something was wrong with the form",
        body: "Reload the page and try again.",
      };
    case "unconfirmed":
      return {
        tone: "error",
        title: "Could not be confirmed",
        body: "This may or may not have been recorded. Reload the page to see the consultation before trying again.",
      };
    case "sign-in-required":
      return SHARED_MESSAGES.sign_in;
    case "denied":
      return SHARED_MESSAGES.denied;
    case "unavailable":
      return SHARED_MESSAGES.unavailable;
    case "step-up-required":
      return SHARED_MESSAGES.step_up;
    default:
      return null;
  }
}
