// Staff tools (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide which staff surfaces are
// listed: only those the caller holds a current grant for. The page only
// links to surfaces; each surface decides access again for itself and
// offers no action the caller cannot run. It reads no route parameter,
// query, header, or cookie of its own. MVP-001 S11 pass 2: the links are
// grouped by area (operations, attorneys, policy and launch, security and
// audit, clients, referrals, compliance, finance, system health); an area
// whose surfaces the caller holds none of is not shown.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, Staff.dc.html,
// the Dashboard).
//
// DEV-001 pass 6 (PASS6-SPEC §3.4): the design's dashboard over the
// database's exact figures: the headline figures, "Needs attention",
// upcoming consultations, the next 14 days, the task counts and the quiet
// Finance card, then the staff tools the caller holds. Each figure is read
// by staff_queue_counts, staff_dashboard_schedule or
// staff_marketplace_counts, which answer only within the caller's grants
// and scopes; a read that fails leaves only its own section "not available
// right now". No participant identity is shown (owner decision D5), no
// business figure is shown on the Finance card (D-A2), and the design's
// illustrative coverage and outcome charts are not built.

import type { Metadata } from "next";
import { connection } from "next/server";

import { jurisdictionLabel } from "../../src/application/operations-workspace.ts";
import { resolveStaffHome } from "../../src/application/staff-configuration.ts";
import {
  resolveStaffDashboard,
  scheduleShown,
} from "../../src/application/staff-dashboard.ts";
import { scheduleReadPathDrains } from "../../src/infrastructure/jobs/read-path-drain.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { STAFF_DASHBOARD_SOURCES } from "../../src/infrastructure/staff/staff-dashboard-adapter.ts";
import {
  SURFACE_AREAS,
  SURFACE_LINKS,
} from "../../src/presentation/staff-configuration-labels.ts";
import {
  ATTENTION_LIMIT,
  attentionRows,
  dashboardTasks,
  dashboardTiles,
  UPCOMING_HREF,
} from "../../src/presentation/staff-dashboard-view.ts";
import {
  AsOf,
  AttentionItem,
  FinanceCard,
  NotAvailable,
  TileNoteText,
  UpcomingItem,
} from "../../src/presentation/staff-dashboard.tsx";
import { ScheduleRibbon } from "../../src/presentation/staff-schedule-ribbon.tsx";
import {
  Empty,
  Metric,
  Metrics,
  Panel,
  PanelGrid,
  Task,
  TaskList,
} from "../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../account/gate.ts";
import { refusalPage, StaffFrame } from "./frame.tsx";

export const metadata: Metadata = {
  title: "Staff tools",
  robots: { index: false, follow: false },
};

export default async function StaffHomePage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff");
  const view = await resolveStaffHome(STAFF_CONFIGURATION_SOURCES);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff", "Staff tools");
  }
  // DEV-001 release 6 (pass 18b): the general backlog of due jobs, drained
  // after the response, bounded and throttled.
  await scheduleReadPathDrains();
  const surfaces = view.surfaces;
  const dashboard = await resolveStaffDashboard(
    STAFF_DASHBOARD_SOURCES,
    surfaces,
  );
  const now = Date.now();
  const nowText = new Date(now).toISOString();
  const names = (id: string) =>
    dashboard.jurisdictionNames.has(id)
      ? jurisdictionLabel(dashboard.jurisdictionNames, id)
      : null;
  const tiles = dashboardTiles(dashboard, surfaces, now);
  const counts =
    dashboard.counts !== null && dashboard.counts.kind === "ready"
      ? dashboard.counts.value
      : null;
  const tasks = dashboardTasks(counts, surfaces);
  const schedule = dashboard.schedule;
  const attention = attentionRows(dashboard, surfaces);
  const upcoming =
    schedule !== null && schedule.kind === "ready"
      ? schedule.value.items.filter((item) => item.kind === "consultation")
      : [];
  const ribbon =
    schedule !== null && schedule.kind === "ready"
      ? schedule.value.items.flatMap((item) =>
          item.startsAt === null
            ? []
            : [{ kind: item.kind, startsAt: item.startsAt }],
        )
      : [];
  const held = SURFACE_AREAS.map((area) =>
    area.surfaces.filter((surface) => surfaces.includes(surface)),
  ).flat();
  const attentionShown =
    scheduleShown(surfaces) ||
    counts?.has("consultations.outcome_due") === true;
  return (
    <StaffFrame
      title="Dashboard"
      subtitle="What needs attention in your scope, and the staff tools your current grants open."
      lead={<AsOf at={nowText} />}
    >
      {tiles.length === 0 ? null : (
        <Metrics label="At a glance" count={tiles.length as 1 | 2 | 3 | 4}>
          {tiles.map((tile) => (
            <Metric
              key={tile.id}
              label={tile.label}
              href={tile.href}
              value={
                tile.of === null ? (
                  tile.value
                ) : (
                  <>
                    {tile.value}
                    <small>{` of ${tile.of}`}</small>
                  </>
                )
              }
              note={<TileNoteText tile={tile} now={nowText} />}
            />
          ))}
        </Metrics>
      )}
      <PanelGrid>
        {attentionShown ? (
          <Panel
            id="st-na-h"
            title="Needs attention"
            meta={attention.length}
            link={
              surfaces.includes("referrals")
                ? { href: "/staff/referrals", label: "Open referrals" }
                : undefined
            }
            place="s7"
          >
            {schedule !== null && schedule.kind === "unavailable" ? (
              <NotAvailable />
            ) : attention.length === 0 ? (
              <Empty
                small
                title="Nothing needs attention in your scope"
                note="Items with a deadline appear here."
              />
            ) : (
              <ul className="st-na">
                {attention.slice(0, ATTENTION_LIMIT).map((row) => (
                  <AttentionItem
                    key={row.kind === "outcomes" ? "outcomes" : row.item.id}
                    row={row}
                    names={names}
                    now={now}
                  />
                ))}
              </ul>
            )}
          </Panel>
        ) : null}
        {surfaces.includes("consultations") ? (
          <Panel
            id="st-up-h"
            title="Upcoming consultations"
            meta={upcoming.length}
            link={{ href: UPCOMING_HREF, label: "Open bookings" }}
            place="s5"
          >
            {schedule !== null && schedule.kind === "unavailable" ? (
              <NotAvailable />
            ) : upcoming.length === 0 ? (
              <Empty
                small
                title="No upcoming consultations"
                note="Confirmed consultations appear here."
              />
            ) : (
              <ul className="st-up">
                {upcoming.slice(0, 5).map((item) => (
                  <UpcomingItem key={item.id} item={item} names={names} />
                ))}
              </ul>
            )}
          </Panel>
        ) : null}
        {schedule === null ? null : (
          <Panel
            id="st-cal-h"
            title="Next 14 days"
            meta="Confirmed consultations and requests awaiting a response"
            link={
              surfaces.includes("consultations")
                ? { href: UPCOMING_HREF, label: "Open bookings" }
                : undefined
            }
            place="s8"
          >
            {schedule.kind === "unavailable" ? (
              <NotAvailable />
            ) : (
              <ScheduleRibbon
                items={ribbon}
                now={nowText}
                note={
                  schedule.value.complete
                    ? undefined
                    : "Only the first 200 items are counted"
                }
              />
            )}
          </Panel>
        )}
        {dashboard.counts !== null &&
        dashboard.counts.kind === "unavailable" ? (
          <Panel id="st-tk-h" title="Applications & tasks" place="s4">
            <NotAvailable />
          </Panel>
        ) : tasks.length === 0 ? null : (
          <Panel id="st-tk-h" title="Applications & tasks" place="s4">
            <TaskList>
              {tasks.map((task) => (
                <Task
                  key={task.id}
                  href={task.href}
                  title={task.title}
                  description={task.description}
                  count={task.count}
                />
              ))}
            </TaskList>
          </Panel>
        )}
        {surfaces.includes("finance") ? <FinanceCard /> : null}
        {held.length === 0 ? (
          <section className="w-card st-panel s12" role="status">
            <Empty
              title="No staff tools available"
              note="This account does not hold a current capability for any staff tool. A staff profile alone grants none."
            />
          </section>
        ) : (
          <Panel id="staff-tools" title="Your staff tools" place="s12">
            <TaskList>
              {held.map((surface) => {
                const link = SURFACE_LINKS[surface];
                return (
                  <Task
                    key={surface}
                    href={link.href}
                    title={link.title}
                    description={link.summary}
                  />
                );
              })}
            </TaskList>
          </Panel>
        )}
      </PanelGrid>
    </StaffFrame>
  );
}
