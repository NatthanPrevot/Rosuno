"use client";

// The staff dashboard's "Next 14 days" (DEV-001 pass 6, PASS6-SPEC §3.5; the
// owner's UI/UX design, Staff.dc.html, the Dashboard ribbon): one column per
// day with its count, up to three pips (confirmed consultations, then
// requests awaiting a response with a held time), the weekday and the date,
// a legend with the totals and, on a phone, a 7/14 days toggle. The same
// figures are in a visually hidden table for assistive technology, and every
// count is written out, so colour is never the only signal.
//
// The server's render and the browser's first render bucket the days in UTC,
// so hydration always matches; after mount the browser buckets them again in
// its own time zone (the LocalTime pattern). Display only, from the rows the
// server read: nothing is stored or sent, and no inline style is written
// (heights come from the design's classes; the CSP refuses inline styles).

import { useEffect, useState } from "react";

export type RibbonItem = {
  readonly kind: "consultation" | "request";
  readonly startsAt: string;
};

export type RibbonDay = {
  // The calendar date in the time zone, YYYY-MM-DD.
  readonly key: string;
  readonly weekday: string;
  readonly date: number;
  readonly label: string;
  readonly weekend: boolean;
  readonly confirmed: number;
  readonly awaiting: number;
};

const WEEKDAYS = Object.freeze([
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
]);
const MONTHS = Object.freeze([
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]);
const PIPS = 3;

// The calendar date of an instant in a time zone, YYYY-MM-DD.
function dayKeyOf(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}

// The days from today (in the time zone) on, each with its counts: a
// consultation is confirmed, a request is awaiting a response. Items before
// today or after the last day are not counted.
export function bucketDays(
  items: readonly RibbonItem[],
  now: number,
  timeZone: string,
  days: number,
): readonly RibbonDay[] {
  const [year, month, date] = dayKeyOf(now, timeZone).split("-").map(Number);
  const list = Array.from({ length: days }, (_, index) => {
    // Calendar arithmetic on the date itself, independent of the zone's
    // daylight-saving changes.
    const day = new Date(Date.UTC(year, month - 1, date + index));
    const weekday = day.getUTCDay();
    return {
      key: day.toISOString().slice(0, 10),
      weekday: WEEKDAYS[weekday],
      date: day.getUTCDate(),
      label: `${WEEKDAYS[weekday]} ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}`,
      weekend: weekday === 0 || weekday === 6,
      confirmed: 0,
      awaiting: 0,
    };
  });
  const index = new Map(list.map((day, at) => [day.key, at]));
  for (const item of items) {
    const at = Date.parse(item.startsAt);
    if (!Number.isFinite(at)) {
      continue;
    }
    const found = index.get(dayKeyOf(at, timeZone));
    if (found === undefined) {
      continue;
    }
    if (item.kind === "consultation") {
      list[found].confirmed += 1;
    } else {
      list[found].awaiting += 1;
    }
  }
  return Object.freeze(list.map((day) => Object.freeze(day)));
}

// The browser's own time zone after mount (UTC before, as on the server).
function useViewerZone(): string {
  const [timeZone, setTimeZone] = useState("UTC");
  useEffect(() => {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof zone === "string" && zone.length > 0) {
        setTimeZone(zone);
      }
    } catch {
      // UTC stays.
    }
  }, []);
  return timeZone;
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export function ScheduleRibbon({
  items,
  now,
  note,
}: {
  readonly items: readonly RibbonItem[];
  // The server's clock reading at render (an instant).
  readonly now: string;
  // A short note for the legend (for example, that the row cap was reached).
  readonly note?: string;
}) {
  const timeZone = useViewerZone();
  const [all, setAll] = useState(false);
  const days = bucketDays(items, Date.parse(now), timeZone, 14);
  const confirmed = days.reduce((sum, day) => sum + day.confirmed, 0);
  const awaiting = days.reduce((sum, day) => sum + day.awaiting, 0);
  return (
    <>
      <div
        className={all ? "st-rib all14" : "st-rib"}
        role="img"
        aria-label={`Next 14 days: ${plural(confirmed, "confirmed consultation", "confirmed consultations")} and ${plural(awaiting, "request", "requests")} awaiting a response`}
      >
        {days.map((day, at) => {
          const count = day.confirmed + day.awaiting;
          const held = Math.min(day.confirmed, PIPS);
          const pips = [
            ...Array.from({ length: held }, () => "st-pip c"),
            ...Array.from(
              { length: Math.min(day.awaiting, PIPS - held) },
              () => "st-pip h",
            ),
          ];
          const classes = [
            "st-day",
            at === 0 ? "today" : null,
            day.weekend ? "wk" : null,
            at >= 7 ? "w2" : null,
          ]
            .filter((name) => name !== null)
            .join(" ");
          return (
            <div
              key={day.key}
              className={classes}
              title={`${day.label}: ${day.confirmed} confirmed, ${day.awaiting} awaiting response`}
            >
              <span className={count === 0 ? "st-dc num z" : "st-dc num"}>
                {count}
              </span>
              <span className="st-stack">
                {pips.map((name, pip) => (
                  <span key={pip} className={name}></span>
                ))}
              </span>
              <span className="st-wd">{day.weekday}</span>
              <span className="st-dn num">{day.date}</span>
            </div>
          );
        })}
      </div>
      {/* Hosted E2E r116 R7: a table is never narrower than its cells (its
          own 1 px width and clipping do not apply), so the visually hidden
          table sits in a visually hidden block that clips it; on its own it
          widened the dashboard to 468 px on a phone. */}
      <div className="st-sr">
        <table>
          <caption>
            Confirmed consultations and requests awaiting a response, by day
          </caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Confirmed</th>
              <th scope="col">Awaiting response</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.key}>
                <th scope="row">{day.label}</th>
                <td>{day.confirmed}</td>
                <td>{day.awaiting}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="st-legend">
        <span>
          <i className="st-lg-c" aria-hidden="true"></i>Confirmed ·{" "}
          <b className="num">{confirmed}</b>
        </span>
        <span>
          <i className="st-lg-h" aria-hidden="true"></i>Awaiting response ·{" "}
          <b className="num">{awaiting}</b>
        </span>
        <span className="grow"></span>
        {note === undefined ? null : <span>{note}</span>}
        <button
          type="button"
          className="st-link st-cal14"
          aria-pressed={all}
          onClick={() => setAll((value) => !value)}
        >
          {all ? "Show 7 days" : "Show 14 days"}
        </button>
      </div>
    </>
  );
}

// "2 later today · 1 tomorrow" for the consultations starting from now, in
// the viewer's zone after mount (UTC before).
export function upcomingNoteOf(
  starts: readonly string[],
  now: number,
  timeZone: string,
): string {
  const [today, tomorrow] = bucketDays(
    starts.map((startsAt) => ({ kind: "consultation", startsAt })),
    now,
    timeZone,
    2,
  );
  if (today.confirmed === 0 && tomorrow.confirmed === 0) {
    return "None in the next two days";
  }
  return `${today.confirmed} later today · ${tomorrow.confirmed} tomorrow`;
}

export function UpcomingNote({
  starts,
  now,
}: {
  readonly starts: readonly string[];
  readonly now: string;
}) {
  const timeZone = useViewerZone();
  return <>{upcomingNoteOf(starts, Date.parse(now), timeZone)}</>;
}
