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
