"use client";

// The design's countdown (DEV-001: the client's response countdown and
// waiting room, the attorney's incoming-request alert): the time left until a
// server deadline, ticking once a second in the browser.
//
// Display only. The server decides every expiry; the page it renders (and
// refreshes) is the authority, and this text only counts down to the
// deadline the server gave. The server's own render shows the fixed fallback
// text, as does the browser's first render, so hydration always matches.

import { useEffect, useState } from "react";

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
}: {
  // The server's deadline.
  readonly until: string;
  // What the server render (and the first browser render) shows.
  readonly fallback: string;
  // What to show once the deadline has passed (the server decides what
  // happens next; the page refreshes to show it).
  readonly ended: string;
}) {
  const now = useNow();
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
// response window still to run). Display only, as above.
export function CountdownRing({
  from,
  until,
  fallback,
}: {
  // When the response window started (the request's creation).
  readonly from: string;
  // The server's deadline.
  readonly until: string;
  readonly fallback: string;
}) {
  const now = useNow();
  const start = Date.parse(from);
  const deadline = Date.parse(until);
  const left = now === null ? NaN : deadline - now;
  const window = deadline - start;
  const step =
    Number.isFinite(left) && Number.isFinite(window) && window > 0
      ? Math.round(Math.min(Math.max(left / window, 0), 1) * 12)
      : 12;
  return (
    <div className="rz-tn-ring" data-step={step} role="timer" aria-live="off">
      <div className="rz-tn-ring__in">
        <b className="num rz-tn-ring__left">
          {Number.isFinite(left) ? remainingText(left) : fallback}
        </b>
        <span className="xs muted">left to respond</span>
      </div>
    </div>
  );
}
