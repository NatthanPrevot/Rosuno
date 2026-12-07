// The availability draft laid over the attorney's own schedule (DEV-001
// release 6 staging fixes, P4, F12: nothing in the editor applies at once;
// the calendar, the weekly hours and the dates list show the draft until it
// is published as one set or discarded).
//
// Pure and dependency-free beyond the platform's Intl time zone data. Display
// only: the database decides every operation when the set is published, and
// nothing here is sent. The overlay follows the publish set's own order and
// the database's own expansion of a rule (a weekly rule on its weekday from
// its first date, through its last date when it has one; a date's own rule on
// that date; each local time in the rule's own time zone).

import type {
  BlackoutView,
  CalendarEntry,
  PublishOperation,
  RuleView,
} from "../application/attorney-schedule.ts";
import { zonedWallOf } from "../application/zone-clock.ts";

// A draft rule's or time off's id: never a database id (no removal form is
// offered for it; discarding the draft removes it).
export const DRAFT_ID_PREFIX = "draft-";

export function isDraftId(id: string): boolean {
  return id.startsWith(DRAFT_ID_PREFIX);
}

export type ScheduleBase = {
  readonly rules: readonly RuleView[];
  readonly blackouts: readonly BlackoutView[];
  readonly entries: readonly CalendarEntry[] | null;
};

export type DraftedSchedule = ScheduleBase & {
  // The rules that are a date's own hours (every other window is weekly).
  readonly oneTime: ReadonlySet<string>;
  // Whether any operation changed what is shown.
  readonly drafted: boolean;
};

const DAY_MS = 86400000;
const TIME = /^(\d{2}):(\d{2})(?::\d{2})?$/;

function minutesOfTime(value: string): number | null {
  const match = TIME.exec(value);
  if (match === null) {
    return null;
  }
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= 1440 && Number(match[2]) < 60 ? minutes : null;
}

export function nextDate(date: string, days = 1): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

// The ISO weekday of a date (1 Monday … 7 Sunday).
export function weekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

// The instant of a local date and time (minutes from its midnight; 1440 is
// the next midnight) in a zone, or null when that local time occurs never (a
// daylight-saving gap) or twice (an overlap): the database's own reading
// (scheduling_local_instant), whose window is then not offered that date.
export function zonedInstantOf(
  date: string,
  minutes: number,
  zone: string,
): number | null {
  const local = Date.parse(`${date}T00:00:00Z`) + minutes * 60000;
  if (!Number.isFinite(local)) {
    return null;
  }
  const offsetAt = (instant: number): number | null => {
    const wall = zonedWallOf(instant, zone);
    return wall === null ? null : wall - instant;
  };
  const before = offsetAt(local - DAY_MS);
  const after = offsetAt(local + DAY_MS);
  if (before === null || after === null) {
    return null;
  }
  const first = local - before;
  const second = local - after;
  const firstOk = zonedWallOf(first, zone) === local;
  const secondOk = zonedWallOf(second, zone) === local;
  if (firstOk && secondOk) {
    return first === second ? first : null;
  }
  return firstOk ? first : secondOk ? second : null;
}

function iso(instant: number): string {
  return new Date(instant).toISOString();
}

// The windows of an added rule on the local dates from..through of its own
// zone.
function windowsOf(
  op: Extract<PublishOperation, { op: "add_rule" }>,
  id: string,
  from: string,
  through: string,
): CalendarEntry[] {
  const start = minutesOfTime(op.local_start_time);
  const end = minutesOfTime(op.local_end_time);
  if (start === null || end === null || start >= end) {
    return [];
  }
  const entries: CalendarEntry[] = [];
  for (let date = from; date <= through; date = nextDate(date)) {
    const applies =
      op.rule_kind === "one_time"
        ? op.specific_date === date
        : op.weekday === weekdayOf(date) &&
          op.effective_from !== null &&
          date >= op.effective_from &&
          (op.effective_until === null || date <= op.effective_until);
    if (!applies) {
      continue;
    }
    const s = zonedInstantOf(date, start, op.timezone_name);
    const e = zonedInstantOf(date, end, op.timezone_name);
    if (s !== null && e !== null && s < e) {
      entries.push(
        Object.freeze({
          kind: "window",
          id,
          startsAt: iso(s),
          endsAt: iso(e),
          timezone: op.timezone_name,
          localDate: date,
          state: "draft",
        }),
      );
    }
  }
  return entries;
}

// The local dates the shown entries cover, in the zone of each added rule:
// from the day before the first entry's date to the day after the last.
function coveredDates(
  dates: readonly string[],
): readonly [string, string] | null {
  if (dates.length === 0) {
    return null;
  }
  const sorted = [...dates].sort();
  return [nextDate(sorted[0], -1), nextDate(sorted[sorted.length - 1], 1)];
}

// The schedule as it would be after the draft's operations, in order.
export function draftedScheduleOf(
  base: ScheduleBase,
  operations: readonly PublishOperation[],
  dates: readonly string[],
): DraftedSchedule {
  let rules: RuleView[] = [...base.rules];
  let blackouts: BlackoutView[] = [...base.blackouts];
  let entries: CalendarEntry[] | null =
    base.entries === null ? null : [...base.entries];
  const range = coveredDates(dates);
  operations.forEach((op, index) => {
    switch (op.op) {
      case "add_rule": {
        const id = `${DRAFT_ID_PREFIX}rule-${index}`;
        rules.push(
          Object.freeze({
            id,
            kind: op.rule_kind,
            timezone: op.timezone_name,
            weekday: op.rule_kind === "recurring" ? op.weekday : null,
            date: op.rule_kind === "one_time" ? op.specific_date : null,
            startTime: op.local_start_time,
            endTime: op.local_end_time,
            effectiveFrom: op.effective_from,
            effectiveUntil: op.effective_until,
          }),
        );
        if (entries !== null && range !== null) {
          entries.push(...windowsOf(op, id, range[0], range[1]));
        }
        break;
      }
      case "end_rule":
        rules = rules.filter((rule) => rule.id !== op.rule_id);
        entries =
          entries?.filter(
            (entry) => !(entry.kind === "window" && entry.id === op.rule_id),
          ) ?? null;
        break;
      case "add_blackout": {
        const id = `${DRAFT_ID_PREFIX}off-${index}`;
        const s = Date.parse(op.starts_at);
        const e = Date.parse(op.ends_at);
        if (!(Number.isFinite(s) && Number.isFinite(e) && s < e)) {
          break;
        }
        blackouts.push(
          Object.freeze({
            id,
            startsAt: iso(s),
            endsAt: iso(e),
            removable: false,
          }),
        );
        entries?.push(
          Object.freeze({
            kind: "blackout",
            id,
            startsAt: iso(s),
            endsAt: iso(e),
            timezone: null,
            localDate: null,
            state: "draft",
          }),
        );
        break;
      }
      case "remove_blackout":
        blackouts = blackouts.filter((item) => item.id !== op.blackout_id);
        entries =
          entries?.filter(
            (entry) =>
              !(entry.kind === "blackout" && entry.id === op.blackout_id),
          ) ?? null;
        break;
      default:
        // The time zone the hours are kept in: the rules themselves carry
        // their zone (moving them is a set of end_rule and add_rule).
        break;
    }
  });
  return Object.freeze({
    rules: Object.freeze(rules),
    blackouts: Object.freeze(blackouts),
    entries: entries === null ? null : Object.freeze(entries),
    oneTime: new Set(
      rules.filter((rule) => rule.kind === "one_time").map((rule) => rule.id),
    ),
    drafted: operations.length > 0,
  });
}
