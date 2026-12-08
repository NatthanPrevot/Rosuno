// The availability tool's day plans (DEV-001 release 4, pass 14b; the owner's
// UI/UX design, Attorney.dc.html Availability & pricing: the month calendar
// and the date editor, and the Calendar's Month and Day views).
//
// Pure and dependency-free beyond the platform's Intl time zone data (the
// browser's date editor uses it too). Display only: every entry is one the
// attorney's own calendar read answered (open hours expanded by the database
// from the attorney's rules, time off, held requests and bookings), and
// nothing here decides what a client can request. Each local date of the
// schedule's time zone is laid out from its own local midnight to the next,
// in minutes; the database's own combination is followed: a date's own
// hours are added to its weekly hours, and time off is taken away from both.

import type { CalendarEntry } from "../application/attorney-schedule.ts";
import { zonedDayStart, zonedWallOf } from "../application/zone-clock.ts";
import { rangeLabelOf } from "./schedule-labels.ts";

// A part of a local day: [from, until) in minutes from its local midnight.
export type Span = readonly [number, number];

export type OffItem = {
  readonly id: string;
  readonly from: number;
  readonly until: number;
  // Removable while it has not started (the database's own rule).
  readonly removable: boolean;
  readonly startsAt: string;
  readonly endsAt: string;
};

// A commitment (DEV-001 release 6 staging fixes, P4: also a live or accepted
// Talk Now Consultation).
export type BusyItem = {
  readonly key: string;
  // DEV-001 release 6 staging fixes (P3): and a time change's held new time.
  readonly kind: "booking" | "hold" | "consultation" | "time_change";
  readonly from: number;
  readonly until: number;
};

// DEV-001 release 6 staging fixes (P4): the protected time before and after a
// commitment (preparation and recovery), shown, never counted as booked.
export type BandItem = {
  readonly key: string;
  readonly kind: "preparation" | "recovery";
  readonly from: number;
  readonly until: number;
};

export type DayPlan = {
  readonly date: string;
  // Open hours from weekly rules, from the date's own (one-time) rules, and
  // both together, before time off.
  readonly weekly: readonly Span[];
  readonly extra: readonly Span[];
  readonly windows: readonly Span[];
  readonly off: readonly Span[];
  // What clients can request that day: the hours less the time off.
  readonly open: readonly Span[];
  readonly offItems: readonly OffItem[];
  readonly busy: readonly BusyItem[];
  readonly bands: readonly BandItem[];
  // The day is wholly time off, or time off takes away some of its hours.
  readonly allOff: boolean;
  readonly partOff: boolean;
};

const DAY_MINUTES = 1440;
const DAY_MS = 86400000;

export function nextDateOf(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS)
    .toISOString()
    .slice(0, 10);
}

// Spans merged into the fewest ordered spans.
export function unionOf(spans: readonly Span[]): readonly Span[] {
  const sorted = spans
    .filter(([a, b]) => b > a)
    .map(([a, b]) => [a, b] as [number, number])
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && a <= last[1]) {
      last[1] = Math.max(last[1], b);
    } else {
      merged.push([a, b]);
    }
  }
  return Object.freeze(merged.map((span) => Object.freeze(span) as Span));
}

// The parts of the spans outside every one of the taken spans.
export function withoutSpans(
  spans: readonly Span[],
  taken: readonly Span[],
): readonly Span[] {
  let rest: Span[] = [...unionOf(spans)];
  for (const [ta, tb] of unionOf(taken)) {
    rest = rest.flatMap(([a, b]): Span[] =>
      tb <= a || ta >= b
        ? [[a, b]]
        : [[a, Math.min(b, ta)] as Span, [Math.max(a, tb), b] as Span].filter(
            ([x, y]) => y > x,
          ),
    );
  }
  return unionOf(rest);
}

export function totalMinutesOf(spans: readonly Span[]): number {
  return unionOf(spans).reduce((sum, [a, b]) => sum + (b - a), 0);
}

// The part of an instant range inside a local date of the zone, in minutes
// from its local midnight, or null when they do not meet.
export function spanWithin(
  date: string,
  zone: string,
  startsAt: string,
  endsAt: string,
): Span | null {
  const dayStart = zonedDayStart(date, zone);
  const dayEnd = zonedDayStart(nextDateOf(date), zone);
  const s = Date.parse(startsAt);
  const e = Date.parse(endsAt);
  if (
    dayStart === null ||
    dayEnd === null ||
    !Number.isFinite(s) ||
    !Number.isFinite(e) ||
    !(s < dayEnd && e > dayStart && e > s)
  ) {
    return null;
  }
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const minutesOf = (epoch: number) =>
    Math.round(((zonedWallOf(epoch, zone) ?? NaN) - midnight) / 60000);
  const from = s <= dayStart ? 0 : minutesOf(s);
  const until = e >= dayEnd ? DAY_MINUTES : minutesOf(e);
  if (!Number.isFinite(from) || !Number.isFinite(until)) {
    return null;
  }
  const a = Math.min(Math.max(from, 0), DAY_MINUTES);
  const b = Math.min(Math.max(until, 0), DAY_MINUTES);
  return b > a ? Object.freeze([a, b] as const) : null;
}

// One local date's plan from the calendar entries; oneTime names the rules
// that are a date's own hours (every other window is a weekly one).
export function dayPlanOf(
  date: string,
  zone: string,
  entries: readonly CalendarEntry[],
  oneTime: ReadonlySet<string>,
): DayPlan {
  const weekly: Span[] = [];
  const extra: Span[] = [];
  const off: Span[] = [];
  const offItems: OffItem[] = [];
  const busy: BusyItem[] = [];
  const bands: BandItem[] = [];
  for (const entry of entries) {
    const span = spanWithin(date, zone, entry.startsAt, entry.endsAt);
    if (span === null) {
      continue;
    }
    switch (entry.kind) {
      case "window":
        (oneTime.has(entry.id) ? extra : weekly).push(span);
        break;
      case "blackout":
        off.push(span);
        offItems.push(
          Object.freeze({
            id: entry.id,
            from: span[0],
            until: span[1],
            removable: entry.state === "removable",
            startsAt: entry.startsAt,
            endsAt: entry.endsAt,
          }),
        );
        break;
      case "preparation":
      case "recovery":
        bands.push(
          Object.freeze({
            key: `${entry.kind}-${entry.id}-${entry.startsAt}`,
            kind: entry.kind,
            from: span[0],
            until: span[1],
          }),
        );
        break;
      default:
        busy.push(
          Object.freeze({
            key: `${entry.kind}-${entry.id}-${entry.startsAt}`,
            kind: entry.kind,
            from: span[0],
            until: span[1],
          }),
        );
    }
  }
  const windows = unionOf([...weekly, ...extra]);
  const offUnion = unionOf(off);
  const open = withoutSpans(windows, offUnion);
  const allOff =
    offUnion.length === 1 &&
    offUnion[0][0] === 0 &&
    offUnion[0][1] === DAY_MINUTES;
  return Object.freeze({
    date,
    weekly: unionOf(weekly),
    extra: unionOf(extra),
    windows,
    off: offUnion,
    open,
    offItems: Object.freeze(offItems.sort((a, b) => a.from - b.from)),
    busy: Object.freeze(busy.sort((a, b) => a.from - b.from)),
    bands: Object.freeze(bands.sort((a, b) => a.from - b.from)),
    allOff,
    partOff:
      !allOff &&
      totalMinutesOf(open) < totalMinutesOf(windows) &&
      off.length > 0,
  });
}

// "9 AM–12 PM, 1–5 PM"; compact: "9–12, 1–5"; empty for no spans.
export function spansText(spans: readonly Span[], compact = false): string {
  return unionOf(spans)
    .map(([a, b]) => rangeLabelOf(a, b, compact))
    .join(", ");
}

// The date editor's three tasks.
export type DayTask = "set" | "extra" | "off";

// What clients could request that day after the task, as the database would
// combine it (display only; the server decides on the submission).
export function afterTaskOf(
  plan: DayPlan,
  task: DayTask,
  from: number,
  until: number,
  allDay: boolean,
): readonly Span[] {
  const chosen: readonly Span[] = until > from ? [[from, until]] : [];
  switch (task) {
    case "set":
      return withoutSpans(chosen, plan.off);
    case "extra":
      return withoutSpans([...plan.windows, ...chosen], plan.off);
    default:
      return allDay ? [] : withoutSpans(plan.open, chosen);
  }
}

// The month a date belongs to ("YYYY-MM").
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

// A month moved by whole months.
export function shiftMonth(month: string, months: number): string {
  const [year, number] = month.split("-").map(Number);
  const at = new Date(Date.UTC(year, number - 1 + months, 1));
  return at.toISOString().slice(0, 7);
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isMonth(value: unknown): value is string {
  return typeof value === "string" && MONTH.test(value);
}

// The design's month grid: Monday on or before the 1st through Sunday on or
// after the last day (five or six weeks).
export function monthGridOf(month: string): readonly string[] {
  const first = `${month}-01`;
  const weekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  const start = Date.parse(`${first}T00:00:00Z`) - ((weekday + 6) % 7) * DAY_MS;
  const nextFirst = `${shiftMonth(month, 1)}-01`;
  const lastDay = Date.parse(`${nextFirst}T00:00:00Z`) - DAY_MS;
  const lastWeekday = new Date(lastDay).getUTCDay();
  const end = lastDay + ((7 - lastWeekday) % 7) * DAY_MS;
  const dates: string[] = [];
  for (let at = start; at <= end; at += DAY_MS) {
    dates.push(new Date(at).toISOString().slice(0, 10));
  }
  return Object.freeze(dates);
}

const MONTH_TITLE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
const DAY_TITLE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "long",
  day: "numeric",
});
const DAY_SHORT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

// "November 2026".
export function monthTitleOf(month: string): string {
  return MONTH_TITLE.format(new Date(`${month}-01T00:00:00Z`));
}

// "Friday, November 6".
export function dayTitleOf(date: string): string {
  return DAY_TITLE.format(new Date(`${date}T00:00:00Z`));
}

// "Fri, Nov 6".
export function dayShortOf(date: string): string {
  return DAY_SHORT.format(new Date(`${date}T00:00:00Z`));
}

// A time zone's friendly name: "Eastern Time · New York", or the zone's own
// place name when Intl has no generic name for it.
export function zoneLabelOf(zone: string, at: number = Date.now()): string {
  const place = zone.includes("/")
    ? (zone.split("/").pop() ?? zone).replace(/_/g, " ")
    : zone;
  try {
    const generic = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longGeneric",
    })
      .formatToParts(new Date(at))
      .find((part) => part.type === "timeZoneName")?.value;
    return generic === undefined ||
      generic === place ||
      /^GMT[+-]?/.test(generic)
      ? place
      : `${generic} · ${place}`;
  } catch {
    return place;
  }
}
