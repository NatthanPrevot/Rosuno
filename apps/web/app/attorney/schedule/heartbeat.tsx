"use client";

// The attorney workspace heartbeat (MVP-001 S4; DEV-001: every attorney
// page).
//
// While a page of the attorney workspace is open it asks the server, about
// every 30 seconds, to observe this signed-in session. The server alone
// decides whether Instant mode stays on: it renews its own lease only when it
// observes the session, and the deadline shown is the one the server returns.
// The browser sends nothing and declares nothing; a page that is closed,
// frozen or offline simply stops reaching the server, and the server lets
// Instant mode lapse at its own deadline (it never revives a lapsed lease).
//
// DEV-001 pass 5 (the owner's decision of 2026-11-29): the heartbeat keeps
// running while the tab is hidden (the browser may slow a background tab to
// about one beat a minute), and asks at once when the page becomes visible,
// comes back online, is shown again from the back-forward cache, or resumes
// from being frozen. A failed request reads as "unavailable".
//
// DEV-001: the heartbeat is a hook the workspace presence
// (app/attorney/presence.tsx, mounted once by the attorney layout) runs on
// every attorney page, so Instant mode no longer lapses while the attorney
// waits on Overview or Requests; the schedule page shows the server check
// line through the presence. A session the server no longer recognises is
// told to sign in again (the refusal names no reload).
//
// DEV-001 release 4 (pass 14b; UX plan 3.5 and 3.7): the status line is
// drawn in the sidebar's Talk Now card on every page, in plain words and the
// viewer's own time: "On until 3:46 PM" (the server's own lease deadline,
// renewed while the tab stays connected), the plain reason when Talk Now
// stopped or cannot be checked, and nothing while it is simply off (the
// switch says so). No "Server check:" or "Instant mode" wording remains.
//
// DEV-001 release 6 (pass 17a; the owner's directive: a pressed button never
// waits behind the presence): the beat itself is asked within the
// presence's one call per tick (app/attorney/presence.tsx, presenceTick),
// with the same cadence and the same wake-ups; this module keeps the cadence
// and the status line's words.

import type { HeartbeatState } from "../../../src/application/attorney-schedule.ts";
import { zonedText } from "../../../src/presentation/local-time.tsx";
import {
  TALK_NOW_STATE_LABELS,
  talkNowPausedText,
} from "../../../src/presentation/schedule-labels.ts";

// About every 30 seconds while a page is open (hidden too).
export const INTERVAL_MS = 30000;

// The server check line for a heartbeat answer, and whether it asks the
// attorney to sign in again.
// DEV-001 pass 5: after Instant mode lapsed without the attorney turning it
// off (lapsed), the line says why and asks to turn it on again.
// DEV-001 release 6 staging fixes (F6): the time in the attorney's preferred
// time zone when one is given, else the browser's own.
export function describeHeartbeat(
  state: HeartbeatState | null,
  lapsed = false,
  timeZone?: string,
): { readonly text: string; readonly signIn: boolean } | null {
  if (state === null) {
    return null;
  }
  switch (state.status) {
    case "observed":
      if (state.instant === null || !state.instant.on) {
        return lapsed
          ? {
              text: "Talk Now turned off because Rosuno couldn’t reach this browser. Turn it on again.",
              signIn: false,
            }
          : null;
      }
      {
        const lease = `On until ${zonedText(
          state.instant.expiresAt ?? "",
          "time",
          timeZone,
        )} · renews while a signed-in Rosuno workspace stays connected.`;
        // DEV-001 release 6 staging fixes (P4 4.9; ATT CD-C1…C3 and TNL):
        // the server's derived state first: why Talk Now is paused, else its
        // status label.
        const derived = state.instant.state;
        const status =
          derived === null
            ? null
            : (talkNowPausedText(
                derived,
                state.instant.stateUntil,
                state.instant.nextProtectedStart,
                (at) => zonedText(at, "time", timeZone),
              ) ?? TALK_NOW_STATE_LABELS[derived]);
        return {
          text: status === null ? lease : `${status}. ${lease}`,
          signIn: false,
        };
      }
    case "no-session":
      return {
        text: "This sign-in is no longer recognised for Talk Now. Sign in again to continue.",
        signIn: true,
      };
    case "refused":
      return {
        text: "Sign in again to use Talk Now.",
        signIn: true,
      };
    case "step-up-required":
      return {
        text: "Confirm your sign-in with your authenticator app to use Talk Now.",
        signIn: true,
      };
    default:
      return {
        text: "Rosuno can’t reach this browser right now. Talk Now turns off automatically if this continues.",
        signIn: false,
      };
  }
}
