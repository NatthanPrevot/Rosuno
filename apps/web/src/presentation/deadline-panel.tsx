// The design's deadline panel (DEV-001 pass 3, T0-2; Room.dc.html, the
// C-UX "cux-dl" block): a title, the time left until one stored server
// deadline (the server-anchored countdown), the deadline itself in the
// viewer's zone, a status line and optional warning, flag and actions.
//
// Display only. The deadline is the one the server read; the countdown asks
// the server for a fresh render at zero and the server decides what follows.
// No inline style: the tone is a class (cux-t-info, cux-t-late, cux-t-act)
// whose rules the design system defines.

import type { ReactNode } from "react";

import { ServerCountdown, type CountdownFormat } from "./countdown.tsx";
import { LocalTime } from "./local-time.tsx";

export type DeadlineTone = "info" | "late" | "act";

export function DeadlinePanel({
  id,
  tone = "info",
  title,
  countdownLabel,
  deadline,
  serverNow,
  windowStart,
  format = "mss",
  thresholds,
  onZero = "refresh",
  untilStyle = "time",
  sub,
  warn,
  flag,
  children,
}: {
  // The heading's id (the section is labelled by it).
  readonly id: string;
  readonly tone?: DeadlineTone;
  readonly title: ReactNode;
  // "Opens in", "Room closes in", "Time left"…
  readonly countdownLabel: string;
  readonly deadline: string;
  readonly serverNow: number;
  readonly windowStart?: string | null;
  readonly format?: CountdownFormat;
  readonly thresholds?: readonly number[];
  readonly onZero?: "refresh" | "none";
  readonly untilStyle?: "time" | "day-time";
  readonly sub?: ReactNode;
  readonly warn?: ReactNode;
  readonly flag?: ReactNode;
  // The panel's actions.
  readonly children?: ReactNode;
}) {
  return (
    <section
      className={`cux-dl cux-t-${tone}`}
      role="group"
      aria-labelledby={id}
    >
      <p className="cux-dl-h" id={id}>
        {title}
      </p>
      <div className="cux-dl-row">
        <div className="cux-dl-cd">
          <span className="cux-dl-cdl">{countdownLabel}</span>
          <ServerCountdown
            className="cux-dl-n"
            deadline={deadline}
            serverNow={serverNow}
            windowStart={windowStart}
            format={format}
            thresholds={thresholds}
            onZero={onZero}
            fallback="—"
          />
        </div>
        <div className="cux-dl-until">
          <span className="cux-dl-cdl">Until</span>
          <span className="cux-dl-t">
            {untilStyle === "day-time" ? (
              <LocalTime at={deadline} style="day-time" />
            ) : (
              <LocalTime at={deadline} style="time" />
            )}
          </span>
        </div>
      </div>
      {sub === undefined || sub === null ? null : (
        <p className="cux-dl-sub" role="status">
          {sub}
        </p>
      )}
      {warn === undefined || warn === null ? null : (
        <p className="cux-dl-warn rz-warn" role="alert">
          {warn}
        </p>
      )}
      {flag === undefined || flag === null ? null : (
        <p className="cux-dl-flag">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 21V4.5M5 4.5h11l-2 4 2 4H5" />
          </svg>
          <span>{flag}</span>
        </p>
      )}
      {children === undefined || children === null ? null : (
        <div className="cux-dl-acts">{children}</div>
      )}
    </section>
  );
}
