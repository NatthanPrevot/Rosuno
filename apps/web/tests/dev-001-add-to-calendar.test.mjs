// DEV-001: Add to Calendar. The file follows RFC 5545 (CRLF lines of at most
// 75 octets, escaped text, UTC instants), carries nothing but the booked
// time, the page address and the attorney's public name, and refuses a
// malformed entry.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  basicUtc,
  calendarFileOf,
  googleCalendarUrlOf,
} from "../src/application/calendar.ts";

const entry = {
  id: "0b1c2d3e-aaaa-4bbb-8ccc-123456789abc",
  start: "2026-12-09T14:30:00+00:00",
  end: "2026-12-09T15:00:00Z",
  title: "Rosuno consultation with Mia Alvarez",
  description: "Join a few minutes before; bring questions, not secrets.",
  url: "https://rosuno.example/client/consultations/0b1c2d3e-aaaa-4bbb-8ccc-123456789abc",
};

test("CAL-1. the file is a valid, folded, escaped VEVENT in UTC", () => {
  const file = calendarFileOf(entry, Date.parse("2026-12-01T00:00:00Z"));
  assert.ok(file.endsWith("\r\n"));
  assert.ok(!/[^\r]\n/.test(file));
  for (const line of file.split("\r\n")) {
    assert.ok(new TextEncoder().encode(line).length <= 75, line);
  }
  const unfolded = file.replace(/\r\n /g, "");
  assert.match(unfolded, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
  assert.match(unfolded, /DTSTART:20261209T143000Z\r\n/);
  assert.match(unfolded, /DTEND:20261209T150000Z\r\n/);
  assert.match(unfolded, /DTSTAMP:20261201T000000Z\r\n/);
  assert.match(
    unfolded,
    /UID:consultation-0b1c2d3e-aaaa-4bbb-8ccc-123456789abc@rosuno\r\n/,
  );
  assert.match(unfolded, /SUMMARY:Rosuno consultation with Mia Alvarez\r\n/);
  // Semicolons, commas and line breaks are escaped.
  assert.match(
    unfolded,
    /DESCRIPTION:Join a few minutes before\; bring questions\\, not secrets\.\\nhttps:/,
  );
  assert.match(unfolded, /TRIGGER:-PT15M/);
  assert.match(unfolded, /END:VCALENDAR\r\n$/);
});

test("CAL-2. a malformed entry produces nothing", () => {
  const now = 0;
  for (const bad of [
    { ...entry, start: "tomorrow" },
    { ...entry, end: entry.start },
    { ...entry, end: "2026-12-11T15:00:00Z" },
    { ...entry, id: "x" },
    { ...entry, url: "javascript:alert(1)" },
    { ...entry, title: "  " },
    { ...entry, description: "x".repeat(1001) },
  ]) {
    assert.equal(calendarFileOf(bad, now), null);
    assert.equal(googleCalendarUrlOf(bad), null);
  }
});

test("CAL-3. the Google link carries the same time and title", () => {
  const url = new URL(googleCalendarUrlOf(entry));
  assert.equal(
    url.origin + url.pathname,
    "https://calendar.google.com/calendar/render",
  );
  assert.equal(url.searchParams.get("action"), "TEMPLATE");
  assert.equal(
    url.searchParams.get("dates"),
    "20261209T143000Z/20261209T150000Z",
  );
  assert.equal(url.searchParams.get("text"), entry.title);
  assert.equal(
    basicUtc(Date.parse("2026-01-02T03:04:05.678Z")),
    "20260102T030405Z",
  );
});

test("CAL-4. the control is offered on both consultation pages only before the consultation starts or ends", () => {
  for (const file of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(source, /<AddToCalendar/);
    assert.match(source, /ended \|\|\s*record\.state === "live" \? null/);
  }
});
