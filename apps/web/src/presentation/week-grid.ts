// The attorney calendar's time grid placement (DEV-001 pass 7; PASS6-SPEC §5,
// PASS3 N-A3; the owner's UI/UX design, Attorney.dc.html Calendar week grid).
//
// Pure: for each UTC day of the week view, the part of every calendar entry
// (availability window, Blackout, Hold, Booking) that falls inside that day,
// as a quarter-hour row (0 to 95) and a height in quarter hours (1 to 96).
// The grid draws each part with the matching fixed placement classes
// (q-t<row>, q-h<height> in product-attorney.css), so no inline style is
// ever needed (CSP style-src 'self'). An entry crossing midnight continues in
// the next day's column; nothing outside the week is drawn. The times are the
// stored instants the existing calendar read answered, in UTC like the rest
// of the week view.
//
// DEV-001 pass 11 (PASS3 N-A3): given a zone (the one the attorney's
// schedule is shown in), each date is that zone's local day, from its own
// local midnight to the next, and an entry part is placed and labelled by
// its wall-clock time there (on a daylight-saving day the repeated or
// skipped hour shares or leaves its rows). Without a zone it is UTC, exactly
// as before.

import { zonedDayStart, zonedWallOf } from "../application/zone-clock.ts";

export const QUARTER_MS = 15 * 60000;
export const QUARTERS_PER_DAY = 96;
const DAY_MS = 86400000;

// The hour lines the grid labels (01:00 to 23:00).
export const GRID_HOURS: readonly number[] = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  23,
]);

// DEV-001 release 6 staging fixes (P4): also a Talk Now Consultation and the
// preparation and recovery bands.
export type GridEntryKind =
  | "window"
  | "blackout"
  | "hold"
  | "booking"
  | "consultation"
  | "preparation"
  | "recovery"
  // DEV-001 release 6 staging fixes (P3): a time change's held new time, and
  // (drawn only, never busy) a cancelled Booking's time and the time a
  // Booking was moved from.
  | "time_change"
  | "cancelled"
  | "moved"
  // DEV-001 release 6 staging fixes (P3 limitations; ATT:350): a completed
  // Booking's time (drawn only, never busy).
  | "completed";

export type GridEntry = {
  readonly kind: GridEntryKind;
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
};

export type GridBlock = {
  readonly key: string;
  readonly kind: GridEntryKind;
  readonly top: number;
  readonly height: number;
  // "09:00–10:30" in the grid's zone, for the part shown in this column.
  readonly timeText: string;
};

export type GridDay = {
  readonly date: string;
  readonly blocks: readonly GridBlock[];
};

const hhmm = (wall: number) => new Date(wall).toISOString().slice(11, 16);

const nextDate = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

// The parts of the given entries inside each of the given local dates of the
// zone (UTC by default).
export function weekGridOf(
  dates: readonly string[],
  entries: readonly GridEntry[],
  zone: string = "UTC",
): readonly GridDay[] {
  return Object.freeze(
    dates.map((date) => {
      const dayStart = zonedDayStart(date, zone) ?? NaN;
      const dayEnd = zonedDayStart(nextDate(date), zone) ?? NaN;
      // Wall-clock milliseconds since the local midnight of this date.
      const midnight = Date.parse(`${date}T00:00:00Z`);
      const wallOf = (epoch: number) =>
        (zonedWallOf(epoch, zone) ?? NaN) - midnight;
      const blocks: GridBlock[] = [];
      for (const entry of entries) {
        const s = Date.parse(entry.startsAt);
        const e = Date.parse(entry.endsAt);
        if (
          !Number.isFinite(dayStart) ||
          !Number.isFinite(dayEnd) ||
          !Number.isFinite(s) ||
          !Number.isFinite(e) ||
          !(s < dayEnd && e > dayStart && e > s)
        ) {
          continue;
        }
        const from = Math.max(s, dayStart);
        const until = Math.min(e, dayEnd);
        const fromWall = wallOf(from);
        const untilWall = until === dayEnd ? DAY_MS : wallOf(until);
        if (!Number.isFinite(fromWall) || !Number.isFinite(untilWall)) {
          continue;
        }
        const top = Math.min(
          Math.max(Math.floor(fromWall / QUARTER_MS), 0),
          QUARTERS_PER_DAY - 1,
        );
        const end = Math.max(Math.ceil(untilWall / QUARTER_MS), top + 1);
        blocks.push(
          Object.freeze({
            key: `${entry.kind}-${entry.id}-${entry.startsAt}`,
            kind: entry.kind,
            top,
            height: Math.min(end, QUARTERS_PER_DAY) - top,
            timeText: `${hhmm(midnight + fromWall)}–${until === dayEnd ? "24:00" : hhmm(midnight + untilWall)}`,
          }),
        );
      }
      // Windows first (drawn beneath), then the rest in time order.
      blocks.sort(
        (a, b) =>
          Number(b.kind === "window") - Number(a.kind === "window") ||
          a.top - b.top ||
          (a.key < b.key ? -1 : 1),
      );
      return Object.freeze({ date, blocks: Object.freeze(blocks) });
    }),
  );
}

// DEV-001 hosted E2E r116 R8: the quarter-hour row the grid opens at (the
// grid's own scroll container starts there, through the CSS initial scroll
// target, no script): one hour before the earliest entry part of the week
// (its working hours, a Hold or a Booking), or 08:00 when the week has none.
// The rows are those of the grid's zone, as the parts themselves.
export const DEFAULT_START_ROW = 32;
export function initialRowOf(days: readonly GridDay[]): number {
  const tops = days.flatMap((day) => day.blocks.map((block) => block.top));
  if (tops.length === 0) {
    return DEFAULT_START_ROW;
  }
  return Math.min(Math.max(Math.min(...tops) - 4, 0), QUARTERS_PER_DAY - 1);
}

// The quarter-hour row of an instant inside a local date of the zone (UTC by
// default), or null outside it.
export function quarterOf(
  date: string,
  epoch: number,
  zone: string = "UTC",
): number | null {
  const dayStart = zonedDayStart(date, zone);
  const dayEnd = zonedDayStart(nextDate(date), zone);
  const wall = zonedWallOf(epoch, zone);
  if (
    dayStart === null ||
    dayEnd === null ||
    wall === null ||
    epoch < dayStart ||
    epoch >= dayEnd
  ) {
    return null;
  }
  return Math.min(
    Math.max(
      Math.floor((wall - Date.parse(`${date}T00:00:00Z`)) / QUARTER_MS),
      0,
    ),
    QUARTERS_PER_DAY - 1,
  );
}
