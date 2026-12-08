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
//
// DEV-001 release 6 staging fixes (P3 limitations; ATT:305, 350, 362,
// 1930): the cancelled, moved and completed Bookings' times are read for the
// displayed days themselves (attorney_released_times over the shown range),
// drawn and listed in the agenda, never counted as booked; the reference's
// "Show on calendar" filter is one toggle per kind of time (Confirmed, Held
// requests, Completed, Cancelled & moved, Time off), carried as the query
// value "hide" (the hidden kinds, each checked strictly; anything else
// hides nothing). A time change's held new time shows the client's
// corresponding time when their zone differs.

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
import { zoneShortName } from "../../../../src/application/zone-clock.ts";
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
  spanWithin,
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
  resolveAttorneyClientZones,
  resolveAttorneyTimeChanges,
  resolveReleasedTimes,
  type AttorneyTimeChange,
  type ReleasedKind,
} from "../../../../src/application/time-changes.ts";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  CALENDAR_CANCELLED,
  CALENDAR_COMPLETED,
  CALENDAR_DECLINE_CONFIRM,
  CALENDAR_MOVED,
  FILTER_CANCELLED_MOVED,
  FILTER_COMPLETED,
  FILTER_CONFIRMED,
  FILTER_HELD,
  FILTER_TIME_OFF,
  LEGEND_CANCELLED_MOVED,
  LEGEND_COMPLETED,
  SHOW_ON_CALENDAR,
  TAG_TIME_CHANGE_REQUESTED,
} from "../../../../src/presentation/time-change-labels.ts";
import { DualZoneTime } from "../../../../src/presentation/dual-zone.tsx";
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
  // DEV-001 release 6 staging fixes (P3 limitations, ATT:350): a cancelled,
  // moved or completed Booking's time in the agenda.
  cancelled: "w-tlb sem-cxl",
  moved: "w-tlb sem-moved",
  completed: "w-tlb sem-done",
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
  // DEV-001 release 6 staging fixes (P3 limitations, ATT:350): a completed
  // Booking's time (drawn, never busy).
  completed: "w-ev sem-done",
} as const);

// The grid's label of a drawn-only time.
const RELEASED_LABELS: Readonly<Record<ReleasedKind, string>> = Object.freeze({
  cancelled: CALENDAR_CANCELLED,
  moved: CALENDAR_MOVED,
  completed: CALENDAR_COMPLETED,
});

// DEV-001 release 6 staging fixes (P3 limitations; ATT:305, 1930): the
// reference's "Show on calendar" toggles, each the kinds of time it hides
// (open hours, preparation and recovery are always shown).
const FILTERS = Object.freeze([
  {
    key: "conf",
    label: FILTER_CONFIRMED,
    swatch: "sem-conf",
    kinds: ["booking", "consultation"],
  },
  {
    key: "hold",
    label: FILTER_HELD,
    swatch: "sem-hold",
    kinds: ["hold", "time_change"],
  },
  {
    key: "done",
    label: FILTER_COMPLETED,
    swatch: "sem-done",
    kinds: ["completed"],
  },
  {
    key: "cxl",
    label: FILTER_CANCELLED_MOVED,
    swatch: "sem-cxl",
    kinds: ["cancelled", "moved"],
  },
  {
    key: "off",
    label: FILTER_TIME_OFF,
    swatch: "sem-off",
    kinds: ["blackout"],
  },
] as const);
type FilterKey = (typeof FILTERS)[number]["key"];
const FILTER_KEYS: readonly string[] = FILTERS.map((filter) => filter.key);

// The hidden kinds from the query value "hide" ("cxl", "conf,off"): each a
// known key, at most once; anything else hides nothing.
function hiddenOf(value: unknown): readonly FilterKey[] {
  if (typeof value !== "string" || value === "" || value.length > 64) {
    return [];
  }
  const keys = value.split(",");
  return keys.every((key) => FILTER_KEYS.includes(key)) &&
    new Set(keys).size === keys.length
    ? FILTERS.filter((filter) => keys.includes(filter.key)).map(
        (filter) => filter.key,
      )
    : [];
}

// Whether a kind of time is shown under the hidden toggles.
function shownUnder(hidden: readonly FilterKey[], kind: string): boolean {
  return !FILTERS.some(
    (filter) =>
      hidden.includes(filter.key) &&
      (filter.kinds as readonly string[]).includes(kind),
  );
}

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

function calendarHref(
  view: CalendarView,
  date: string | null,
  hidden: readonly FilterKey[] = [],
): string {
  const query = [
    view === "week" ? null : `view=${view}`,
    date === null ? null : `date=${date}`,
    hidden.length === 0 ? null : `hide=${hidden.join(",")}`,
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
        {block.kind === "cancelled" ||
        block.kind === "moved" ||
        block.kind === "completed"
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
// DEV-001 release 6 staging fixes (P3 limitations; P4 4.6): the held new
// time also in the client's zone when it differs.
function TimeChangeInspector({
  itemKey,
  changes,
  zones,
}: {
  readonly itemKey: string;
  readonly changes: ReadonlyMap<string, AttorneyTimeChange>;
  readonly zones: ReadonlyMap<string, string | null>;
}) {
  const id = timeChangeIdOf(itemKey);
  const change = id === null ? undefined : changes.get(id);
  return (
    <>
      <span className="xs w-rst hold">{TAG_TIME_CHANGE_REQUESTED}</span>
      {change === undefined ? null : (
        <span className="xs">
          <DualZoneTime
            at={change.toStart}
            otherZone={zones.get(change.consultationId) ?? null}
            otherName="the client"
            ownLabel="with-other"
          />
        </span>
      )}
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

// DEV-001 release 6 staging fixes (P3 limitations): one agenda row (a
// commitment, a band, time off, or a released Booking's time).
type AgendaRow = {
  readonly key: string;
  readonly kind: keyof typeof ENTRY_BARS;
  readonly from: number;
  readonly until: number;
};

function agendaLabelOf(kind: keyof typeof ENTRY_BARS): string {
  return kind === "cancelled" || kind === "moved" || kind === "completed"
    ? RELEASED_LABELS[kind]
    : ENTRY_LABELS[kind];
}

// One day's agenda rows in time order, or "no entries" when nothing but a
// band is shown.
function AgendaRows({
  rows,
  changes,
  zones,
}: {
  readonly rows: readonly AgendaRow[];
  readonly changes: ReadonlyMap<string, AttorneyTimeChange>;
  readonly zones: ReadonlyMap<string, string | null>;
}) {
  if (
    rows.every((row) => row.kind === "preparation" || row.kind === "recovery")
  ) {
    return <p className="xs subtle aw-agnone">{NO_ENTRIES}</p>;
  }
  return (
    <>
      {rows.map((item) => (
        <div className="w-agr" key={item.key}>
          <span className="xs num muted">
            {item.from === 0 && item.until === 1440
              ? "All day"
              : rangeLabelOf(item.from, item.until)}
          </span>
          <i className={ENTRY_BARS[item.kind]} aria-hidden="true"></i>
          <span className="col grow l-g0-minw0">
            <span className="sm b ell">{agendaLabelOf(item.kind)}</span>
            {item.kind === "time_change" ? (
              <TimeChangeInspector
                itemKey={item.key}
                changes={changes}
                zones={zones}
              />
            ) : null}
          </span>
        </div>
      ))}
    </>
  );
}

function MonthCell({
  plan,
  month,
  today,
  hidden,
}: {
  readonly plan: DayPlan;
  readonly month: string;
  readonly today: string;
  readonly hidden: readonly FilterKey[];
}) {
  const busy = plan.busy.filter((item) => shownUnder(hidden, item.kind));
  const shown = busy.slice(0, 3);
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
      href={calendarHref("day", plan.date, hidden)}
      aria-label={dayTitleOf(plan.date)}
    >
      <span className="w-mcn num">{Number(plan.date.slice(8, 10))}</span>
      {plan.allOff && shownUnder(hidden, "blackout") ? (
        <span className="w-mci sem-off">Time off</span>
      ) : null}
      {shown.map((item) => (
        <span className={MONTH_CHIPS[item.kind]} key={item.key}>
          {`${startLabelOf(item.from)} ${busyLabel(item.kind)}`}
        </span>
      ))}
      {busy.length > shown.length ? (
        <span className="xs subtle">{`+${busy.length - shown.length} more`}</span>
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
    readonly hide?: string | string[];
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
  const {
    view: askedView,
    date: askedDate,
    hide: askedHide,
  } = await searchParams;
  const mode = viewOf(askedView);
  const hidden = hiddenOf(askedHide);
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
  // DEV-001 release 6 staging fixes (P3 limitations): the waiting changes'
  // client zones (none readable: the attorney's time alone).
  const changeZones = await resolveAttorneyClientZones(
    ATTORNEY_TIME_CHANGE_SOURCES,
    [...changeById.values()].map((change) => change.consultationId),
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
  // DEV-001 release 6 staging fixes (P3 limitations; ATT:350, 1930): the
  // cancelled, moved (superseded) and completed Bookings' times meeting the
  // days read, a day either side for any zone (at most ten days; the grid
  // and the agenda keep the parts inside each shown day); drawn and listed,
  // never counted as booked (the day plans read only the calendar entries).
  // None readable: the commitments are shown alone.
  const releasedRead =
    mode === "month" || view.days.length === 0
      ? null
      : await resolveReleasedTimes(
          ATTORNEY_TIME_CHANGE_SOURCES,
          `${addDays(view.days[0].date, -1)}T00:00:00Z`,
          `${addDays(view.days[view.days.length - 1].date, 2)}T00:00:00Z`,
        );
  if (releasedRead !== null && releasedRead.status !== "ready") {
    await logRequestEvent("warn", "scheduling.view_unavailable", {
      route: "/attorney/schedule/week",
      operation: "resolveReleasedTimes",
      outcome: releasedRead.status,
    });
  }
  const released = (
    releasedRead !== null && releasedRead.status === "ready"
      ? releasedRead.times
      : []
  ).filter((item) => shownUnder(hidden, item.kind));
  const grid = weekGridOf(
    dates,
    [...entries.filter((entry) => shownUnder(hidden, entry.kind)), ...released],
    view.zone,
  );
  // One day's agenda rows of the released times.
  const releasedRowsOf = (date: string) =>
    released.flatMap((item) => {
      const span = spanWithin(date, view.zone, item.startsAt, item.endsAt);
      return span === null
        ? []
        : [
            {
              key: `${item.kind}-${item.id}-${item.startsAt}`,
              kind: item.kind,
              from: span[0],
              until: span[1],
            },
          ];
    });
  // One day's agenda rows under the "Show on calendar" toggles.
  const agendaRowsOf = (plan: DayPlan): readonly AgendaRow[] =>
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
      ...releasedRowsOf(plan.date),
    ]
      .filter((item) => shownUnder(hidden, item.kind))
      .sort((a, b) => a.from - b.from);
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
    return within ? calendarHref(mode, next, hidden) : null;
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
          href={calendarHref(mode, null, hidden)}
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
                hidden,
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
                  hidden={hidden}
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
                  <AgendaRows
                    rows={agendaRowsOf(plan)}
                    changes={changeById}
                    zones={changeZones}
                  />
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
                    href={calendarHref("day", day.date, hidden)}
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
                    <AgendaRows
                      rows={agendaRowsOf(plan)}
                      changes={changeById}
                      zones={changeZones}
                    />
                  </section>
                );
              })}
            </div>
          </>
        )}
        {/* DEV-001 release 6 staging fixes (P3 limitations; ATT:305,
            1930): the reference's "Show on calendar" toggles; each link
            shows or hides its kind of time (the query value "hide"); the
            month shows commitments and time off only. */}
        <nav className="row l-g8 aw-calfilters" aria-label={SHOW_ON_CALENDAR}>
          {(mode === "month"
            ? FILTERS.filter(
                (filter) => filter.key !== "done" && filter.key !== "cxl",
              )
            : FILTERS
          ).map((filter) => {
            const on = !hidden.includes(filter.key);
            const next = on
              ? [...hidden, filter.key]
              : hidden.filter((key) => key !== filter.key);
            return (
              <AppLink
                key={filter.key}
                className={
                  on ? "btn btn-line btn-sm" : "btn btn-line btn-sm aw-calf-off"
                }
                href={calendarHref(
                  mode,
                  anchor === view.today ? null : shownDate,
                  FILTERS.filter((f) => next.includes(f.key)).map((f) => f.key),
                )}
                aria-label={`${filter.label}: ${on ? "shown" : "hidden"}`}
              >
                <i className={`lg ${filter.swatch}`} aria-hidden="true"></i>
                {filter.label}
              </AppLink>
            );
          })}
        </nav>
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
            <i className="lg sem-done" aria-hidden="true"></i>
            {LEGEND_COMPLETED}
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
