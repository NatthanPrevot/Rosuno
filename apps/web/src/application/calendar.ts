// Add to Calendar (DEV-001): the calendar entry of one scheduled consultation,
// as an iCalendar file (RFC 5545) and as a Google Calendar link.
//
// Pure and provider-neutral: it formats only what the consultation page
// already shows its own participant (the booked start and end, the
// attorney's public name for the client, the page's own address), reads no
// request value and stores nothing. The entry carries no legal-matter
// content, message or other participant's name. Times are UTC instants, so
// each calendar shows them in its owner's own zone; the file's reminder
// fires 15 minutes before the start.

const MAX_SPAN_MS = 24 * 3_600_000;

export type CalendarEntry = {
  readonly id: string;
  readonly start: string;
  readonly end: string;
  readonly title: string;
  readonly description: string;
  // The page where the participant joins; an absolute https or http address.
  readonly url: string;
};

const BASIC =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function instantOf(value: string): number | null {
  if (!BASIC.test(value)) {
    return null;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

// 20261209T143000Z
export function basicUtc(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

// Text values escape backslash, semicolon, comma and line breaks.
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

// Content lines are at most 75 octets: longer ones continue on the next line
// after a space. Splits between characters, never inside one.
function fold(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const character of line) {
    const bytes = new TextEncoder().encode(character).length;
    const limit = out.length === 0 ? 75 : 74;
    if (size + bytes > limit) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += character;
    size += bytes;
  }
  out.push(current);
  return out.map((part, index) => (index === 0 ? part : ` ${part}`));
}

// The checked entry: a UUID-like id, a start before its end at most a day
// later, an http(s) address; null otherwise.
export function checkedEntry(
  entry: CalendarEntry,
): { readonly start: number; readonly end: number } | null {
  const start = instantOf(entry.start);
  const end = instantOf(entry.end);
  if (
    start === null ||
    end === null ||
    end <= start ||
    end - start > MAX_SPAN_MS ||
    !/^[0-9a-f-]{8,64}$/i.test(entry.id) ||
    !/^https?:\/\/[^\s]+$/.test(entry.url) ||
    entry.title.trim() === "" ||
    entry.title.length > 200 ||
    entry.description.length > 1000
  ) {
    return null;
  }
  return { start, end };
}

export function calendarFileOf(
  entry: CalendarEntry,
  now: number,
): string | null {
  const span = checkedEntry(entry);
  if (span === null) {
    return null;
  }
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rosuno//Consultation//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:consultation-${entry.id}@rosuno`,
    `DTSTAMP:${basicUtc(now)}`,
    `DTSTART:${basicUtc(span.start)}`,
    `DTEND:${basicUtc(span.end)}`,
    `SUMMARY:${escapeText(entry.title)}`,
    `DESCRIPTION:${escapeText(`${entry.description}\n${entry.url}`.trim())}`,
    `URL:${entry.url}`,
    "STATUS:CONFIRMED",
    "TRANSP:OPAQUE",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Your Rosuno consultation starts soon",
    "TRIGGER:-PT15M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.flatMap(fold).join("\r\n")}\r\n`;
}

export function googleCalendarUrlOf(entry: CalendarEntry): string | null {
  const span = checkedEntry(entry);
  if (span === null) {
    return null;
  }
  const query = new URLSearchParams({
    action: "TEMPLATE",
    text: entry.title,
    dates: `${basicUtc(span.start)}/${basicUtc(span.end)}`,
    details: `${entry.description}\n${entry.url}`.trim(),
  });
  return `https://calendar.google.com/calendar/render?${query.toString()}`;
}
