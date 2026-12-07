// The staff notifications (DEV-001 release 6, pass 18d; the owner's
// direction: a staff notifications page and bell).
//
// Staff have no in-app notification records (MVP-001 S10 keeps staff
// notifications out of scope), so the staff notifications are the work
// waiting in the caller's scope: one entry per dashboard task the caller's
// grants open (dashboardTasks, from the database's exact counts), grouped by
// the navigation's areas. An entry with work waiting is "open"; nothing is
// stored and nothing is marked read. Presentation only.

import type { PopoverEntry } from "./account-menu-view.ts";
import type { Task } from "./staff-dashboard-view.ts";

export const STAFF_NOTIFICATIONS_HREF = "/staff/notifications";

export const STAFF_NOTIFICATION_AREAS = Object.freeze([
  "people",
  "marketplace",
  "money",
  "settings",
] as const);
export type StaffNotificationArea = (typeof STAFF_NOTIFICATION_AREAS)[number];

export const STAFF_NOTIFICATION_AREA_LABELS: Readonly<
  Record<StaffNotificationArea, string>
> = Object.freeze({
  people: "People",
  marketplace: "Marketplace",
  money: "Money",
  settings: "Settings and system",
});

// Each dashboard task's area (an unknown task is under Settings and system).
const TASK_AREAS: Readonly<Record<string, StaffNotificationArea>> =
  Object.freeze({
    applications: "people",
    "practice-areas": "people",
    compliance: "people",
    outcomes: "marketplace",
    complaints: "marketplace",
    reviews: "marketplace",
    "operations-items": "marketplace",
    "payment-exceptions": "money",
    "data-requests": "settings",
    "break-glass": "settings",
    jobs: "settings",
    emails: "settings",
  });

export type StaffNotification = Task & {
  readonly area: StaffNotificationArea;
  readonly open: boolean;
};

export function staffNotificationsOf(
  tasks: readonly Task[],
): readonly StaffNotification[] {
  return Object.freeze(
    tasks.map((task) =>
      Object.freeze({
        ...task,
        area: TASK_AREAS[task.id] ?? "settings",
        open: task.count > 0,
      }),
    ),
  );
}

export type StaffNotificationFilter = {
  readonly area: StaffNotificationArea | "";
  readonly show: "open" | "all";
};

export function staffNotificationFilterOf(
  area: unknown,
  show: unknown,
): StaffNotificationFilter {
  return Object.freeze({
    area:
      typeof area === "string" &&
      (STAFF_NOTIFICATION_AREAS as readonly string[]).includes(area)
        ? (area as StaffNotificationArea)
        : "",
    show: show === "all" ? "all" : "open",
  });
}

export function filteredStaffNotifications(
  entries: readonly StaffNotification[],
  filter: StaffNotificationFilter,
): readonly StaffNotification[] {
  return entries.filter(
    (entry) =>
      (filter.area === "" || entry.area === filter.area) &&
      (filter.show === "all" || entry.open),
  );
}

// The bell's entries: the open ones, as the popover lists notifications
// (each opens its queue; "open" is drawn as unread).
export function staffPopoverEntriesOf(
  entries: readonly StaffNotification[],
  asOf: string,
): readonly PopoverEntry[] {
  return Object.freeze(
    entries
      .filter((entry) => entry.open)
      .map((entry) =>
        Object.freeze({
          id: entry.id,
          title: `${entry.title}: ${entry.count}`,
          createdAt: asOf,
          href: entry.href,
          unread: true,
          critical: false,
        }),
      ),
  );
}
