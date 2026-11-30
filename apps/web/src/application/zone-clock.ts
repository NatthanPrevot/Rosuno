// Wall-clock arithmetic in an IANA time zone (DEV-001 pass 11; PASS3 N-A3,
// the attorney calendar laid out in the zone the schedule is shown in).
//
// Pure and dependency-free (the browser's "now" line uses it too): only the
// platform's Intl time zone data. Display only: every instant comes from the
// database and nothing here decides a window or a deadline.

const DAY_MS = 86400000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function usableZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function usableDate(date: string): boolean {
  if (!DATE.test(date)) {
    return false;
  }
  const at = Date.parse(`${date}T00:00:00Z`);
  return (
    Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date
  );
}

// The local wall-clock time of an instant in a zone, as epoch milliseconds
// read as if the wall clock were UTC (whole seconds); null when the zone is
// unusable.
export function wallClockOf(instant: number, zone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(instant));
    const part = (type: string) =>
      Number(parts.find((entry) => entry.type === type)?.value);
    const value = Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute"),
      part("second"),
    );
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// The wall clock of an instant in a zone with its milliseconds kept (in UTC
// it is the instant itself); null when unusable.
export function zonedWallOf(instant: number, zone: string): number | null {
  if (!Number.isFinite(instant)) {
    return null;
  }
  const whole = wallClockOf(instant, zone);
  return whole === null ? null : whole + (((instant % 1000) + 1000) % 1000);
}

// The local date (YYYY-MM-DD) of an instant in a zone, or null.
export function zonedDateOf(instant: number, zone: string): string | null {
  const wall = zonedWallOf(instant, zone);
  return wall === null ? null : new Date(wall).toISOString().slice(0, 10);
}

// The first instant of a local date in a zone: its midnight, or after a
// daylight-saving gap at midnight the first instant the date has; null when
// the date or the zone is unusable.
export function zonedDayStart(date: string, zone: string): number | null {
  if (!usableDate(date) || !usableZone(zone)) {
    return null;
  }
  const local = Date.parse(`${date}T00:00:00Z`);
  let instant = local;
  for (let step = 0; step < 3; step += 1) {
    const wall = zonedWallOf(instant, zone);
    if (wall === null) {
      return null;
    }
    instant = local - (wall - instant);
  }
  while (zonedDateOf(instant, zone) !== date && instant < local + DAY_MS) {
    instant += 15 * 60000;
  }
  while (zonedDateOf(instant - 60000, zone) === date) {
    instant -= 60000;
  }
  return instant;
}

// The zone's short name at an instant ("PST", "CET"; the GMT offset when the
// zone has no short name, "GMT+5"); the zone itself when Intl cannot name it.
export function zoneShortName(zone: string, instant: number): string {
  const name = (option: "short" | "shortOffset") => {
    try {
      return (
        new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          timeZoneName: option,
        })
          .formatToParts(new Date(instant))
          .find((part) => part.type === "timeZoneName")?.value ?? null
      );
    } catch {
      return null;
    }
  };
  const short = name("short");
  if (short !== null && !/^GMT[+-]/.test(short)) {
    return short;
  }
  return name("shortOffset") ?? zone;
}

// An instant's wall-clock time (HH:MM, 24-hour) in a zone; empty when the
// zone or the instant is unusable.
export function zonedClockText(instant: string, zone: string): string {
  try {
    const at = new Date(instant);
    if (Number.isNaN(at.getTime())) {
      return "";
    }
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
  } catch {
    return "";
  }
}
