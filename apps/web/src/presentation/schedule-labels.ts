// Attorney schedule labels (MVP-001 S4).
//
// Fixed, plain wording for the attorney's schedule page and its forms, and
// the display of server instants in a chosen IANA time zone. Every instant
// shown comes from the database; the browser only formats it.
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A1, UX plan 3.5): the words a
// person reads ("Time off", "Talk Now"), never the platform's own terms
// ("Blackout", "Instant mode", "server deadline"); the composed changes'
// messages; and the time choices of the availability tool (15-minute steps
// since DEV-001 release 6 staging fixes P4).

import type {
  EntryKind,
  ScheduleOutcome,
  TalkNowState,
} from "../application/attorney-schedule.ts";
import type { Tone } from "./design-system.tsx";

export const WEEKDAY_LABELS: Readonly<Record<number, string>> = Object.freeze({
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
  7: "Sunday",
});

export const ENTRY_LABELS: Readonly<Record<EntryKind, string>> = Object.freeze({
  window: "Open hours",
  blackout: "Time off",
  hold: "Held request · not booked",
  booking: "Booked",
  // DEV-001 release 6 staging fixes (P4): a Talk Now Consultation and the
  // protected time before and after a commitment.
  consultation: "Talk Now consultation",
  preparation: "Preparation before each consultation",
  recovery: "Recovery after each consultation",
  // DEV-001 release 6 staging fixes (P3, ATT:350): a time change's held new
  // time (tagged "Time change requested" where it is drawn).
  time_change: "Held request · not booked",
});

export const OUTCOME_MESSAGES: Readonly<
  Record<
    ScheduleOutcome,
    { readonly tone: Tone; readonly title: string; readonly body: string }
  >
> = Object.freeze({
  rule_created: {
    tone: "success",
    title: "Availability added",
    body: "Your new availability is saved and shown in your calendar.",
  },
  rule_deactivated: {
    tone: "success",
    title: "Availability removed",
    body: "This availability no longer applies. Existing bookings are not changed.",
  },
  rule_already_inactive: {
    tone: "information",
    title: "Already removed",
    body: "This availability had already been removed.",
  },
  blackout_created: {
    tone: "success",
    title: "Time off added",
    body: "Clients can’t request times inside your time off.",
  },
  blackout_removed: {
    tone: "success",
    title: "Time off removed",
    body: "Clients can request these hours again.",
  },
  blackout_not_removable: {
    tone: "warning",
    title: "This time off has started",
    body: "Time off can be removed only before it starts.",
  },
  not_found: {
    tone: "warning",
    title: "Not found",
    body: "This item was not found in your schedule. Refresh the page and try again.",
  },
  rate_limited: {
    tone: "warning",
    title: "Limit reached",
    body: "Your schedule already holds the maximum number of entries of this kind. Remove some before adding more.",
  },
  instant_enabled: {
    tone: "success",
    title: "Talk Now is on",
    body: "It stays on while a Rosuno workspace tab is open and connected, until you turn it off or sign out.",
  },
  instant_disabled: {
    tone: "success",
    title: "Talk Now is off",
    body: "Talk Now is off on every device where you had turned it on.",
  },
  instant_unchanged: {
    tone: "information",
    title: "No change",
    body: "Talk Now was already in that state.",
  },
  no_session: {
    tone: "warning",
    title: "Session not recognised",
    body: "This signed-in session could not be confirmed. Reload the page, or sign in again, then try again.",
  },
  not_configured: {
    tone: "warning",
    title: "Talk Now is not available yet",
    body: "Rosuno hasn’t set up Talk Now yet, so it can’t be turned on.",
  },
  hours_saved: {
    tone: "success",
    title: "Hours saved",
    body: "Clients see your new weekly hours from now on. Existing bookings are not changed.",
  },
  hours_copied: {
    tone: "success",
    title: "Copied to Monday–Friday",
    body: "Every weekday from Monday to Friday now has these hours.",
  },
  day_closed: {
    tone: "success",
    title: "Day turned off",
    body: "Clients can no longer request this day of the week. Existing bookings are not changed.",
  },
  date_hours_set: {
    tone: "success",
    title: "Hours set for this date",
    body: "Clients can request only these hours on this date. Other weeks keep your weekly hours.",
  },
  time_off_added: {
    tone: "success",
    title: "Time off added",
    body: "Clients can’t request times inside your time off.",
  },
  zone_changed: {
    tone: "success",
    title: "Time zone changed",
    body: "Your hours keep their times in your new time zone.",
  },
  partly_saved: {
    tone: "warning",
    title: "Only part of this change was saved",
    body: "Check your hours on this page, then try the rest again.",
  },
  // DEV-001 release 6 staging fixes (F6).
  zone_preference_saved: {
    tone: "success",
    title: "Recorded",
    body: "Your time zone is saved. Rosuno shows your times in it. Your hours keep their own time zone until you move them.",
  },
  zone_preference_unchanged: {
    tone: "information",
    title: "Already your time zone",
    body: "Nothing changed.",
  },
  // DEV-001 release 6 staging fixes (P4).
  settings_saved: {
    tone: "success",
    title: "Booking settings saved",
    body: "New requests follow them. Existing consultations and held requests keep their times.",
  },
  settings_unchanged: {
    tone: "information",
    title: "Already your settings",
    body: "Nothing changed.",
  },
  settings_not_offered: {
    tone: "warning",
    title: "That choice isn't offered",
    body: "One of these times isn't offered in every place you're licensed. Choose another, or keep Rosuno's setting.",
  },
  response_hours_confirmed: {
    tone: "success",
    title: "Response hours confirmed",
    body: "Clients can request only times you can answer in time.",
  },
  // DEV-001 release 6 staging fixes (P4, F12).
  changes_published: {
    tone: "success",
    title: "Changes published",
    body: "They apply to new requests. Existing consultations and held requests are never cancelled or moved by these changes.",
  },
});

// DEV-001 release 6 staging fixes (P4, F12; ATT publish dialog): the draft's
// change list, one line per composed change kept as a draft.
export const DRAFT_CHANGE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    hours_saved: "Change weekly hours",
    hours_copied: "Copy hours to Monday–Friday",
    day_closed: "Turn off a day of the week",
    date_hours_set: "Set hours on a date",
    time_off_added: "Add time off",
    zone_changed: "Move your hours to your time zone",
    // DEV-001 release 6 staging fixes (P4, F12): the single changes.
    rule_created: "Add hours",
    rule_deactivated: "Remove hours",
    blackout_removed: "Remove time off",
  });

export function unpublishedBadgeText(count: number): string {
  return `${count} unpublished change${count === 1 ? "" : "s"}`;
}

export const PUBLISH_DIALOG_TITLE =
  "Publish availability changes? They apply to new requests.";
export const PUBLISH_NEVER_MOVED =
  "Existing consultations and held requests are never cancelled or moved by these changes.";

// One overlap line of the publish dialog ("{client}" is "A client": no
// attorney read shows a client's name).
export function impactLineText(
  kind: "booking" | "held_request",
  when: string,
): string {
  return kind === "booking"
    ? `A client · ${when} falls outside the new hours — it stays booked.`
    : `A client · ${when} is a request waiting for your answer — you won’t be able to accept it.`;
}

// DEV-001 release 6 staging fixes (P4; the design's Talk Now switch, ATT
// CD-C1…C3): why Talk Now is paused while it is on, from the derived state,
// with times shown in the given zone; null when it is not paused.
export function talkNowPausedText(
  state: TalkNowState | null,
  stateUntil: string | null,
  nextProtectedStart: string | null,
  clock: (instant: string) => string,
): string | null {
  switch (state) {
    case "no_fit":
      return nextProtectedStart === null
        ? "Paused · no time for a full consultation before your next appointment"
        : `Paused · no time for a full consultation before your ${clock(nextProtectedStart)} appointment`;
    case "recovery":
      return stateUntil === null
        ? "Paused · recovery time"
        : `Paused · recovery time until ${clock(stateUntil)}`;
    case "busy":
      // Final retest L11: the database's busy is a started Consultation or a
      // Talk Now request still open (even unpaid) and does not say which, so
      // the line is true of both.
      return "Paused · busy with a consultation or a Talk Now request";
    case "away":
      return "Paused · connection lost — clients can’t see you as available";
    default:
      return null;
  }
}

// The status labels of the derived Talk Now state (ATT TNL).
export const TALK_NOW_STATE_LABELS: Readonly<Record<TalkNowState, string>> =
  Object.freeze({
    offline: "Offline",
    away: "Away (connection lost)",
    busy: "Busy — consultation or Talk Now request",
    recovery: "Recovery time",
    schedule_only: "Scheduled only — not ready for Talk Now",
    not_configured:
      "Not offered yet — consultation timing is not configured for this jurisdiction",
    instant_off: "Talk Now off",
    no_fit: "On — no full consultation fits before the next booking",
    available_now: "Available now",
  });

// The 15-minute steps of the availability tool's time choices (DEV-001
// release 6 staging fixes, P4: every start grid is reachable; until then 30
// minutes), as "HH:MM" (24-hour, the forms' own value) from 00:00; an end may
// also be "24:00".
export const TIME_STEPS: readonly string[] = Object.freeze(
  Array.from({ length: 97 }, (_, index) => {
    const minutes = index * 15;
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }),
);

// "HH:MM" (24-hour, "24:00" allowed) as minutes from midnight, or null.
export function minutesOf(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (match === null) {
    return null;
  }
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 1440 ? minutes : null;
}

// Minutes from midnight as "HH:MM" (24-hour; 1440 is "24:00").
export function timeValueOf(minutes: number): string {
  const bounded = Math.min(Math.max(Math.round(minutes), 0), 1440);
  return `${String(Math.floor(bounded / 60)).padStart(2, "0")}:${String(bounded % 60).padStart(2, "0")}`;
}

// Minutes from midnight in the design's words: "9:00 AM", "12:30 PM";
// midnight at the end of a day is "12:00 AM".
export function clockLabelOf(minutes: number): string {
  const bounded = Math.min(Math.max(Math.round(minutes), 0), 1440);
  const hour = Math.floor(bounded / 60) % 24;
  const minute = bounded % 60;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function shortClock(minutes: number): {
  readonly text: string;
  readonly meridiem: "AM" | "PM";
} {
  const bounded = Math.min(Math.max(Math.round(minutes), 0), 1440);
  const hour = Math.floor(bounded / 60) % 24;
  const minute = bounded % 60;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return {
    text:
      minute === 0
        ? String(twelve)
        : `${twelve}:${String(minute).padStart(2, "0")}`,
    meridiem: hour < 12 || bounded === 1440 ? "AM" : "PM",
  };
}

// A range of minutes in the design's words: "9 AM–12 PM", "1–5 PM",
// "10:30–11 AM"; compact (the month cells) drops the AM and PM: "9–12".
export function rangeLabelOf(
  from: number,
  until: number,
  compact = false,
): string {
  const a = shortClock(from);
  const b = shortClock(until);
  if (compact) {
    return `${a.text}–${b.text}`;
  }
  return a.meridiem === b.meridiem
    ? `${a.text}–${b.text} ${b.meridiem}`
    : `${a.text} ${a.meridiem}–${b.text} ${b.meridiem}`;
}

// A server instant as the local date and time in a time zone, with the zone
// named, for example "Mon, 23 Nov 2026, 09:00 (America/New_York)".
export function formatInZone(instant: string, zone: string): string {
  try {
    const text = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(instant));
    return `${text} (${zone})`;
  } catch {
    return formatUtc(instant);
  }
}

// A server instant in UTC, for example "2026-11-23 14:00:05 UTC".
export function formatUtc(instant: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime())
    ? ""
    : `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

// A start in the design's short words: "10 AM", "1:30 PM".
export function startLabelOf(minutes: number): string {
  const clock = shortClock(minutes);
  return `${clock.text} ${clock.meridiem}`;
}
