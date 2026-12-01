// Local date-and-time fields that still post UTC (DEV-001 release 4, pass
// 15a; HOSTED-UX-AUDIT X1: staff choose times in their own zone, the
// server keeps reading the exact UTC minute it always read).
//
// Presentation only. A datetime-local value ("2026-12-01T09:30") is the
// viewer's own wall-clock time; utcFieldOf turns it into the UTC
// "YYYY-MM-DDTHH:MM" value the existing forms post, and localFieldOf turns
// a stored instant back into the viewer's wall-clock value. Both use the
// runtime's own time zone (the browser's), and an unreadable value gives
// an empty string, so the server's own check then answers as for an empty
// field.

// DEV-001 release 4 (pass 15b): seconds are optional; a value with seconds
// posts them too (a stored time shown with its seconds is sent back
// unchanged).
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function two(value: number): string {
  return String(value).padStart(2, "0");
}

export function utcFieldOf(local: string): string {
  const match = LOCAL.exec(local.trim());
  if (match === null) {
    return "";
  }
  const [, y, mo, d, h, mi] = match.map(Number);
  const seconds = match[6] === undefined ? 0 : Number(match[6]);
  const at = new Date(y, mo - 1, d, h, mi, seconds, 0);
  if (
    seconds > 59 ||
    Number.isNaN(at.getTime()) ||
    at.getFullYear() !== y ||
    at.getMonth() !== mo - 1 ||
    at.getDate() !== d
  ) {
    return "";
  }
  return at.toISOString().slice(0, match[6] === undefined ? 16 : 19);
}

export function localFieldOf(instant: string, withSeconds = false): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) {
    return "";
  }
  const minute = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
  return withSeconds ? `${minute}:${two(at.getSeconds())}` : minute;
}

// DEV-001 release 5, pass 16c: a calendar day in the viewer's own zone as
// the exact UTC minute of one of its edges: the start of that day, or the
// start of the day after it (an end that excludes it, so the whole day is
// included). An unreadable day gives an empty string.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export type DayEdge = "start" | "end";

export function utcEdgeOf(day: string, edge: DayEdge): string {
  const match = DAY.exec(day.trim());
  if (match === null) {
    return "";
  }
  const [, y, mo, d] = match.map(Number);
  const check = new Date(y, mo - 1, d, 12, 0, 0, 0);
  if (
    Number.isNaN(check.getTime()) ||
    check.getFullYear() !== y ||
    check.getMonth() !== mo - 1 ||
    check.getDate() !== d
  ) {
    return "";
  }
  const at = new Date(y, mo - 1, d + (edge === "end" ? 1 : 0), 0, 0, 0, 0);
  return at.toISOString().slice(0, 16);
}

// The viewer's own calendar day a posted edge stands for: a UTC minute (the
// start of the day, or the start of the day after it for an end), or a
// whole UTC day as earlier links carry it. Anything else gives an empty
// string.
export function localDayOf(value: string, edge: DayEdge): string {
  if (DAY.test(value)) {
    return value;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return "";
  }
  const instant = Date.parse(`${value}:00.000Z`);
  if (Number.isNaN(instant)) {
    return "";
  }
  return localFieldOf(
    new Date(edge === "end" ? instant - 60_000 : instant).toISOString(),
  ).slice(0, 10);
}
