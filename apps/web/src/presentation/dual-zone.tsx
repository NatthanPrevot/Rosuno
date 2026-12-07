"use client";

// The dual-zone time line (DEV-001 release 6 staging fixes, P4 4.6; the
// owner's UI/UX reference: "10:15 AM (your time) · 9:15 AM for Maya").
//
// A server instant in the viewer's own zone, labelled "(your time)", then,
// only when the other person's zone is different at that instant (its UTC
// offset differs from the viewer's), the same instant in that person's zone
// "for {name}", prefixed with that person's short weekday when their local
// date differs. DEV-001 release 6 staging fixes (owner direction
// 2026-12-07): before a Request exists the client sees the attorney's
// scheduling zone too (the public reads' scheduling_timezone_name); a place
// that showed the client's time alone keeps it alone ("with-other": no
// "(your time)" label) whenever the zones are the same or the attorney's is
// unknown. The server and the browser's
// first render show the UTC text alone (as every LocalTime), so hydration
// always matches; after hydration the browser formats both parts. Display
// only: every deadline and window is decided by the server, never by this
// text. Nothing is stored and nothing is sent.

import { useEffect, useState } from "react";

import {
  useViewerZone,
  utcFallbackText,
  zonedText,
  type LocalTimeStyle,
} from "./local-time.tsx";

// A zone's UTC offset at an instant ("GMT-07:00"; "GMT" for UTC itself).
function offsetAt(instant: Date, timeZone: string | undefined): string {
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    })
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

// The other person's part: "9:15 AM for Maya", or "Fri 9:15 AM for Maya"
// when their local date differs from the viewer's; null when their zone's
// UTC offset at that instant is the viewer's own (the same clock time and
// date), or either zone cannot be used.
export function counterpartPartText(
  at: string,
  viewerZone: string | undefined,
  otherZone: string | null,
  otherName: string,
): string | null {
  const instant = new Date(at);
  if (otherZone === null || Number.isNaN(instant.getTime())) {
    return null;
  }
  try {
    const time = (timeZone: string | undefined) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour: "numeric",
        minute: "2-digit",
      }).format(instant);
    const date = (timeZone: string | undefined) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(instant);
    const other = time(otherZone);
    if (offsetAt(instant, otherZone) === offsetAt(instant, viewerZone)) {
      return null;
    }
    const day =
      date(otherZone) === date(viewerZone)
        ? ""
        : `${new Intl.DateTimeFormat("en-US", {
            timeZone: otherZone,
            weekday: "short",
          }).format(instant)} `;
    return `${day}${other} for ${otherName}`;
  } catch {
    return null;
  }
}

// When the viewer's own time is labelled "(your time)": always (the
// Request and Consultation pages, the Review's chosen time), or only with the
// other person's part ("with-other": a place that showed the viewer's time
// alone, which stays exactly as it was when the zones are the same or the
// other zone is unknown).
export type OwnLabel = "always" | "with-other";

// The whole line after hydration: "{viewer text} (your time)", then
// " · {other part}" when there is one.
export function dualZoneText(
  at: string,
  style: LocalTimeStyle,
  viewerZone: string | undefined,
  otherZone: string | null,
  otherName: string,
  ownLabel: OwnLabel = "always",
): string {
  const other = counterpartPartText(at, viewerZone, otherZone, otherName);
  if (other === null && ownLabel === "with-other") {
    return zonedText(at, style, viewerZone);
  }
  const own = `${zonedText(at, style, viewerZone)} (your time)`;
  return other === null ? own : `${own} · ${other}`;
}

export function DualZoneTime({
  at,
  otherZone,
  otherName,
  style = "slot",
  ownLabel = "always",
}: {
  readonly at: string;
  // The other person's effective zone (null: unknown, the line is the
  // viewer's time alone).
  readonly otherZone: string | null;
  // Their first name, or "the client" on the attorney's side.
  readonly otherName: string;
  readonly style?: LocalTimeStyle;
  readonly ownLabel?: OwnLabel;
}) {
  const viewer = useViewerZone();
  const [text, setText] = useState(() => utcFallbackText(at, style));
  useEffect(() => {
    try {
      setText(dualZoneText(at, style, viewer, otherZone, otherName, ownLabel));
    } catch {
      // The UTC text stays.
    }
  }, [at, style, viewer, otherZone, otherName, ownLabel]);
  return (
    <time dateTime={at} suppressHydrationWarning>
      {text}
    </time>
  );
}

// The other person's part alone (" · 12:30 PM for the client"), for a place
// that already shows the viewer's own time (the attorney's request facts);
// nothing on the server, the browser's first render, or when the zones
// match. DEV-001 release 6 staging fixes (owner direction 2026-12-07): as
// an item (the clock icon, then "{prefix}12:15 PM for Maya": the directory
// card's facts, whose status shows the viewer's time). The icon is drawn
// here, in the browser's component, never streamed from a Server Component.
export function CounterpartTime({
  at,
  otherZone,
  otherName,
  item = null,
}: {
  readonly at: string;
  readonly otherZone: string | null;
  readonly otherName: string;
  readonly item?: {
    readonly className: string;
    readonly prefix: string;
  } | null;
}) {
  const viewer = useViewerZone();
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setText(counterpartPartText(at, viewer, otherZone, otherName));
  }, [at, viewer, otherZone, otherName]);
  if (text === null) {
    return null;
  }
  return item === null ? (
    <span className="xs subtle" suppressHydrationWarning>
      {` · ${text}`}
    </span>
  ) : (
    <span className={item.className}>
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
      <span suppressHydrationWarning>{`${item.prefix}${text}`}</span>
    </span>
  );
}
