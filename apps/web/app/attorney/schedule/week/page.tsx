// The attorney's calendar (MVP-001 S11 pass 2B; MBS section 18.3
// "schedule").
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and the attorney's own calendar is shown from the existing calendar
// read: availability windows, time off, Holds for pending requests and
// Bookings. Read-only: the schedule is changed on the Availability & pricing
// page. Nothing of a client, a request or an Intake is shown. A view
// unavailable is logged with the route and outcome only.
//
// DEV-001 pass 7 (PASS6-SPEC §5, PASS3 N-A3; Attorney.dc.html week grid):
// the week as the design's time grid (a column per day, a row per quarter
// hour, the legend's colours), each entry placed by the fixed placement
// classes computed on the server (src/presentation/week-grid.ts), an entry
// crossing midnight continuing in the next column, and today's "now" line
// drawn in the browser; at 700 px and below the agenda stays.
//
// DEV-001 pass 11 (PASS3 N-A3 residual): laid out in the zone the attorney's
// schedule is shown in (the first active rule's zone, else UTC;
// resolveScheduleZone reads only the attorney's own rules, after the same
// admission). No zone is stored or invented.
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A4 and section 4.4 item 9;
// Attorney.dc.html 294-381 Calendar): the design's calendar: Today, ‹ ›,
// Day · Week · Month · Agenda, a Monday-to-Sunday week, local 12-hour times
// in the schedule's zone with its name, the legend, and open hours that open
// the Availability & pricing date editor for that date. The first hour
// label is no longer clipped (the grid opens just above its opening row).
// The page reads only its own query values, each checked strictly: the view
// (anything else is the week) and the date shown (a date within the span
// the calendar read answers; today for anything else).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  addDays,
  isoWeekdayOf,
  resolveScheduleCalendar,
  resolveScheduleZone,
  scheduleTodayOf,
} from "../../../../src/application/attorney-schedule.ts";
import { resolveScheduleWeek } from "../../../../src/application/participant-workspaces.ts";
import { isDate } from "../../../../src/application/professional-records.ts";
import {
  zoneShortName,
  zonedClockText,
  zonedDateOf,
} from "../../../../src/application/zone-clock.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
} from "../../../../src/presentation/attorney-workspace.tsx";
import {
  dayPlanOf,
  dayShortOf,
  dayTitleOf,
  monthGridOf,
  monthOf,
  monthTitleOf,
  shiftMonth,
  spansText,
  zoneLabelOf,
  type DayPlan,
} from "../../../../src/presentation/availability-plan.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  ENTRY_LABELS,
  rangeLabelOf,
  startLabelOf,
} from "../../../../src/presentation/schedule-labels.ts";
import {
  GRID_HOURS,
  initialRowOf,
  weekGridOf,
  type GridBlock,
} from "../../../../src/presentation/week-grid.ts";
import { WeekNowLine } from "../../../../src/presentation/week-now-line.tsx";
import { NO_ENTRIES } from "../../../../src/presentation/workspace-labels.ts";
import { requireSteppedUp } from "../../../account/gate.ts";
import { StrokeIcon } from "../../../../src/presentation/stroke-icon.tsx";
import {
  attorneyChangeGroups,
  resolveAttorneyTimeChanges,
  type AttorneyTimeChange,
} from "../../../../src/application/time-changes.ts";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  CALENDAR_CANCELLED,
  CALENDAR_DECLINE_CONFIRM,
  CALENDAR_MOVED,
  FILTER_CANCELLED_MOVED,
  LEGEND_CANCELLED_MOVED,
  NO_CANCELLED_MOVED,
  TAG_TIME_CHANGE_REQUESTED,
} from "../../../../src/presentation/time-change-labels.ts";
import { resolveAttorneyHistory } from "../../../../src/application/participant-workspaces.ts";
import { ATTORNEY_WORKSPACE_SOURCES } from "../../../../src/infrastructure/workspaces/workspace-adapter.ts";
import { TimeChangeDecision } from "../../requests/forms.tsx";

export const metadata: Metadata = {
  title: "Calendar",
  robots: { index: false, follow: false },
};

// The design's calendar semantics for each entry kind.
const ENTRY_BARS = Object.freeze({
  window: "w-tlb sem-open",
  blackout: "w-tlb sem-off",
  hold: "w-tlb sem-hold",
  booking: "w-tlb sem-conf",
  consultation: "w-tlb sem-live",
  preparation: "w-tlb sem-prep",
  recovery: "w-tlb sem-rec",
  // DEV-001 release 6 staging fixes (P3, ATT:350): a time change's held new
  // time, drawn as a held request.
  time_change: "w-tlb sem-hold",
} as const);

// The grid's colour for each entry kind (the legend's own).
const GRID_COLOURS = Object.freeze({
  window: "w-win sem-open",
  blackout: "w-ev sem-off",
  hold: "w-ev sem-hold",
  booking: "w-ev sem-conf",
  consultation: "w-ev sem-live",
  preparation: "w-ev sem-prep",
  recovery: "w-ev sem-rec",
  time_change: "w-ev sem-hold",
  // DEV-001 release 6 staging fixes (P3, ATT:350, 1930): a cancelled
  // Booking's time and the time a Booking was moved from (drawn, never
  // busy).
  cancelled: "w-ev sem-cxl",
  moved: "w-ev sem-moved",
} as const);

// The grid's label of a drawn-only time.
const RELEASED_LABELS = Object.freeze({
  cancelled: CALENDAR_CANCELLED,
  moved: CALENDAR_MOVED,
} as const);

// The month cell's chip for each commitment.
const MONTH_CHIPS = Object.freeze({
  booking: "w-mci sem-conf",
  hold: "w-mci sem-hold",
  consultation: "w-mci sem-live",
  time_change: "w-mci sem-hold",
} as const);

const VIEWS = Object.freeze(["day", "week", "month", "agenda"] as const);
type CalendarView = (typeof VIEWS)[number];
const VIEW_LABELS: Readonly<Record<CalendarView, string>> = Object.freeze({
  day: "Day",
  week: "Week",
  month: "Month",
  agenda: "Agenda",
});

const WEEKDAY = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  timeZone: "UTC",
});
const RANGE_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

// How far back and ahead the calendar goes (the calendar reads' own span).
const DAYS_BACK = 28;
const DAYS_AHEAD = 730;

function viewOf(value: unknown): CalendarView {
  return typeof value === "string" &&
    (VIEWS as readonly string[]).includes(value)
    ? (value as CalendarView)
    : "week";
}

function calendarHref(view: CalendarView, date: string | null): string {
  const query = [
    view === "week" ? null : `view=${view}`,
    date === null ? null : `date=${date}`,
  ].filter((part) => part !== null);
  return query.length === 0
    ? "/attorney/schedule/week"
    : `/attorney/schedule/week?${query.join("&")}`;
}

// The Availability & pricing date editor for a date.
function editorHref(date: string): string {
  return `/attorney/schedule?month=${monthOf(date)}&date=${date}#date-editor`;
}

// "9 AM" for an hour line.
function hourLabel(hour: number): string {
  return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;
}

// "Dec 7 – 13, 2026", "Dec 28, 2026 – Jan 3, 2027".
function rangeTitle(first: string, last: string): string {
  const sameYear = first.slice(0, 4) === last.slice(0, 4);
  const sameMonth = sameYear && first.slice(5, 7) === last.slice(5, 7);
  const a = RANGE_DAY.format(new Date(`${first}T00:00:00Z`));
  const b = sameMonth
    ? String(Number(last.slice(8, 10)))
    : RANGE_DAY.format(new Date(`${last}T00:00:00Z`));
  return sameYear
    ? `${a} – ${b}, ${last.slice(0, 4)}`
    : `${a}, ${first.slice(0, 4)} – ${b}, ${last.slice(0, 4)}`;
}

function GateFrame({ children }: { readonly children: ReactNode }) {
  return (
    <AttorneyGate titleId="attorney-week-title" title="Calendar">
      {children}
    </AttorneyGate>
  );
}

function Chevron({ back }: { readonly back: boolean }) {
  return (
    <StrokeIcon
      size={15}
      strokeWidth="2"
      shapes={[{ d: back ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6" }]}
    />
  );
}

function StepLink({
  href,
  label,
  back,
}: {
  readonly href: string | null;
  readonly label: string;
  readonly back: boolean;
}) {
  return href === null ? (
    <span className="xbtn w-nb" aria-disabled="true" aria-label={label}>
      <Chevron back={back} />
    </span>
  ) : (
    <AppLink className="xbtn w-nb" href={href} aria-label={label}>
      <Chevron back={back} />
    </AppLink>
  );
}

// One entry part of the time grid: open hours (a link to that date's
// editor, from today on) or an event with its local times.
function GridPart({
  block,
  date,
  today,
}: {
  readonly block: GridBlock;
  readonly date: string;
  readonly today: string;
}) {
  const range = rangeLabelOf(block.top * 15, (block.top + block.height) * 15);
  if (block.kind === "window") {
    return date < today ? (
      <div
        className={`${GRID_COLOURS.window} q-t${block.top} q-h${block.height}`}
        aria-hidden="true"
      ></div>
    ) : (
      <AppLink
        className={`${GRID_COLOURS.window} aw-winlink q-t${block.top} q-h${block.height}`}
        href={editorHref(date)}
        aria-label={`Open hours ${range}, ${dayTitleOf(date)}: change hours for this day`}
      ></AppLink>
    );
  }
  return (
    <div
      className={`${GRID_COLOURS[block.kind]} q-t${block.top} q-h${block.height}${block.height < 3 ? " short" : ""}`}
    >
      <b>
        {block.kind === "cancelled" || block.kind === "moved"
          ? RELEASED_LABELS[block.kind]
          : ENTRY_LABELS[block.kind]}
      </b>
      <span className="num">{range}</span>
      {block.kind === "time_change" ? (
        <span className="xs">{TAG_TIME_CHANGE_REQUESTED}</span>
      ) : null}
    </div>
  );
}

function busyLabel(
  kind: "booking" | "hold" | "consultation" | "time_change",
): string {
  return kind === "booking"
    ? "Booked"
    : kind === "hold" || kind === "time_change"
      ? "Held"
      : "Talk Now";
}

// DEV-001 release 6 staging fixes (P3): the time change a calendar item is
// (its key is "time_change-<id>-<start>"), or null.
function timeChangeIdOf(key: string): string | null {
  const match = /^time_change-([0-9a-f-]{36})-/.exec(key);
  return match === null ? null : match[1];
}

// DEV-001 release 6 staging fixes (P3, ATT:350, 362): the agenda item's tag
// "Time change requested" and the inspector's Accept / Decline for a time
// change's held new time ("Decline? The held time is released and the
// client is told."); the database decides again on submission.
function TimeChangeInspector({
  itemKey,
  changes,
}: {
  readonly itemKey: string;
  readonly changes: ReadonlyMap<string, AttorneyTimeChange>;
}) {
  const id = timeChangeIdOf(itemKey);
  const change = id === null ? undefined : changes.get(id);
  return (
    <>
      <span className="xs w-rst hold">{TAG_TIME_CHANGE_REQUESTED}</span>
      {change === undefined ? null : (
        <TimeChangeDecision
          timeChangeId={change.id}
          consultationId={change.consultationId}
          respondBy={change.respondBy}
          confirmText={CALENDAR_DECLINE_CONFIRM}
        />
      )}
    </>
  );
}

function MonthCell({
  plan,
  month,
  today,
}: {
  readonly plan: DayPlan;
  readonly month: string;
  readonly today: string;
}) {
  const shown = plan.busy.slice(0, 3);
  return (
    <AppLink
      className={[
        "w-mc aw-mc",
        monthOf(plan.date) === month ? null : "out",
        plan.date === today ? "today" : null,
        plan.date < today ? "past" : null,
      ]
        .filter((part) => part !== null)
        .join(" ")}
      href={calendarHref("day", plan.date)}
      aria-label={dayTitleOf(plan.date)}
    >
      <span className="w-mcn num">{Number(plan.date.slice(8, 10))}</span>
      {plan.allOff ? <span className="w-mci sem-off">Time off</span> : null}
      {shown.map((item) => (
        <span className={MONTH_CHIPS[item.kind]} key={item.key}>
          {`${startLabelOf(item.from)} ${busyLabel(item.kind)}`}
        </span>
      ))}
      {plan.busy.length > shown.length ? (
        <span className="xs subtle">{`+${plan.busy.length - shown.length} more`}</span>
      ) : null}
      {!plan.allOff && plan.open.length > 0 ? (
        <span className="xs subtle aw-mcopen">{`Open ${spansText(plan.open, true)}`}</span>
      ) : null}
    </AppLink>
  );
}

export default async function AttorneyWeekPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly view?: string | string[];
    readonly date?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "attorney",
    "/attorney/schedule/week",
    null,
    searchParams,
  );
  const { view: askedView, date: askedDate } = await searchParams;
  const mode = viewOf(askedView);
  // DEV-001 pass 11: the zone the schedule is shown in (UTC when unread).
  const zone = (await resolveScheduleZone(ATTORNEY_SCHEDULE_SOURCES)) ?? "UTC";
  const today = scheduleTodayOf(ATTORNEY_SCHEDULE_SOURCES, zone);
  const anchor =
    today !== null &&
    isDate(askedDate) &&
    askedDate >= addDays(today, -DAYS_BACK) &&
    askedDate <= addDays(today, DAYS_AHEAD)
      ? askedDate
      : today;
  // The first day of the seven read: the week's Monday, else the date itself.
  const week =
    anchor === null
      ? undefined
      : mode === "week"
        ? addDays(anchor, 1 - isoWeekdayOf(anchor))
        : anchor;
  const view = await resolveScheduleWeek(ATTORNEY_SCHEDULE_SOURCES, week, zone);
  // DEV-001 release 6 staging fixes (P3): the attorney's awaiting time
  // changes, for the held new times' decision (none readable: the calendar
  // shows them without it).
  const changesRead = await resolveAttorneyTimeChanges(
    ATTORNEY_TIME_CHANGE_SOURCES,
  );
  const changeById: ReadonlyMap<string, AttorneyTimeChange> = new Map(
    changesRead.status === "ready"
      ? attorneyChangeGroups(changesRead.changes).awaiting.map(
          (change) => [change.id, change] as const,
        )
      : [],
  );
  if (view.status === "sign-in-required") {
    return (
      <GateFrame>
        <Text tone="muted">
          The calendar is available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fschedule%2Fweek"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame>
        <Alert tone="warning" title="Not available" role="status">
          This account does not have an attorney schedule.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "scheduling.view_unavailable", {
      route: "/attorney/schedule/week",
      outcome: view.status,
    });
    return (
      <GateFrame>
        <Alert tone="error" title="Something went wrong" role="alert">
          The calendar could not be shown right now. Please try again later.
        </Alert>
      </GateFrame>
    );
  }
  const shownDate = anchor ?? view.today;
  const entries = view.days.flatMap((day) => day.entries);
  const days = mode === "day" ? view.days.slice(0, 1) : view.days;
  const dates = days.map((day) => day.date);
  // DEV-001 release 6 staging fixes (P3, ATT:350, 1930): the cancelled
  // Bookings' times (the attorney's own ended consultations) and the times
  // Bookings were moved from (the accepted time changes), drawn beside the
  // commitments and listed under "Cancelled & moved"; never counted as
  // booked (the day plans read only the calendar entries).
  const history = await resolveAttorneyHistory(ATTORNEY_WORKSPACE_SOURCES);
  const released = [
    ...(history.status === "ready"
      ? history.entries.flatMap((entry) =>
          entry.state === "cancelled" &&
          entry.bookingStart !== null &&
          entry.bookingEnd !== null
            ? [
                {
                  kind: "cancelled" as const,
                  id: entry.id,
                  startsAt: entry.bookingStart,
                  endsAt: entry.bookingEnd,
                },
              ]
            : [],
        )
      : []),
    ...(changesRead.status === "ready"
      ? changesRead.changes.flatMap((change) =>
          change.state === "accepted" &&
          change.fromStart !== null &&
          change.fromEnd !== null
            ? [
                {
                  kind: "moved" as const,
                  id: change.id,
                  startsAt: change.fromStart,
                  endsAt: change.fromEnd,
                },
              ]
            : [],
        )
      : []),
  ];
  const grid = weekGridOf(dates, [...entries, ...released], view.zone);
  const shownReleased = released
    .filter((item) =>
      grid.some((day) =>
        day.blocks.some((block) =>
          block.key.startsWith(`${item.kind}-${item.id}-`),
        ),
      ),
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  // The month shown (Month view), from the attorney's own calendar read
  // (never further back than the database answers).
  const month = monthOf(shownDate);
  const monthGrid = monthGridOf(month);
  const readFrom =
    monthGrid[0] < addDays(view.today, -30)
      ? addDays(view.today, -30)
      : monthGrid[0];
  const monthEntries =
    mode === "month"
      ? await resolveScheduleCalendar(
          ATTORNEY_SCHEDULE_SOURCES,
          readFrom,
          Math.round(
            (Date.parse(`${monthGrid[monthGrid.length - 1]}T00:00:00Z`) -
              Date.parse(`${readFrom}T00:00:00Z`)) /
              86400000,
          ) + 1,
        )
      : null;
  const noOneTime: ReadonlySet<string> = new Set();
  const zoneName = zoneLabelOf(view.zone);
  // The zone's short name on each day (it can change within a week).
  const shortName = (date: string) =>
    zoneShortName(view.zone, Date.parse(`${date}T12:00:00Z`));
  const lowest = addDays(view.today, -DAYS_BACK);
  const highest = addDays(view.today, DAYS_AHEAD);
  const step = (direction: 1 | -1): string | null => {
    const next =
      mode === "month"
        ? `${shiftMonth(month, direction)}-01`
        : addDays(shownDate, direction * (mode === "day" ? 1 : 7));
    const within =
      mode === "month"
        ? monthOf(next) >= monthOf(lowest) && next <= highest
        : next >= lowest && next <= highest;
    return within ? calendarHref(mode, next) : null;
  };
  const title =
    mode === "day"
      ? dayTitleOf(shownDate)
      : mode === "month"
        ? monthTitleOf(month)
        : rangeTitle(dates[0], dates[dates.length - 1]);
  const periodName =
    mode === "day" ? "day" : mode === "month" ? "month" : "week";
  return (
    <AttorneyWorkspace
      section="calendar"
      titleId="attorney-week-title"
      title="Calendar"
      width="wide"
    >
      <div className="w-ph aw-weekbar">
        <h2 className="w-h2 w-crange" id="attorney-week-range">
          {title}
        </h2>
        <span className="grow"></span>
        <AppLink
          className="btn btn-line btn-sm"
          href={calendarHref(mode, null)}
          aria-current={shownDate === view.today ? "date" : undefined}
        >
          Today
        </AppLink>
        <span className="row aw-steps">
          <StepLink href={step(-1)} label={`Previous ${periodName}`} back />
          <StepLink href={step(1)} label={`Next ${periodName}`} back={false} />
        </span>
        <nav className="seg w-segsm aw-switch" aria-label="Calendar view">
          {VIEWS.map((option) => (
            <AppLink
              key={option}
              className={option === mode ? "on" : undefined}
              href={calendarHref(
                option,
                anchor === view.today ? null : shownDate,
              )}
              aria-current={option === mode ? "page" : undefined}
            >
              {VIEW_LABELS[option]}
            </AppLink>
          ))}
        </nav>
        <AppLink className="btn btn-line btn-sm" href={editorHref(shownDate)}>
          Change hours
        </AppLink>
      </div>
      <section
        className="w-box w-calbox aw-calbox"
        aria-labelledby="attorney-week-range"
      >
        {mode === "month" ? (
          <div className="w-mon aw-mon">
            <div className="w-monh" aria-hidden="true">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => (
                <span key={day}>{day}</span>
              ))}
            </div>
            {monthEntries === null ? (
              <p className="xs muted aw-agnone" role="status">
                This month couldn&rsquo;t be read right now.
              </p>
            ) : null}
            <div
              className="w-mong"
              role="group"
              aria-label={monthTitleOf(month)}
            >
              {monthGrid.map((date) => (
                <MonthCell
                  key={date}
                  plan={dayPlanOf(
                    date,
                    view.zone,
                    monthEntries ?? [],
                    noOneTime,
                  )}
                  month={month}
                  today={view.today}
                />
              ))}
            </div>
          </div>
        ) : mode === "agenda" ? (
          <div className="w-ag aw-agview">
            {view.days.map((day) => {
              const plan = dayPlanOf(day.date, view.zone, entries, noOneTime);
              return (
                <section
                  className={[
                    "w-agd",
                    day.date === view.today ? "today" : null,
                    day.date < view.today ? "past" : null,
                  ]
                    .filter((part) => part !== null)
                    .join(" ")}
                  key={day.date}
                  aria-label={dayTitleOf(day.date)}
                >
                  <div className="w-agh">
                    <span className="sm b">{dayShortOf(day.date)}</span>
                    {day.date === view.today ? (
                      <span className="tag">Today</span>
                    ) : null}
                    <span className="grow"></span>
                    {day.date < view.today ? (
                      <span className="xs subtle">
                        {plan.open.length === 0
                          ? "No open hours"
                          : `Open ${spansText(plan.open)}`}
                      </span>
                    ) : (
                      <AppLink className="xs link" href={editorHref(day.date)}>
                        {plan.allOff
                          ? "Time off · change"
                          : plan.open.length === 0
                            ? "No open hours · add some"
                            : `Open ${spansText(plan.open)}`}
                      </AppLink>
                    )}
                  </div>
                  {plan.busy.length === 0 && plan.offItems.length === 0 ? (
                    <p className="xs subtle aw-agnone">{NO_ENTRIES}</p>
                  ) : (
                    [
                      ...[...plan.busy, ...plan.bands].map((item) => ({
                        key: item.key,
                        kind: item.kind,
                        from: item.from,
                        until: item.until,
                      })),
                      ...plan.offItems.map((item) => ({
                        key: `off-${item.id}`,
                        kind: "blackout" as const,
                        from: item.from,
                        until: item.until,
                      })),
                    ]
                      .sort((a, b) => a.from - b.from)
                      .map((item) => (
                        <div className="w-agr" key={item.key}>
                          <span className="xs num muted">
                            {item.from === 0 && item.until === 1440
                              ? "All day"
                              : rangeLabelOf(item.from, item.until)}
                          </span>
                          <i
                            className={ENTRY_BARS[item.kind]}
                            aria-hidden="true"
                          ></i>
                          <span className="col grow l-g0-minw0">
                            <span className="sm b ell">
                              {ENTRY_LABELS[item.kind]}
                            </span>
                            {item.kind === "time_change" ? (
                              <TimeChangeInspector
                                itemKey={item.key}
                                changes={changeById}
                              />
                            ) : null}
                          </span>
                        </div>
                      ))
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <>
            <div
              className="w-cg aw-grid"
              role="group"
              aria-label={`${mode === "day" ? "Day" : "Week"} grid, times in ${zoneName}`}
            >
              <div className={mode === "day" ? "w-cgh aw-cg1" : "w-cgh aw-cg7"}>
                <span className="xs subtle w-tzc">{shortName(dates[0])}</span>
                {grid.map((day) => (
                  <AppLink
                    className={
                      day.date === view.today ? "w-chd today" : "w-chd"
                    }
                    key={day.date}
                    href={calendarHref("day", day.date)}
                    aria-label={dayTitleOf(day.date)}
                  >
                    <span className="xs muted">
                      {WEEKDAY.format(new Date(`${day.date}T00:00:00Z`))}
                    </span>
                    <b className="num">{Number(day.date.slice(8, 10))}</b>
                  </AppLink>
                ))}
              </div>
              <div className="w-cgb aw-cgb">
                <div
                  className={
                    mode === "day"
                      ? "w-cgi aw-cg1 aw-cgi24"
                      : "w-cgi aw-cg7 aw-cgi24"
                  }
                >
                  {/* R8: the grid opens just above this row (CSS initial
                      scroll target), so its hour label shows whole. */}
                  <span
                    className={`aw-wkstart q-t${initialRowOf(grid)}`}
                    aria-hidden="true"
                  ></span>
                  <div className="w-hrs" aria-hidden="true">
                    {GRID_HOURS.map((hour) => (
                      <span className={`q-t${hour * 4}`} key={hour}>
                        {hourLabel(hour)}
                      </span>
                    ))}
                  </div>
                  {grid.map((day) => (
                    <div
                      className={day.date < view.today ? "w-cc past" : "w-cc"}
                      key={day.date}
                      aria-label={dayTitleOf(day.date)}
                    >
                      {day.blocks.map((block) => (
                        <GridPart
                          key={block.key}
                          block={block}
                          date={day.date}
                          today={view.today}
                        />
                      ))}
                    </div>
                  ))}
                  <WeekNowLine dates={dates} zone={view.zone} />
                </div>
              </div>
            </div>
            <div className="w-ag aw-agenda">
              {days.map((day) => {
                const plan = dayPlanOf(day.date, view.zone, entries, noOneTime);
                return (
                  <section
                    className={
                      day.date === view.today ? "w-agd today" : "w-agd"
                    }
                    key={day.date}
                    aria-label={dayTitleOf(day.date)}
                  >
                    <div className="w-agh">
                      <span className="sm b">{dayShortOf(day.date)}</span>
                      {day.date === view.today ? (
                        <span className="tag">Today</span>
                      ) : null}
                      <span className="grow"></span>
                      <span className="xs subtle">
                        {plan.open.length === 0
                          ? "No open hours"
                          : `Open ${spansText(plan.open, true)}`}
                      </span>
                    </div>
                    {plan.busy.length === 0 && plan.offItems.length === 0 ? (
                      <p className="xs subtle aw-agnone">{NO_ENTRIES}</p>
                    ) : (
                      [
                        ...plan.busy,
                        ...plan.bands,
                        ...plan.offItems.map((item) => ({
                          ...item,
                          key: `off-${item.id}`,
                          kind: "blackout" as const,
                        })),
                      ]
                        .sort((a, b) => a.from - b.from)
                        .map((item) => (
                          <div className="w-agr" key={item.key}>
                            <span className="xs num muted">
                              {item.from === 0 && item.until === 1440
                                ? "All day"
                                : rangeLabelOf(item.from, item.until)}
                            </span>
                            <i
                              className={ENTRY_BARS[item.kind]}
                              aria-hidden="true"
                            ></i>
                            <span className="col grow l-g0-minw0">
                              <span className="sm b ell">
                                {ENTRY_LABELS[item.kind]}
                              </span>
                              {item.kind === "time_change" ? (
                                <TimeChangeInspector
                                  itemKey={item.key}
                                  changes={changeById}
                                />
                              ) : null}
                            </span>
                          </div>
                        ))
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}
        {mode === "month" ? null : (
          <details className="w-disc">
            <summary>{FILTER_CANCELLED_MOVED}</summary>
            {shownReleased.length === 0 ? (
              <p className="xs subtle">{NO_CANCELLED_MOVED}</p>
            ) : (
              <div className="w-ag">
                {shownReleased.map((item) => (
                  <div className="w-agr" key={`${item.kind}-${item.id}`}>
                    <span className="xs num muted">
                      {`${dayTitleOf(zonedDateOf(Date.parse(item.startsAt), view.zone) ?? "")} · ${zonedClockText(item.startsAt, view.zone)}–${zonedClockText(item.endsAt, view.zone)}`}
                    </span>
                    <i
                      className={
                        item.kind === "cancelled"
                          ? "w-tlb sem-cxl"
                          : "w-tlb sem-moved"
                      }
                      aria-hidden="true"
                    ></i>
                    <span className="sm b ell">
                      {RELEASED_LABELS[item.kind]}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </details>
        )}
        <div className="w-legend" aria-label="Legend">
          <span>
            <i className="lg sem-conf" aria-hidden="true"></i>
            {ENTRY_LABELS.booking}
          </span>
          <span>
            <i className="lg sem-hold" aria-hidden="true"></i>
            {ENTRY_LABELS.hold}
          </span>
          <span>
            <i className="lg sem-off" aria-hidden="true"></i>
            {ENTRY_LABELS.blackout}
          </span>
          <span>
            <i className="lg sem-live" aria-hidden="true"></i>
            {ENTRY_LABELS.consultation}
          </span>
          <span>
            <i className="lg sem-prep" aria-hidden="true"></i>
            Preparation and recovery
          </span>
          <span>
            <i className="lg w-lgopen" aria-hidden="true"></i>
            {ENTRY_LABELS.window}
          </span>
          <span>
            <i className="lg sem-cxl" aria-hidden="true"></i>
            {LEGEND_CANCELLED_MOVED}
          </span>
          <span className="grow"></span>
          <span className="subtle">{`Times in ${shortName(shownDate)} · ${zoneName}`}</span>
        </div>
      </section>
    </AttorneyWorkspace>
  );
}
