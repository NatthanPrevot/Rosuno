"use client";

// The design's month calendar and day column (DEV-001 pass 10; PASS3 N-C12,
// C-PROF-1 and C-PROF-2; Profile.dc.html 135-175: `.m4-pcal`, `.cal` and
// `.slotcol`).
//
// Presentation only, over instants the caller's server read answered: the
// Review page's open start times (request_slot_starts) or the profile's open
// windows (public_attorney_profile.upcoming_windows). The instants are
// grouped by calendar day: on the server, and in the browser's first render,
// by the UTC day with "Times in UTC" (so hydration always matches); after
// hydration, by the viewer's own day in the viewer's own zone. Nothing is
// stored, sent or decided here: the server checks every submitted value
// again, and a start time is still the database's own instant.
//
// It stays a plain form. Each date with times is a radio (its dates are only
// a view of the column: on the Review page they belong to no form, so the
// submitted fields are exactly what they were). Without script the chosen
// date's column is shown by CSS alone (`:has()`; without it every date's
// column is shown); with script only the chosen one is shown (the others
// stay in the document, hidden), and the months page with the design's
// arrows. Choosing a date never submits the
// enclosing choice form.

import { useEffect, useState, type ChangeEvent, type ReactNode } from "react";

import { zoneAbbreviation } from "./local-time.tsx";

export type CalendarInstant = { readonly start: string; readonly end: string };

type Day = {
  readonly key: string;
  readonly year: number;
  readonly month: number;
  readonly date: number;
  readonly items: CalendarInstant[];
};

type Month = {
  readonly key: string;
  readonly year: number;
  readonly month: number;
  readonly days: Map<number, Day>;
};

const WEEKDAYS = Object.freeze(["S", "M", "T", "W", "T", "F", "S"]);

// 0, 1, ... count - 1.
const range = (count: number): number[] => [...Array(count).keys()];

const DAY_KEY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

// The calendar day ("YYYY-MM-DD") of an instant in a zone (the viewer's own
// when none is given), or null.
function dayKeyOf(at: string, timeZone: string | undefined): string | null {
  const instant = new Date(at);
  if (Number.isNaN(instant.getTime())) {
    return null;
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  const key = `${part("year")}-${part("month")}-${part("day")}`;
  return DAY_KEY.test(key) ? key : null;
}

// The days that hold instants, in the read's own order, and their months.
function calendarOf(
  items: readonly CalendarInstant[],
  timeZone: string | undefined,
): { readonly days: readonly Day[]; readonly months: readonly Month[] } {
  const days: Day[] = [];
  const months: Month[] = [];
  for (const item of items) {
    const key = dayKeyOf(item.start, timeZone);
    const match = key === null ? null : DAY_KEY.exec(key);
    if (key === null || match === null) {
      continue;
    }
    let day = days.find((entry) => entry.key === key);
    if (day === undefined) {
      day = {
        key,
        year: Number(match[1]),
        month: Number(match[2]),
        date: Number(match[3]),
        items: [],
      };
      days.push(day);
      const monthKey = key.slice(0, 7);
      let month = months.find((entry) => entry.key === monthKey);
      if (month === undefined) {
        month = {
          key: monthKey,
          year: day.year,
          month: day.month,
          days: new Map(),
        };
        months.push(month);
      }
      month.days.set(day.date, day);
    }
    day.items.push(item);
  }
  return { days, months };
}

// Calendar arithmetic on the civil date alone (UTC is only the carrier).
const civil = (year: number, month: number, date: number) =>
  new Date(Date.UTC(year, month - 1, date));

const MONTH_TITLE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
const DAY_TITLE = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "short",
  day: "numeric",
});

function dayTitleOf(day: Day): string {
  return DAY_TITLE.format(civil(day.year, day.month, day.date));
}

// A calendar date's own title ("Thursday, Dec 3"), or null when the value is
// not a calendar date.
export function calendarDayTitle(key: string): string | null {
  const match = DAY_KEY.exec(key);
  return match === null
    ? null
    : DAY_TITLE.format(
        civil(Number(match[1]), Number(match[2]), Number(match[3])),
      );
}

// A clock time in the zone, without the zone's name (the panel names it
// once); inside a repeated daylight-saving hour the times of one day that
// would read alike carry their offset (design SD-4).
function clockTextsOf(
  instants: readonly string[],
  timeZone: string | undefined,
): readonly string[] {
  const text = (at: string, offset: boolean) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      ...(offset ? { timeZoneName: "shortOffset" as const } : {}),
    }).format(new Date(at));
  const plain = instants.map((at) => text(at, false));
  return plain.map((label, index) =>
    plain.indexOf(label) !== plain.lastIndexOf(label)
      ? text(instants[index], true)
      : label,
  );
}

function ArrowIcon({ back }: { readonly back: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

// The grouping zone: UTC on the server and the first render, then the
// viewer's own (undefined) once the browser can name it.
function useViewerZone(): {
  readonly zone: string | undefined;
  readonly label: string;
  readonly enhanced: boolean;
} {
  const [state, setState] = useState<{
    readonly zone: string | undefined;
    readonly label: string;
    readonly enhanced: boolean;
  }>({ zone: "UTC", label: "UTC", enhanced: false });
  useEffect(() => {
    try {
      const label = zoneAbbreviation() ?? "UTC";
      setState({ zone: undefined, label, enhanced: true });
    } catch {
      // The UTC grouping stays.
    }
  }, []);
  return state;
}

type PickerProps = {
  // The heading beside the zone label ("Date and time").
  readonly heading: ReactNode;
  readonly instants: readonly CalendarInstant[];
  // The date chosen first: the caller's own choice, if it holds instants.
  readonly preferredDay: (days: readonly Day[]) => string | null;
  // The dates' radio name, and the form they belong to: the form's id, or
  // null for the enclosing form (then the date is submitted).
  readonly dayName: string;
  readonly dayForm: string | null;
  // What the day column shows for one date.
  readonly column: (
    day: Day,
    zone: string | undefined,
    title: string,
  ) => ReactNode;
  // What the day column says while no date is chosen.
  readonly needDay: ReactNode;
};

function MonthDayPicker({
  heading,
  instants,
  preferredDay,
  dayName,
  dayForm,
  column,
  needDay,
}: PickerProps) {
  const { zone, label, enhanced } = useViewerZone();
  const { days, months } = calendarOf(instants, zone);
  const [chosen, setChosen] = useState<string | null>(null);
  const [shownMonth, setShownMonth] = useState<string | null>(null);
  const selected =
    chosen !== null && days.some((day) => day.key === chosen)
      ? chosen
      : preferredDay(days);
  const selectedMonth = selected === null ? null : selected.slice(0, 7);
  const monthIndex = Math.max(
    0,
    months.findIndex(
      (month) =>
        month.key ===
        (shownMonth !== null && months.some((m) => m.key === shownMonth)
          ? shownMonth
          : selectedMonth),
    ),
  );
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    // A date that belongs to no form only changes the view: never the
    // enclosing choice form's automatic submission.
    if (dayForm !== null) {
      event.stopPropagation();
    }
    setChosen(event.currentTarget.value);
    setShownMonth(null);
  };
  // With script, the months and day columns not shown stay in the document,
  // hidden, so a date or start chosen in them is still the form's value.
  return (
    <div className="rz-slotcal-wrap">
      <div className="row between l-mt20-g10">
        <p className="sm l-fw600">{heading}</p>
        <span className="xs subtle row rz-slotcal-zone">
          <ClockIcon />
          <span suppressHydrationWarning>{`Times in ${label}`}</span>
        </span>
      </div>
      <div className="m4-pcal rz-slotcal l-dgrid-colsauto-mm0-1fr-g16-mt10">
        <div role="radiogroup" aria-label="Dates with open times">
          {months.map((month, index) => {
            const first = civil(month.year, month.month, 1);
            const length = civil(month.year, month.month + 1, 0).getUTCDate();
            const lead = first.getUTCDay();
            return (
              <div
                className="rz-slotcal-month"
                key={month.key}
                hidden={enhanced && index !== monthIndex}
              >
                <div className="row between l-mb6">
                  <span className="sm l-fw600">
                    {MONTH_TITLE.format(first)}
                  </span>
                  {enhanced && months.length > 1 ? (
                    <span className="row rz-slotcal-arrows">
                      <button
                        type="button"
                        className="xbtn"
                        aria-label="Previous month"
                        aria-disabled={monthIndex === 0}
                        onClick={() => {
                          if (monthIndex > 0) {
                            setShownMonth(months[monthIndex - 1].key);
                          }
                        }}
                      >
                        <ArrowIcon back />
                      </button>
                      <button
                        type="button"
                        className="xbtn"
                        aria-label="Next month"
                        aria-disabled={monthIndex === months.length - 1}
                        onClick={() => {
                          if (monthIndex < months.length - 1) {
                            setShownMonth(months[monthIndex + 1].key);
                          }
                        }}
                      >
                        <ArrowIcon back={false} />
                      </button>
                    </span>
                  ) : null}
                </div>
                <div className="cal cmp">
                  {WEEKDAYS.map((weekday, index) => (
                    <span className="wd" aria-hidden="true" key={index}>
                      {weekday}
                    </span>
                  ))}
                  {range(lead).map((index) => (
                    <span aria-hidden="true" key={`lead-${index}`} />
                  ))}
                  {range(length).map((index) => {
                    const date = index + 1;
                    const day = month.days.get(date);
                    if (day === undefined) {
                      return (
                        <span className="d" aria-hidden="true" key={date}>
                          {date}
                        </span>
                      );
                    }
                    const position = days.indexOf(day);
                    return (
                      <label className="d av" key={date}>
                        <input
                          className="sr-only"
                          type="radio"
                          name={dayName}
                          value={day.key}
                          form={dayForm ?? undefined}
                          data-day={position}
                          aria-label={`Open times, ${dayTitleOf(day)}`}
                          checked={selected === day.key}
                          onChange={choose}
                        />
                        {date}
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="stack l-minw0-bl1-solid-line-pl14 rz-slotcal-col">
          {selected === null || !enhanced ? (
            <div className="rz-slotcal-need">
              <p className="xs l-fw600-cink-2-lh30-mb4">Open times</p>
              <p className="xs subtle">{needDay}</p>
            </div>
          ) : null}
          {days.map((day, position) => (
            <div
              className="rz-slotday"
              data-day={position}
              key={day.key}
              hidden={enhanced && day.key !== selected}
            >
              <p className="xs l-fw600-cink-2-lh30-mb4">{dayTitleOf(day)}</p>
              {column(day, zone, dayTitleOf(day))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// The Review page's start times (the field "slot", exactly as before), one
// radio per start of the chosen date.
export function SlotCalendar({
  slots,
  selected,
  initialDay,
  dayForm,
  heading,
}: {
  readonly slots: readonly CalendarInstant[];
  // The start already chosen (the page's checked value), if any.
  readonly selected: string | null;
  // The date asked for (the profile's choice), if it holds starts.
  readonly initialDay: string | null;
  // An id that names no form: the dates are submitted with nothing.
  readonly dayForm: string;
  readonly heading: ReactNode;
}) {
  return (
    <MonthDayPicker
      heading={heading}
      instants={slots}
      preferredDay={(days) =>
        days.find((day) => day.items.some((item) => item.start === selected))
          ?.key ??
        days.find((day) => day.key === initialDay)?.key ??
        days[0]?.key ??
        null
      }
      dayName="slot-day"
      dayForm={dayForm}
      needDay="Choose a highlighted date."
      column={(day, zone, title) => {
        const labels = clockTextsOf(
          day.items.map((item) => item.start),
          zone,
        );
        return (
          <div
            className="slotcol"
            role="radiogroup"
            aria-label={`Open times, ${title}`}
          >
            {day.items.map((item, index) => (
              <label className="slot" key={item.start}>
                <input
                  className="sr-only"
                  type="radio"
                  name="slot"
                  value={item.start}
                  required
                  defaultChecked={selected === item.start}
                />
                <time dateTime={item.start} suppressHydrationWarning>
                  {labels[index]}
                </time>
              </label>
            ))}
          </div>
        );
      }}
    />
  );
}

// The profile's optional date (the field "day"): the dates holding the
// attorney's open windows, the chosen date's windows shown as hours; the
// exact time is chosen on the Review page.
export function WindowCalendar({
  windows,
  heading,
}: {
  readonly windows: readonly CalendarInstant[];
  readonly heading: ReactNode;
}) {
  return (
    <MonthDayPicker
      heading={heading}
      instants={windows}
      preferredDay={() => null}
      dayName="day"
      dayForm={null}
      needDay="Optional: choose a highlighted date. You choose the exact time when you review your request."
      column={(day, zone) => {
        const starts = clockTextsOf(
          day.items.map((item) => item.start),
          zone,
        );
        const ends = clockTextsOf(
          day.items.map((item) => item.end),
          zone,
        );
        return (
          <>
            <ul className="stack rz-slotcal-hours">
              {day.items.map((item, index) => (
                <li className="sm" key={item.start}>
                  <span suppressHydrationWarning>
                    {`${starts[index]} to ${ends[index]}`}
                  </span>
                </li>
              ))}
            </ul>
            <p className="xs subtle l-mt8">
              You choose the exact time when you review your request.
            </p>
          </>
        );
      }}
    />
  );
}
