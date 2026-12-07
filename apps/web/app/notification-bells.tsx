// The notification bells of the signed-in areas (DEV-001 release 6, pass
// 18b; the owner's direction: the bell opens the latest notifications with
// unread marks and "View all").
//
// Server-only. Each bell reads, through the notification center's own use
// cases (the verified client, or the attorney principal and the database's
// aal2 rule), the count of the account's own unread in-app Notifications and
// the newest the center shows, at once, and hands them to the popover. With
// no count there is no bell (as before); with a count but no list the
// popover says the list cannot be shown. Each is streamed on its own by its
// caller (Suspense), so no page waits for it. Nothing is marked read here.

import {
  resolveAttorneyNotifications,
  resolveAttorneyUnreadCount,
  resolveClientNotifications,
  resolveClientUnreadCount,
} from "../src/application/notification-center.ts";
import {
  ATTORNEY_CENTER_SOURCES,
  CLIENT_CENTER_SOURCES,
} from "../src/infrastructure/communications/communication-adapter.ts";
import { resolveStaffHome } from "../src/application/staff-configuration.ts";
import { resolveStaffQueueCounts } from "../src/application/staff-dashboard.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../src/infrastructure/staff/staff-configuration-adapter.ts";
import { STAFF_DASHBOARD_SOURCES } from "../src/infrastructure/staff/staff-dashboard-adapter.ts";
import { popoverEntriesOf } from "../src/presentation/account-menu-view.ts";
import { NotificationPopover } from "../src/presentation/notification-popover.tsx";
import { dashboardTasks } from "../src/presentation/staff-dashboard-view.ts";
import {
  STAFF_NOTIFICATIONS_HREF,
  staffNotificationsOf,
  staffPopoverEntriesOf,
} from "../src/presentation/staff-notifications-view.ts";

export async function ClientBell({
  variant = "header",
}: {
  readonly variant?: "header" | "strip";
}) {
  const [unread, center] = await Promise.all([
    resolveClientUnreadCount(CLIENT_CENTER_SOURCES),
    resolveClientNotifications(CLIENT_CENTER_SOURCES),
  ]);
  return unread.status === "ready" ? (
    <NotificationPopover
      href="/client/notifications"
      unread={unread.unread}
      entries={
        center.status === "ready"
          ? popoverEntriesOf(
              center.entries,
              unread.unread,
              "/client/notifications",
            )
          : null
      }
      variant={variant}
    />
  ) : null;
}

export async function AttorneyBell({
  variant = "strip",
}: {
  readonly variant?: "header" | "strip";
}) {
  const [unread, center] = await Promise.all([
    resolveAttorneyUnreadCount(ATTORNEY_CENTER_SOURCES),
    resolveAttorneyNotifications(ATTORNEY_CENTER_SOURCES),
  ]);
  return unread.status === "ready" ? (
    <NotificationPopover
      href="/attorney/notifications"
      unread={unread.unread}
      entries={
        center.status === "ready"
          ? popoverEntriesOf(
              center.entries,
              unread.unread,
              "/attorney/notifications",
            )
          : null
      }
      variant={variant}
    />
  ) : null;
}

// DEV-001 release 6 (pass 18d): the staff bell. Staff have no in-app
// notification records, so it counts the queues with work waiting in the
// caller's scope (the staff home's surfaces and the database's own queue
// counts, as the dashboard's tasks) and lists them as "open"; nothing is
// stored or marked read. With no answer there is no bell.
export async function StaffBell() {
  const home = await resolveStaffHome(STAFF_CONFIGURATION_SOURCES);
  if (home.status !== "ready") {
    return null;
  }
  const counts = await resolveStaffQueueCounts(STAFF_DASHBOARD_SOURCES);
  if (counts === null) {
    return null;
  }
  const entries = staffNotificationsOf(dashboardTasks(counts, home.surfaces));
  const open = entries.filter((entry) => entry.open).length;
  return (
    <NotificationPopover
      href={STAFF_NOTIFICATIONS_HREF}
      unread={open}
      entries={staffPopoverEntriesOf(entries, new Date().toISOString())}
      variant="strip"
      unreadLabel="Open"
    />
  );
}
