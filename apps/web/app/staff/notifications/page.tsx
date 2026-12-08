// Staff notifications (DEV-001 release 6, pass 18d; the owner's direction:
// a staff notifications page with the list, what is still open, and
// filters).
//
// Rendered on the server for every request. Staff have no in-app
// notification records, so the page lists the work waiting in the caller's
// scope: one entry per queue the caller's grants open (the staff home's own
// surfaces and the database's own queue counts, exactly as the dashboard's
// tasks), each with its exact count, grouped by area and linking to its
// queue. An entry with work waiting is open. Nothing is stored and nothing is
// marked read. The query values read, area and show, only filter the list;
// the server checks both and anything else filters nothing.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveStaffHome } from "../../../src/application/staff-configuration.ts";
import { resolveStaffQueueCounts } from "../../../src/application/staff-dashboard.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { STAFF_DASHBOARD_SOURCES } from "../../../src/infrastructure/staff/staff-dashboard-adapter.ts";
import { AppForm, AppLink } from "../../../src/presentation/app-link.tsx";
import { dashboardTasks } from "../../../src/presentation/staff-dashboard-view.ts";
import {
  filteredStaffNotifications,
  STAFF_NOTIFICATION_AREA_LABELS,
  STAFF_NOTIFICATION_AREAS,
  staffNotificationFilterOf,
  staffNotificationsOf,
} from "../../../src/presentation/staff-notifications-view.ts";
import {
  Empty,
  Panel,
  Task,
  TaskList,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { refusalPage, StaffFrame } from "../frame.tsx";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

export default async function StaffNotificationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly area?: string | string[];
    readonly show?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/notifications", null, searchParams);
  const home = await resolveStaffHome(STAFF_CONFIGURATION_SOURCES);
  if (home.status !== "ready") {
    return refusalPage(home, "/staff/notifications", "Notifications");
  }
  const { area, show } = await searchParams;
  const filter = staffNotificationFilterOf(area, show);
  const counts = await resolveStaffQueueCounts(STAFF_DASHBOARD_SOURCES);
  const entries =
    counts === null
      ? null
      : staffNotificationsOf(dashboardTasks(counts, home.surfaces));
  const shown =
    entries === null ? [] : filteredStaffNotifications(entries, filter);
  const open = entries?.filter((entry) => entry.open).length ?? 0;
  const filtered = filter.area !== "" || filter.show !== "open";
  return (
    <StaffFrame
      title="Notifications"
      subtitle={
        entries === null
          ? "The work waiting in your scope."
          : `${open} ${open === 1 ? "queue has" : "queues have"} work waiting in your scope.`
      }
      lead={
        <p>
          Each entry is a queue your permissions open, with the exact number of
          items waiting. It clears itself when the work is done; nothing here
          needs to be marked as read.
        </p>
      }
    >
      <AppForm
        className="st-pol-filters"
        action="/staff/notifications"
        role="search"
        aria-label="Filter notifications"
      >
        <label className="st-pol-filter">
          <span>Area</span>
          <select className="selx" name="area" defaultValue={filter.area}>
            <option value="">All areas</option>
            {STAFF_NOTIFICATION_AREAS.map((value) => (
              <option key={value} value={value}>
                {STAFF_NOTIFICATION_AREA_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="st-pol-filter">
          <span>Show</span>
          <select className="selx" name="show" defaultValue={filter.show}>
            <option value="open">Open only</option>
            <option value="all">Everything in my scope</option>
          </select>
        </label>
        <span className="st-pol-filterbtns">
          <button className="btn btn-line btn-sm" type="submit">
            Show
          </button>
          {filtered ? (
            <AppLink
              className="btn btn-quiet btn-sm"
              href="/staff/notifications"
            >
              Clear filters
            </AppLink>
          ) : null}
        </span>
      </AppForm>
      <Panel id="staff-notifications-title" title="Work waiting">
        {entries === null ? (
          <p className="st-emd">
            The queues cannot be shown right now. Try again in a moment.
          </p>
        ) : shown.length === 0 ? (
          <Empty
            title={
              filter.show === "open"
                ? "Nothing is waiting for you right now."
                : "No queue in your scope matches this filter."
            }
          />
        ) : (
          STAFF_NOTIFICATION_AREAS.map((value) => {
            const inArea = shown.filter((entry) => entry.area === value);
            return inArea.length === 0 ? null : (
              <section
                key={value}
                className="st-ntf-area"
                aria-label={STAFF_NOTIFICATION_AREA_LABELS[value]}
              >
                <h3 className="st-h3">
                  {STAFF_NOTIFICATION_AREA_LABELS[value]}
                </h3>
                <TaskList>
                  {inArea.map((entry) => (
                    <Task
                      key={entry.id}
                      href={entry.href}
                      title={entry.open ? `${entry.title} · open` : entry.title}
                      description={entry.description}
                      count={entry.count}
                    />
                  ))}
                </TaskList>
              </section>
            );
          })
        )}
      </Panel>
    </StaffFrame>
  );
}
