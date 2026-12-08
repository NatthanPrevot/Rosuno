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

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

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
  | "short-date"
  // DEV-001 release 6 (pass 17b; the reference's "Thu, Nov 12 · 10:30 AM"):
  // a consultation time as the card, the booking panel, the Review, the
  // payment and the receipts show it, with the zone's abbreviation
  // ("Thu, Dec 3 · 9:30 AM PST").
  | "slot"
  // DEV-001 release 6 (pass 17b): the same without the zone (a list that
  // names its zone once, the panel's open times).
  | "slot-plain"
  // DEV-001 release 6 (pass 17b; the reference card's shorter "Fri Nov 6 ·
  // 9:15 AM"): the card's next opening, with the zone's abbreviation (the
  // card names no zone elsewhere).
  | "slot-short";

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
    slot: {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    },
    "slot-plain": {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    },
    "slot-short": {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    },
  });

const SLOT_STYLES: readonly LocalTimeStyle[] = Object.freeze([
  "slot",
  "slot-plain",
  "slot-short",
]);

// DEV-001 release 6 (pass 17b): "Thu, Dec 3 · 9:30 AM PST" from the
// formatter's own parts (the date, a middle dot, the time and the zone).
function slotTextOf(
  at: Date,
  options: Intl.DateTimeFormatOptions,
  timeZone: string | undefined,
  comma: boolean,
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...options,
    ...(timeZone === undefined ? {} : { timeZone }),
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  const zone = part("timeZoneName");
  return `${part("weekday")}${comma ? "," : ""} ${part("month")} ${part("day")} · ${part("hour")}:${part("minute")} ${part("dayPeriod")}${zone === "" ? "" : ` ${zone}`}`;
}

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
  if (SLOT_STYLES.includes(style)) {
    return slotTextOf(at, OPTIONS[style], timeZone, style !== "slot-short");
  }
  return new Intl.DateTimeFormat("en-US", {
    ...OPTIONS[style],
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(at);
}

// DEV-001 release 6 staging fixes (F6; the owner's decision: each person
// sees times in their own zone): the zone a workspace shows times in when
// its viewer has chosen one (an attorney's preferred time zone, provided by
// the attorney area's frame); none (the default) means the browser's own
// zone, as for clients and staff. Display only.
const ViewerZoneContext = createContext<string | null>(null);

function usableZone(zone: string | null): string | null {
  if (zone === null) {
    return null;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

export function ViewerZoneProvider({
  zone,
  children,
}: {
  readonly zone: string | null;
  readonly children: ReactNode;
}) {
  return (
    <ViewerZoneContext.Provider value={usableZone(zone)}>
      {children}
    </ViewerZoneContext.Provider>
  );
}

// The viewer's chosen zone, or undefined for the browser's own.
export function useViewerZone(): string | undefined {
  return useContext(ViewerZoneContext) ?? undefined;
}

// The text the server and the browser's first render show: UTC, labelled.
export function utcFallbackText(
  timestamp: string,
  style: LocalTimeStyle,
): string {
  return zonedText(timestamp, style, "UTC");
}

// DEV-001 release 6 staging fixes (F6): a server instant's text, in UTC
// (labelled) on the server and the browser's first render, then in the
// viewer's zone; for a place that takes text only (a select's option).
export function useLocalText(at: string, style: LocalTimeStyle): string {
  const zone = useViewerZone();
  const [text, setText] = useState(() => utcFallbackText(at, style));
  useEffect(() => {
    try {
      setText(zonedText(at, style, zone));
    } catch {
      // The UTC text stays.
    }
  }, [at, style, zone]);
  return text;
}

export function LocalTime({
  at,
  style = "datetime",
}: {
  readonly at: string;
  readonly style?: LocalTimeStyle;
}) {
  const text = useLocalText(at, style);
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
export function zoneAbbreviation(
  at: Date = new Date(),
  timeZone?: string,
): string | null {
  const name = (option: "short" | "shortOffset") =>
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: option })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? null;
  const short = name("short");
  return short !== null && !/^GMT[+-]/.test(short)
    ? short
    : name("shortOffset");
}

// DEV-001 release 6 (pass 17b; the reference's "Times in PST · America/Los
// Angeles"): the viewer's own zone's name, underscores as spaces, or null.
export function zoneNameOf(timeZone?: string): string | null {
  const name = new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
    .timeZone;
  return typeof name === "string" && name !== ""
    ? name.replaceAll("_", " ")
    : null;
}

// The zone label: "Times in PST", or with the zone's name as well
// ("Times in PST · America/Los Angeles"; DEV-001 release 6, pass 17b).
export function zoneLabelText(
  prefix: string,
  named: boolean,
  timeZone?: string,
): string {
  const abbreviation = zoneAbbreviation(new Date(), timeZone) ?? "UTC";
  const name = named ? zoneNameOf(timeZone) : null;
  return name === null || name === abbreviation
    ? `${prefix} ${abbreviation}`
    : `${prefix} ${abbreviation} · ${name}`;
}

export function LocalZoneLabel({
  prefix = "Times in",
  named = false,
}: {
  readonly prefix?: string;
  // DEV-001 release 6 (pass 17b): with the zone's name.
  readonly named?: boolean;
}) {
  const viewer = useViewerZone();
  const [zone, setZone] = useState(`${prefix} UTC`);
  useEffect(() => {
    try {
      setZone(zoneLabelText(prefix, named, viewer));
    } catch {
      // "UTC" stays.
    }
  }, [prefix, named, viewer]);
  return <span suppressHydrationWarning>{zone}</span>;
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
  const zone = useViewerZone();
  const [badge, setBadge] = useState(() => badgeOf(timestamp, "UTC"));
  useEffect(() => {
    try {
      setBadge(badgeOf(timestamp, zone));
    } catch {
      // The UTC badge stays.
    }
  }, [timestamp, zone]);
  return (
    <span className="w-dbadge" aria-hidden="true">
      <em suppressHydrationWarning>{badge.weekday}</em>
      <b suppressHydrationWarning>{badge.day}</b>
    </span>
  );
}
