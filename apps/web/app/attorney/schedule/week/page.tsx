// The attorney's week view (MVP-001 S11 pass 2B; MBS section 18.3
// "schedule").
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and seven UTC days of the attorney's own calendar are shown from
// the existing calendar read (of those days and one local day on each side):
// availability windows, Blackouts, Holds for pending requests and Bookings. The one query value read, week, only names
// the first day shown; the server checks it against the span the calendar
// read answers and shows the current week for anything else. Read-only: the
// schedule is changed on the existing schedule page. Nothing of a client, a
// request or an Intake is shown. A view unavailable is logged with the route
// and outcome only.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Calendar, agenda view): the workspace frame around the design's
// seven-day agenda (each UTC day with its entries and their meaning in
// words) and its legend; the week links are the existing ones. A visitor the
// page does not admit sees the design's signed-out panel.
//
// DEV-001 pass 7 (PASS6-SPEC §5, PASS3 N-A3; Attorney.dc.html week grid):
// above 700 px the same seven UTC days as the design's time grid (a column
// per day, a row per quarter hour, the semantic colours of the legend), each
// entry placed by the fixed placement classes computed on the server
// (src/presentation/week-grid.ts), an entry crossing midnight continuing in
// the next column, and today's "now" line drawn in the browser; at 700 px
// and below the agenda stays. The data and the UTC times are unchanged.
//
// DEV-001 pass 11 (PASS3 N-A3 residual): the week is laid out in the zone
// the attorney's schedule is already shown in (the first active rule's zone,
// else UTC; resolveScheduleZone reads only the attorney's own rules, after
// the same admission): its seven local days, today, the grid's rows and
// labels, the "now" line and the agenda's times, each label naming the zone.
// No zone is stored or invented; when the rules cannot be read the week
// stays in UTC and says so.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveScheduleZone } from "../../../../src/application/attorney-schedule.ts";
import { resolveScheduleWeek } from "../../../../src/application/participant-workspaces.ts";
import { zoneShortName } from "../../../../src/application/zone-clock.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  dayText,
} from "../../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  ENTRY_LABELS,
  formatInZone,
} from "../../../../src/presentation/schedule-labels.ts";
import {
  GRID_HOURS,
  weekGridOf,
} from "../../../../src/presentation/week-grid.ts";
import { WeekNowLine } from "../../../../src/presentation/week-now-line.tsx";
import {
  NO_ENTRIES,
  WEEK_INTRO,
} from "../../../../src/presentation/workspace-labels.ts";
import { requireSteppedUp } from "../../../account/gate.ts";

export const metadata: Metadata = {
  title: "Week view",
  robots: { index: false, follow: false },
};

// The design's calendar semantics for each entry kind.
const ENTRY_BARS = Object.freeze({
  window: "w-tlb sem-open",
  blackout: "w-tlb sem-off",
  hold: "w-tlb sem-hold",
  booking: "w-tlb sem-conf",
} as const);

// The grid's colour for each entry kind (the legend's own).
const GRID_COLOURS = Object.freeze({
  window: "w-win sem-open",
  blackout: "w-ev sem-off",
  hold: "w-ev sem-hold",
  booking: "w-ev sem-conf",
} as const);

const WEEKDAY = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  timeZone: "UTC",
});

function GateFrame({ children }: { readonly children: ReactNode }) {
  return (
    <AttorneyGate titleId="attorney-week-title" title="Week view">
      {children}
    </AttorneyGate>
  );
}

function weekHref(start: string): string {
  return `/attorney/schedule/week?week=${start}`;
}

// DEV-001 pass 11: an instant's wall-clock time (HH:MM) in a zone.
function clockIn(instant: string, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(instant));
  } catch {
    return "";
  }
}

export default async function AttorneyWeekPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly week?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/schedule/week");
  const { week } = await searchParams;
  // DEV-001 pass 11: the zone the schedule is shown in (UTC when unread).
  const zone = (await resolveScheduleZone(ATTORNEY_SCHEDULE_SOURCES)) ?? "UTC";
  const view = await resolveScheduleWeek(ATTORNEY_SCHEDULE_SOURCES, week, zone);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame>
        <Text tone="muted">
          The week view is available only to a signed-in account with attorney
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
          The week view could not be shown right now. Please try again later.
        </Alert>
      </GateFrame>
    );
  }
  const dates = view.days.map((day) => day.date);
  const grid = weekGridOf(
    dates,
    view.days.flatMap((day) => day.entries),
    view.zone,
  );
  // The zone's short name on each day (it can change within a week).
  const shortName = (date: string) =>
    zoneShortName(view.zone, Date.parse(`${date}T12:00:00Z`));
  return (
    <AttorneyWorkspace
      section="calendar"
      titleId="attorney-week-title"
      title="Calendar"
      width="wide"
    >
      <p className="xs subtle aw-lead">{WEEK_INTRO}</p>
      <div className="w-ph aw-weekbar">
        <h2 className="w-h2 w-crange" id="attorney-week-range">
          {`Seven days from ${view.start} (${view.zone})`}
        </h2>
        <span className="grow"></span>
        <Cluster>
          {view.previous === null ? null : (
            <ButtonLink variant="secondary" href={weekHref(view.previous)}>
              Previous week
            </ButtonLink>
          )}
          {view.start === view.today ? null : (
            <ButtonLink variant="secondary" href={weekHref(view.today)}>
              This week
            </ButtonLink>
          )}
          {view.next === null ? null : (
            <ButtonLink variant="secondary" href={weekHref(view.next)}>
              Next week
            </ButtonLink>
          )}
        </Cluster>
      </div>
      <section
        className="w-box w-calbox aw-calbox"
        aria-labelledby="attorney-week-range"
      >
        <div
          className="w-cg aw-grid"
          role="group"
          aria-label={`Week grid, times in ${view.zone}`}
        >
          <div className="w-cgh aw-cg7">
            <span className="xs subtle w-tzc">{shortName(view.start)}</span>
            {grid.map((day) => (
              <div
                className={day.date === view.today ? "w-chd today" : "w-chd"}
                key={day.date}
              >
                <span className="xs muted">
                  {WEEKDAY.format(new Date(`${day.date}T00:00:00Z`))}
                </span>
                <b className="num">{day.date.slice(8, 10)}</b>
              </div>
            ))}
          </div>
          <div className="w-cgb aw-cgb">
            <div className="w-cgi aw-cg7 aw-cgi24">
              <div className="w-hrs" aria-hidden="true">
                {GRID_HOURS.map((hour) => (
                  <span className={`q-t${hour * 4}`} key={hour}>
                    {`${String(hour).padStart(2, "0")}:00`}
                  </span>
                ))}
              </div>
              {grid.map((day) => (
                <div
                  className={day.date < view.today ? "w-cc past" : "w-cc"}
                  key={day.date}
                  aria-label={day.date}
                >
                  {day.blocks.map((block) =>
                    block.kind === "window" ? (
                      <div
                        className={`${GRID_COLOURS.window} q-t${block.top} q-h${block.height}`}
                        key={block.key}
                        aria-hidden="true"
                      ></div>
                    ) : (
                      <div
                        className={`${GRID_COLOURS[block.kind]} q-t${block.top} q-h${block.height}${block.height < 3 ? " short" : ""}`}
                        key={block.key}
                      >
                        <b>{ENTRY_LABELS[block.kind]}</b>
                        <span className="num">{`${block.timeText} ${shortName(day.date)}`}</span>
                      </div>
                    ),
                  )}
                </div>
              ))}
              <WeekNowLine dates={dates} zone={view.zone} />
            </div>
          </div>
        </div>
        <div className="w-ag aw-agenda">
          {view.days.map((day) => (
            <section
              className={day.date === view.today ? "w-agd today" : "w-agd"}
              key={day.date}
              aria-label={day.date}
            >
              <div className="w-agh">
                <span className="sm b">{dayText(`${day.date}T00:00:00Z`)}</span>
                {day.date === view.today ? (
                  <span className="tag">Today</span>
                ) : null}
                <span className="grow"></span>
                <span className="xs subtle">{day.date}</span>
              </div>
              {day.entries.length === 0 ? (
                <p className="xs subtle aw-agnone">{NO_ENTRIES}</p>
              ) : (
                day.entries.map((entry) => (
                  <div
                    className="w-agr"
                    key={`${entry.kind}-${entry.id}-${entry.startsAt}`}
                  >
                    <span className="xs num muted">{`${clockIn(entry.startsAt, view.zone)}–${clockIn(entry.endsAt, view.zone)} ${shortName(day.date)}`}</span>
                    <i
                      className={ENTRY_BARS[entry.kind]}
                      aria-hidden="true"
                    ></i>
                    <span className="col grow l-g0-minw0">
                      <span className="sm b ell">
                        {ENTRY_LABELS[entry.kind]}
                      </span>
                      <span className="xs muted ell">
                        {`${formatInZone(entry.startsAt, entry.timezone ?? view.zone)} to ${formatInZone(entry.endsAt, entry.timezone ?? view.zone)}`}
                      </span>
                    </span>
                  </div>
                ))
              )}
            </section>
          ))}
        </div>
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
            <i className="lg w-lgopen" aria-hidden="true"></i>
            {ENTRY_LABELS.window}
          </span>
          <span className="grow"></span>
          <span className="subtle">{`Times in ${view.zone}`}</span>
        </div>
      </section>
      <Cluster>
        <ButtonLink variant="secondary" href="/attorney/schedule">
          Change your schedule
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
