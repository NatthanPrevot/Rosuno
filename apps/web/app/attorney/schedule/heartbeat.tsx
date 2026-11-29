"use client";

// The attorney workspace heartbeat (MVP-001 S4; DEV-001: every attorney
// page).
//
// While a page of the attorney workspace is visible it asks the server, about
// every 30 seconds and whenever the page becomes visible again, to observe
// this signed-in session. The server alone decides whether Instant mode stays
// on: it renews its own lease only when it observes the session, and the
// deadline shown is the one the server returns. The browser sends nothing and
// declares nothing; a page that is hidden or closed simply stops asking, and
// the server lets Instant mode lapse at its own deadline.
//
// DEV-001: the heartbeat is a hook the workspace presence
// (app/attorney/presence.tsx, mounted once by the attorney layout) runs on
// every attorney page, so Instant mode no longer lapses while the attorney
// waits on Overview or Requests; the schedule page shows the server check
// line through the presence. A session the server no longer recognises is
// told to sign in again (the refusal names no reload).

import { useCallback, useEffect, useState } from "react";

import type { HeartbeatState } from "../../../src/application/attorney-schedule.ts";
import { formatUtc } from "../../../src/presentation/schedule-labels.ts";
import { observeSession } from "./actions.ts";

const INTERVAL_MS = 30000;

// The server check line for a heartbeat answer, and whether it asks the
// attorney to sign in again.
export function describeHeartbeat(
  state: HeartbeatState | null,
): { readonly text: string; readonly signIn: boolean } | null {
  if (state === null) {
    return null;
  }
  switch (state.status) {
    case "observed":
      if (state.instant === null || !state.instant.on) {
        return { text: "Server check: Instant mode is off.", signIn: false };
      }
      return {
        text: `Server check: Instant mode is on until ${formatUtc(
          state.instant.expiresAt ?? "",
        )}.`,
        signIn: false,
      };
    case "no-session":
      return {
        text: "Server check: this sign-in is no longer recognised for Talk Now. Sign in again to continue.",
        signIn: true,
      };
    case "refused":
      return {
        text: "Server check: sign in again to continue.",
        signIn: true,
      };
    case "step-up-required":
      return {
        text: "Server check: confirm your sign-in with your authenticator app to continue.",
        signIn: true,
      };
    default:
      return { text: "Server check: not available right now.", signIn: false };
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
      if (document.visibilityState !== "visible") {
        return;
      }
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
    const onVisibility = () => void beat();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [round]);
  return [state, again] as const;
}
