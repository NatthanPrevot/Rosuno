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

import { useCallback, useEffect, useState } from "react";

import type { HeartbeatState } from "../../../src/application/attorney-schedule.ts";
import { zonedText } from "../../../src/presentation/local-time.tsx";
import { observeSession } from "./actions.ts";

const INTERVAL_MS = 30000;

// The server check line for a heartbeat answer, and whether it asks the
// attorney to sign in again.
// DEV-001 pass 5: after Instant mode lapsed without the attorney turning it
// off (lapsed), the line says why and asks to turn it on again.
export function describeHeartbeat(
  state: HeartbeatState | null,
  lapsed = false,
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
      return {
        text: `On until ${zonedText(
          state.instant.expiresAt ?? "",
          "time",
        )} · renews while this tab stays connected.`,
        signIn: false,
      };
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

// The latest heartbeat answer (null before the first), and a function that
// asks again at once (after the attorney switches Instant mode).
export function useHeartbeat(): readonly [HeartbeatState | null, () => void] {
  const [state, setState] = useState<HeartbeatState | null>(null);
  const [round, setRound] = useState(0);
  const again = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    let active = true;
    const beat = async () => {
      try {
        const next = await observeSession();
        if (active) {
          setState(next);
        }
      } catch {
        if (active) {
          setState(Object.freeze({ status: "unavailable" }));
        }
      }
    };
    void beat();
    const timer = setInterval(() => void beat(), INTERVAL_MS);
    const now = () => void beat();
    document.addEventListener("visibilitychange", now);
    document.addEventListener("resume", now);
    window.addEventListener("online", now);
    window.addEventListener("pageshow", now);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", now);
      document.removeEventListener("resume", now);
      window.removeEventListener("online", now);
      window.removeEventListener("pageshow", now);
    };
  }, [round]);
  return [state, again] as const;
}
