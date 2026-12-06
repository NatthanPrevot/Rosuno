"use client";

// The design's live page (DEV-001: the attorney queue, the client's request
// page, waiting room and consultation page, and the return from payment).
//
// While the page is visible it asks the server for a fresh render every few
// seconds, and once more whenever it becomes visible again; a hidden page
// asks nothing. Each refresh is an ordinary server render of the same page,
// so every access decision and every state shown is the server's own; the
// browser decides nothing and sends nothing but the request. Client state
// (an open form, a typed entry) is kept across refreshes. It renders
// nothing and needs no inline script or style.

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { REFRESH_EVENT } from "./timing.ts";

// The shortest interval allowed: a page never asks more often than this.
export const LIVE_REFRESH_MIN_SECONDS = 5;

// DEV-001 release 6 (pass 18b): how often the public directory and profile
// draw "Available now" afresh while open. A UI cadence, never policy: the
// database decides presence (its window is configuration) on every render.
export const PRESENCE_REFRESH_SECONDS = 30;

export function LiveRefresh({
  seconds,
  active = true,
}: {
  // How often to refresh while visible.
  readonly seconds: number;
  // Whether the page still has anything to wait for.
  readonly active?: boolean;
}) {
  const router = useRouter();
  // DEV-001 pass 3 (T0-1): a countdown that reached its server deadline asks
  // for one fresh render at once, whether or not the page still waits.
  useEffect(() => {
    const now = () => router.refresh();
    window.addEventListener(REFRESH_EVENT, now);
    return () => window.removeEventListener(REFRESH_EVENT, now);
  }, [router]);
  useEffect(() => {
    if (!active) {
      return;
    }
    const refresh = () => {
      // DEV-001 pass 3 (T0-5): while the consultation room is shown (its
      // shell carries data-live-hold) no refresh is asked, so the room's
      // frame is never remounted; in-call timing is local until the room
      // closes, when the room's own countdown asks once.
      if (
        document.visibilityState === "visible" &&
        document.querySelector("[data-live-hold]") === null
      ) {
        router.refresh();
      }
    };
    const every = Math.max(seconds, LIVE_REFRESH_MIN_SECONDS) * 1000;
    const timer = setInterval(refresh, every);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router, seconds, active]);
  return null;
}
