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

// The shortest interval allowed: a page never asks more often than this.
export const LIVE_REFRESH_MIN_SECONDS = 5;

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
  useEffect(() => {
    if (!active) {
      return;
    }
    const refresh = () => {
      if (document.visibilityState === "visible") {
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
