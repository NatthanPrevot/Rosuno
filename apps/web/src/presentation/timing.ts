// The display thresholds of the design's timers (DEV-001 pass 3, T0-6;
// Main.dc.html E-D4 warning(), C-4a/C-4b and respondWarning).
//
// UI constants, never policy: they only say when a countdown announces the
// time left to an assistive technology and when its tone changes. Every
// deadline, window and expiry is the server's own and comes from its reads;
// nothing here decides or shortens one.

// The event a countdown sends at zero; the page's LiveRefresh answers it with
// one fresh server render.
export const REFRESH_EVENT = "rosuno:refresh";

// DEV-001 release 6 (pass 18b): how often the public directory and profile
// draw "Available now" afresh while open. A UI cadence, never policy: the
// database decides presence (its window is configuration) on every render.
// Kept here, in a plain module, because the directory and profile are server
// components: a value imported from the "use client" live-refresh module
// would reach them only as a client reference (release 6 staging fixes).
export const PRESENCE_REFRESH_SECONDS = 30;

// The in-call warnings: at exactly 5:00 and 1:00 before the scheduled end.
export const IN_CALL_WARNINGS: readonly number[] = Object.freeze([300, 60]);

// The joining warnings: at 1:00 and 0:30, only when the window began above
// the threshold.
export const JOIN_WARNINGS: readonly number[] = Object.freeze([60, 30]);

// The response alert: at 1:00 before the attorney's response deadline.
export const RESPOND_WARNINGS: readonly number[] = Object.freeze([60]);

// Below this many seconds a countdown reads urgent, and below the larger of
// its thresholds it reads late.
export const URGENT_SECONDS = 60;

// "5 minutes left", "1 minute left", "30 seconds left".
export function thresholdText(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    const minutes = seconds / 60;
    return minutes === 1 ? "1 minute left" : `${minutes} minutes left`;
  }
  return seconds === 1 ? "1 second left" : `${seconds} seconds left`;
}

// The design's minutesLeft: whole minutes rounded up ("N minutes left").
export function minutesLeftText(milliseconds: number): string {
  const minutes = Math.max(Math.ceil(milliseconds / 60000), 0);
  if (minutes === 0) {
    return "Less than a minute left";
  }
  return minutes === 1 ? "1 minute left" : `${minutes} minutes left`;
}

// The tone of a countdown from the seconds left: info until the largest
// threshold, late below it, urgent in the last minute.
export function toneOf(
  secondsLeft: number,
  thresholds: readonly number[],
): "info" | "late" | "urgent" {
  if (secondsLeft <= URGENT_SECONDS) {
    return "urgent";
  }
  const largest = thresholds.length === 0 ? 0 : Math.max(...thresholds);
  return secondsLeft <= largest ? "late" : "info";
}

// The thresholds a countdown announces: those strictly below the seconds
// the window had when it was first shown (a window that began below a
// threshold never announces it).
export function announcedThresholds(
  thresholds: readonly number[],
  initialSeconds: number,
): readonly number[] {
  return thresholds.filter((threshold) => threshold < initialSeconds);
}

// Whole minutes between two instants (the join window's "10 minutes before
// the start", derived from the server's own instants and never fixed here);
// null when either is missing or the difference is not positive.
export function minutesBetween(
  earlier: string | null,
  later: string | null,
): number | null {
  if (earlier === null || later === null) {
    return null;
  }
  const difference = Date.parse(later) - Date.parse(earlier);
  return Number.isFinite(difference) && difference > 0
    ? Math.round(difference / 60000)
    : null;
}
