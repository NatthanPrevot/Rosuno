"use client";

// DEV-001 release 6 staging fixes, phase P2: the participant's presence in
// the reference-model consultation (consultation_presence_tick).
//
// While the participant is in the room, the server is told every 10 seconds
// and whenever the page becomes visible again. The server records the
// presence, works out every due transition (the start, the waiting rules,
// the fixed end) and answers whether anything changed; on a change the page
// asks for one fresh render (REFRESH_EVENT). Nothing here decides a time or
// a transition, and nothing is stored in the browser.

import { useEffect, useRef } from "react";

import { REFRESH_EVENT } from "./timing.ts";

export const PRESENCE_TICK_SECONDS = 10;

export function ConsultationPresence({
  consultationId,
  tick,
  knownProposal,
  knownStarted,
}: {
  readonly consultationId: string;
  // The participant's tick action: "changed" when anything changed (any
  // other answer, a refusal among them, refreshes nothing).
  readonly tick: (
    consultationId: string,
    knownProposal: string | null,
    knownStarted: boolean,
  ) => Promise<{ readonly status: string }>;
  // The open end-by-agreement proposal the page shows, or null.
  readonly knownProposal: string | null;
  // Whether the page shows the paid time started (final retest: a start made
  // by the participant's own join, the other participant or the timer asks
  // for one fresh render, so the room's timer and End appear).
  readonly knownStarted: boolean;
}) {
  const busy = useRef(false);
  useEffect(() => {
    let stopped = false;
    const send = async () => {
      if (busy.current || stopped) {
        return;
      }
      busy.current = true;
      try {
        const answer = await tick(consultationId, knownProposal, knownStarted);
        if (answer.status === "changed" && !stopped) {
          window.dispatchEvent(new Event(REFRESH_EVENT));
        }
      } catch {
        // The next tick asks again; the server lapses a silent presence.
      } finally {
        busy.current = false;
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") {
        void send();
      }
    };
    void send();
    const timer = setInterval(() => {
      void send();
    }, PRESENCE_TICK_SECONDS * 1000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [consultationId, knownProposal, knownStarted, tick]);
  return null;
}
