"use client";

// The dual-zone time line (DEV-001 release 6 staging fixes, P4 4.6; the
// owner's UI/UX reference: "10:15 AM (your time) · 9:15 AM for Maya").
//
// A server instant in the viewer's own zone, labelled "(your time)", then,
// only when the other person's zone shows a different time label, the same
// instant in that person's zone "for {name}", prefixed with that person's
// short weekday when their local date differs. The server and the browser's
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

// The other person's part: "9:15 AM for Maya", or "Fri 9:15 AM for Maya"
// when their local date differs from the viewer's; null when their time
// label is the viewer's own (or either zone cannot be used).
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
    if (other === time(viewerZone) && date(otherZone) === date(viewerZone)) {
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

// The whole line after hydration: "{viewer text} (your time)", then
// " · {other part}" when there is one.
export function dualZoneText(
  at: string,
  style: LocalTimeStyle,
  viewerZone: string | undefined,
  otherZone: string | null,
  otherName: string,
): string {
  const other = counterpartPartText(at, viewerZone, otherZone, otherName);
  const own = `${zonedText(at, style, viewerZone)} (your time)`;
  return other === null ? own : `${own} · ${other}`;
}

export function DualZoneTime({
  at,
  otherZone,
  otherName,
  style = "slot",
}: {
  readonly at: string;
  // The other person's effective zone (null: unknown, the line is the
  // viewer's time alone).
  readonly otherZone: string | null;
  // Their first name, or "the client" on the attorney's side.
  readonly otherName: string;
  readonly style?: LocalTimeStyle;
}) {
  const viewer = useViewerZone();
  const [text, setText] = useState(() => utcFallbackText(at, style));
  useEffect(() => {
    try {
      setText(dualZoneText(at, style, viewer, otherZone, otherName));
    } catch {
      // The UTC text stays.
    }
  }, [at, style, viewer, otherZone, otherName]);
  return (
    <time dateTime={at} suppressHydrationWarning>
      {text}
    </time>
  );
}

// The other person's part alone (" · 12:30 PM for the client"), for a place
// that already shows the viewer's own time (the attorney's request facts);
// nothing on the server, the browser's first render, or when the labels
// match.
export function CounterpartTime({
  at,
  otherZone,
  otherName,
}: {
  readonly at: string;
  readonly otherZone: string | null;
  readonly otherName: string;
}) {
  const viewer = useViewerZone();
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setText(counterpartPartText(at, viewer, otherZone, otherName));
  }, [at, viewer, otherZone, otherName]);
  return text === null ? null : (
    <span className="xs subtle" suppressHydrationWarning>
      {` · ${text}`}
    </span>
  );
}
