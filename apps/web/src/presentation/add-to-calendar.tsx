"use client";

// Add to Calendar (DEV-001): downloads the consultation as an .ics file (Apple
// Calendar, Outlook and others) or opens it in Google Calendar. Everything is
// built in the browser from the entry the page passes (see
// application/calendar.ts); nothing is sent to the server. The page address
// in the entry is this site's own, taken from the browser's location.

import { useMemo } from "react";

import {
  calendarFileOf,
  googleCalendarUrlOf,
  type CalendarEntry,
} from "../application/calendar.ts";

type Props = {
  readonly id: string;
  readonly start: string;
  readonly end: string;
  readonly title: string;
  readonly description: string;
  // The page path where the participant joins (starts with "/").
  readonly path: string;
};

export function AddToCalendar({
  id,
  start,
  end,
  title,
  description,
  path,
}: Props) {
  const entry = useMemo<CalendarEntry | null>(
    () =>
      typeof window === "undefined"
        ? null
        : {
            id,
            start,
            end,
            title,
            description,
            url: window.location.origin + path,
          },
    [id, start, end, title, description, path],
  );
  const google = entry === null ? null : googleCalendarUrlOf(entry);

  function download() {
    if (entry === null) {
      return;
    }
    const file = calendarFileOf(entry, Date.now());
    if (file === null) {
      return;
    }
    const url = URL.createObjectURL(
      new Blob([file], { type: "text/calendar;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "rosuno-consultation.ics";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="row l-g8 rz-cal">
      <button type="button" className="btn btn-line btn-sm" onClick={download}>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
          <path d="M3.5 10h17M8 3v4M16 3v4M12 13v4M10 15h4" />
        </svg>
        <span>Add to calendar</span>
      </button>
      {google === null ? null : (
        <a
          className="btn btn-line btn-sm"
          href={google}
          target="_blank"
          rel="noopener noreferrer"
        >
          Google Calendar
        </a>
      )}
    </div>
  );
}
