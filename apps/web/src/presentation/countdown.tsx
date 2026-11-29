"use client";

// The design's countdown (DEV-001: the client's response countdown and
// waiting room, the attorney's incoming-request alert): the time left until a
// server deadline, ticking once a second in the browser.
//
// Display only. The server decides every expiry; the page it renders (and
// refreshes) is the authority, and this text only counts down to the
// deadline the server gave. The server's own render shows the fixed fallback
// text, as does the browser's first render, so hydration always matches.

import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  announcedThresholds,
  minutesLeftText,
  REFRESH_EVENT,
  thresholdText,
  toneOf,
} from "./timing.ts";

// "4:59", "1:02:03", or "0:00" once the deadline has passed.
export function remainingText(milliseconds: number): string {
  const total = Math.max(Math.floor(milliseconds / 1000), 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}`
    : `${minutes}:${ss}`;
}

// The current browser time, ticking once a second (null before hydration).
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function Countdown({
  until,
  fallback,
  ended,
  serverNow,
}: {
  // The server's deadline.
  readonly until: string;
  // What the server render (and the first browser render) shows.
  readonly fallback: string;
  // What to show once the deadline has passed (the server decides what
  // happens next; the page refreshes to show it).
  readonly ended: string;
  // DEV-001 pass 3: the server's clock reading at render, so the browser's
  // own clock never moves the deadline (T0-1); without it, the browser clock.
  readonly serverNow?: number;
}) {
  const now = useServerNow(serverNow ?? NaN);
  const deadline = Date.parse(until);
  if (now === null || !Number.isFinite(deadline)) {
    return <span className="num">{fallback}</span>;
  }
  const left = deadline - now;
  return (
    <span className="num" role="timer" aria-live="off">
      {left <= 0 ? ended : remainingText(left)}
    </span>
  );
}

// The Talk Now waiting room's ring (DEV-001; Request.dc.html): the time left
// to respond inside a ring drawn in one of thirteen steps (twelfths of the
// response window still to run). Display only, as above. DEV-001 pass 3:
// anchored to the server's clock reading when given, and the design's
// "1 minute left to respond" announced once to assistive technology.
export function CountdownRing({
  from,
  until,
  fallback,
  serverNow,
}: {
  // When the response window started (the request reached the attorney).
  readonly from: string;
  // The server's deadline.
  readonly until: string;
  readonly fallback: string;
  readonly serverNow?: number;
}) {
  const now = useServerNow(serverNow ?? NaN);
  const start = Date.parse(from);
  const deadline = Date.parse(until);
  const left = now === null ? NaN : deadline - now;
  const window = deadline - start;
  const step =
    Number.isFinite(left) && Number.isFinite(window) && window > 0
      ? Math.round(Math.min(Math.max(left / window, 0), 1) * 12)
      : 12;
  const [announced, setAnnounced] = useState(false);
  const began = useRef<number | null>(null);
  useEffect(() => {
    if (!Number.isFinite(left)) {
      return;
    }
    if (began.current === null) {
      began.current = left;
    }
    if (!announced && began.current > 60000 && left <= 60000) {
      setAnnounced(true);
    }
  }, [left, announced]);
  return (
    <div className="rz-tn-ring" data-step={step} role="timer" aria-live="off">
      <div className="rz-tn-ring__in">
        <b className="num rz-tn-ring__left">
          {Number.isFinite(left) ? remainingText(left) : fallback}
        </b>
        <span className="xs muted">left to respond</span>
      </div>
      <span className="sr-only sr" role="status">
        {announced ? "1 minute left to respond" : ""}
      </span>
    </div>
  );
}

// DEV-001 pass 3 (T0-1): the server-anchored countdown every timer of the
// design uses (the response, hold, join, in-call and overrun countdowns).
//
// The page passes the server's own clock reading from its render
// (serverNow); on mount the browser keeps the difference between that
// reading and its own clock, so a wrong device clock never moves the
// deadline, and it ticks once a second aligned to the whole second. Display
// only: the deadline is the stored one the server read, and at zero the
// countdown says "Checking…" and asks the server once for a fresh render
// (onZero "refresh", through the page's LiveRefresh); the server decides
// what happened. Each threshold is
// announced once to assistive technology through a visually hidden status
// (only thresholds below the time the countdown first showed). The server
// render and the browser's first render show the fallback ("until" and the
// stored time), so hydration always matches and a page without script still
// shows the deadline.

export type CountdownFormat = "mss" | "minutes";

// The design's ring and tone for a countdown: twelfths of the window still
// to run (RING_STEPS) and info, late or urgent.
export function ringStep(
  remaining: number,
  windowStart: string | null | undefined,
  deadline: number,
): number {
  if (windowStart === null || windowStart === undefined) {
    return 12;
  }
  const window = deadline - Date.parse(windowStart);
  if (!Number.isFinite(window) || window <= 0) {
    return 12;
  }
  return Math.round(Math.min(Math.max(remaining / window, 0), 1) * 12);
}

// The browser's reading of the server clock: the server's render reading
// plus the time elapsed in the browser since mount, ticking once a second on
// the whole second (null before hydration).
export function useServerNow(serverNow: number): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const offset = Number.isFinite(serverNow) ? serverNow - Date.now() : 0;
    const tick = () => setNow(Date.now() + offset);
    tick();
    let interval: ReturnType<typeof setInterval> | undefined;
    const align = setTimeout(
      () => {
        tick();
        interval = setInterval(tick, 1000);
      },
      1000 - ((Date.now() + offset) % 1000),
    );
    return () => {
      clearTimeout(align);
      if (interval !== undefined) {
        clearInterval(interval);
      }
    };
  }, [serverNow]);
  return now;
}

export function ServerCountdown({
  deadline,
  serverNow,
  windowStart,
  format = "mss",
  thresholds = [],
  onZero = "refresh",
  fallback,
  className,
  suffix,
}: {
  // The stored deadline from the server's read.
  readonly deadline: string;
  // The server's clock reading at render (ms since the epoch).
  readonly serverNow: number;
  // When the window began, for the ring step (optional).
  readonly windowStart?: string | null;
  readonly format?: CountdownFormat;
  // Seconds left at which the time left is announced once.
  readonly thresholds?: readonly number[];
  readonly onZero?: "refresh" | "none";
  // What the server render and the first browser render show.
  readonly fallback: ReactNode;
  readonly className?: string;
  // Text after the time left while it counts (" left · 30 min").
  readonly suffix?: string;
}) {
  const now = useServerNow(serverNow);
  const end = Date.parse(deadline);
  const remaining =
    now === null || !Number.isFinite(end) ? null : Math.max(end - now, 0);
  const seconds = remaining === null ? null : Math.ceil(remaining / 1000);
  // The thresholds still to announce, fixed from the first reading.
  const pending = useRef<readonly number[] | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const refreshed = useRef(false);
  useEffect(() => {
    if (seconds === null) {
      return;
    }
    if (pending.current === null) {
      pending.current = announcedThresholds(thresholds, seconds);
    }
    const reached = pending.current.filter((t) => seconds <= t);
    if (reached.length > 0) {
      pending.current = pending.current.filter((t) => seconds > t);
      setAnnouncement(thresholdText(Math.min(...reached)));
    }
    if (seconds === 0 && onZero === "refresh" && !refreshed.current) {
      refreshed.current = true;
      window.dispatchEvent(new Event(REFRESH_EVENT));
    }
  }, [seconds, thresholds, onZero]);
  if (remaining === null || seconds === null) {
    return (
      <span className={className ? `num ${className}` : "num"}>{fallback}</span>
    );
  }
  const text =
    seconds === 0
      ? "Checking…"
      : format === "minutes"
        ? minutesLeftText(remaining)
        : remainingText(remaining);
  return (
    <>
      <span
        className={className ? `num ${className}` : "num"}
        role="timer"
        aria-live="off"
        data-tone={toneOf(seconds, thresholds)}
        data-step={ringStep(remaining, windowStart, end)}
      >
        {text}
        {seconds === 0 || suffix === undefined ? null : suffix}
      </span>
      <span className="sr-only sr" role="status">
        {announcement}
      </span>
    </>
  );
}
