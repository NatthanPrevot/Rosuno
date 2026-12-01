"use client";

// A server instant in the viewer's own time zone (DEV-001; the owner's UI/UX
// design shows times in the viewer's zone, F1 and B23).
//
// The server renders the instant in UTC with the label saying so, and the
// browser's first render is the same text, so hydration always matches.
// After hydration the browser formats the same instant in its own time zone
// with the zone's abbreviation; if it cannot, the UTC text stays. Display
// only: every deadline and window is decided by the server, never by this
// text. Nothing is stored and nothing is sent.

import { useEffect, useState } from "react";

export type LocalTimeStyle =
  | "datetime"
  | "time"
  | "date"
  | "day-time"
  // DEV-001 pass 6: the weekday and date alone (the staff dashboard rows).
  | "day"
  // DEV-001 release 4 (pass 15a): the month, day and time (the staff
  // queue's "Submitted" column, "Nov 30, 10:27 AM").
  | "month-time"
  // DEV-001 release 4 (pass 15c): the month, day and year ("Nov 30, 2026",
  // the staff queue's "Submitted" date).
  | "short-date";

const OPTIONS: Readonly<Record<LocalTimeStyle, Intl.DateTimeFormatOptions>> =
  Object.freeze({
    datetime: {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    },
    "day-time": {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    },
    time: { hour: "numeric", minute: "2-digit", timeZoneName: "short" },
    day: { weekday: "short", month: "short", day: "numeric" },
    "month-time": {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    },
    date: {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    },
    "short-date": { month: "short", day: "numeric", year: "numeric" },
  });

// The instant's text in the given time zone (the viewer's own when none is
// given); the input itself when it is not an instant.
export function zonedText(
  timestamp: string,
  style: LocalTimeStyle,
  timeZone?: string,
): string {
  const at = new Date(timestamp);
  if (Number.isNaN(at.getTime())) {
    return timestamp;
  }
  return new Intl.DateTimeFormat("en-US", {
    ...OPTIONS[style],
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(at);
}

// The text the server and the browser's first render show: UTC, labelled.
export function utcFallbackText(
  timestamp: string,
  style: LocalTimeStyle,
): string {
  return zonedText(timestamp, style, "UTC");
}

export function LocalTime({
  at,
  style = "datetime",
}: {
  readonly at: string;
  readonly style?: LocalTimeStyle;
}) {
  const [text, setText] = useState(() => utcFallbackText(at, style));
  useEffect(() => {
    try {
      setText(zonedText(at, style));
    } catch {
      // The UTC text stays.
    }
  }, [at, style]);
  return (
    <time dateTime={at} suppressHydrationWarning>
      {text}
    </time>
  );
}

// DEV-001 pass 3 (T0-3; design SD-4): "Times in {zone}", the viewer's own
// zone abbreviation, replacing the fixed "Times in UTC" labels. The server
// and the browser's first render say "Times in UTC" (the fallback every
// LocalTime shows first); after hydration the browser names its own zone.
// When the zone has no short name the GMT offset is used ("GMT-5"). Display
// only; nothing is stored or sent.
export function zoneAbbreviation(at: Date = new Date()): string | null {
  const name = (option: "short" | "shortOffset") =>
    new Intl.DateTimeFormat("en-US", { timeZoneName: option })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? null;
  const short = name("short");
  return short !== null && !/^GMT[+-]/.test(short)
    ? short
    : name("shortOffset");
}

export function LocalZoneLabel({
  prefix = "Times in",
}: {
  readonly prefix?: string;
}) {
  const [zone, setZone] = useState("UTC");
  useEffect(() => {
    try {
      setZone(zoneAbbreviation() ?? "UTC");
    } catch {
      // "UTC" stays.
    }
  }, []);
  return <span suppressHydrationWarning>{`${prefix} ${zone}`}</span>;
}

// DEV-001 pass 10 (T0-3): the design's date badge (the weekday above the day
// of the month) in the viewer's own zone; UTC on the server and the
// browser's first render, as every LocalTime. Display only.
function badgeOf(
  timestamp: string,
  timeZone: string | undefined,
): { readonly weekday: string; readonly day: string } {
  const at = new Date(timestamp);
  if (Number.isNaN(at.getTime())) {
    return { weekday: "", day: "" };
  }
  return {
    weekday: new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" })
      .format(at)
      .toUpperCase(),
    day: new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric" }).format(
      at,
    ),
  };
}

export function LocalDateBadge({ timestamp }: { readonly timestamp: string }) {
  const [badge, setBadge] = useState(() => badgeOf(timestamp, "UTC"));
  useEffect(() => {
    try {
      setBadge(badgeOf(timestamp, undefined));
    } catch {
      // The UTC badge stays.
    }
  }, [timestamp]);
  return (
    <span className="w-dbadge" aria-hidden="true">
      <em suppressHydrationWarning>{badge.weekday}</em>
      <b suppressHydrationWarning>{badge.day}</b>
    </span>
  );
}
