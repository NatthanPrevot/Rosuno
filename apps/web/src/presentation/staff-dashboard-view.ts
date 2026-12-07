// The staff dashboard's figures, tasks and rows (DEV-001 pass 6, PASS6-SPEC
// §3.4; the owner's UI/UX design, Staff.dc.html, the Dashboard).
//
// Pure functions from what the dashboard's use case read and the surfaces
// the caller holds to what the page shows: the headline figures (the first
// four the caller holds, in the design's order, then the fallbacks), the
// "Needs attention" rows, the task counts and the upcoming consultations.
// Every figure is an exact count the database answered; a figure or task is
// shown only when its queue was answered and the caller holds the surface
// it links to (each page decides access again for itself). No participant
// identity is read or shown (owner decision D5); nothing is stored or sent.

import type {
  QueueCounts,
  QueueName,
  ScheduleItem,
  StaffDashboard,
} from "../application/staff-dashboard.ts";
import type { StaffSurface } from "../application/staff-configuration.ts";

export const UPCOMING_HREF = "/staff/consultations?view=upcoming";
// DEV-001 pass 16c: the bookings page's list of requests awaiting an
// attorney's response, and the approved attorneys.
export const AWAITING_HREF = "/staff/consultations?view=awaiting";
export const APPROVED_HREF = "/staff/attorneys?section=approved";

export type TileNote =
  | { readonly kind: "text"; readonly text: string }
  // "Next deadline <time>" or "No deadline recorded".
  | { readonly kind: "deadline"; readonly at: string | null }
  // "N later today · M tomorrow", in the viewer's zone.
  | { readonly kind: "upcoming"; readonly starts: readonly string[] };

export type Tile = {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  // "of {listed}" after the value, where the design has it.
  readonly of: number | null;
  readonly note: TileNote;
  readonly href: string;
};

const ready = <T>(
  section: { readonly kind: string; readonly value?: T } | null,
) =>
  section !== null && section.kind === "ready" ? (section.value as T) : null;

function total(
  counts: QueueCounts | null,
  names: readonly QueueName[],
): number | null {
  if (counts === null) {
    return null;
  }
  let sum = 0;
  for (const name of names) {
    const count = counts.get(name);
    if (count === undefined) {
      return null;
    }
    sum += count.value;
  }
  return sum;
}

// The consultations of the schedule starting from now (the server's clock).
export function upcomingConsultations(
  items: readonly ScheduleItem[],
  now: number,
): readonly ScheduleItem[] {
  return items.filter(
    (item) =>
      item.kind === "consultation" &&
      item.startsAt !== null &&
      Date.parse(item.startsAt) >= now,
  );
}

// The headline figures: the first four the caller holds, in the design's
// order, then the fallbacks in theirs.
// DEV-001 release 5, pass 16c (the owner's directive): each figure links to
// the filtered list it counts (the requests awaiting an attorney's response
// on the bookings page when the caller holds it, the approved attorneys for
// the Talk Now figure), and a figure of zero says what zero means.
export function dashboardTiles(
  dashboard: StaffDashboard,
  surfaces: readonly StaffSurface[],
  now: number,
): readonly Tile[] {
  const counts = ready<QueueCounts>(dashboard.counts);
  const schedule = ready<{
    readonly items: readonly ScheduleItem[];
    readonly complete: boolean;
  }>(dashboard.schedule);
  const marketplace = ready<{
    readonly total: {
      readonly listed: number;
      readonly availableNow: number;
      readonly scheduled: number;
    };
  }>(dashboard.marketplace);
  const holds = (surface: StaffSurface) => surfaces.includes(surface);
  const tiles: Tile[] = [];
  const awaiting = counts?.get("requests.awaiting_attorney");
  if (awaiting !== undefined && holds("referrals")) {
    tiles.push({
      id: "awaiting",
      label: "Awaiting attorney response",
      value: awaiting.value,
      of: null,
      note:
        awaiting.value === 0
          ? { kind: "text", text: "No request is waiting for an attorney" }
          : { kind: "deadline", at: awaiting.markerAt },
      href: holds("consultations") ? AWAITING_HREF : "/staff/referrals",
    });
  }
  if (schedule !== null && schedule.complete && holds("consultations")) {
    const starts = upcomingConsultations(schedule.items, now).map(
      (item) => item.startsAt as string,
    );
    tiles.push({
      id: "upcoming",
      label: "Upcoming consultations",
      value: starts.length,
      of: null,
      note:
        starts.length === 0
          ? {
              kind: "text",
              text: "No confirmed consultation in the next 14 days",
            }
          : { kind: "upcoming", starts },
      href: UPCOMING_HREF,
    });
  }
  const live = counts?.get("consultations.live");
  if (live !== undefined && holds("consultations")) {
    tiles.push({
      id: "live",
      label: "In progress now",
      value: live.value,
      of: null,
      note: {
        kind: "text",
        text: live.value > 0 ? "Live now" : "No consultation is live",
      },
      href: UPCOMING_HREF,
    });
  }
  if (marketplace !== null) {
    const { listed, availableNow, scheduled } = marketplace.total;
    tiles.push({
      id: "talk-now",
      label: "Available for Talk Now",
      value: availableNow,
      of: listed,
      note: {
        kind: "text",
        text:
          listed === 0
            ? "No attorney is listed yet"
            : availableNow === 0
              ? `No listed attorney is available right now · ${scheduled} take scheduled requests`
              : `${scheduled} take scheduled requests`,
      },
      href: holds("verification") ? APPROVED_HREF : "/staff/operations",
    });
  }
  const fallbacks: readonly [
    string,
    string,
    readonly QueueName[],
    StaffSurface,
    string,
    string,
    string,
  ][] = [
    [
      "applications",
      "Applications to review",
      ["verification.under_review"],
      "verification",
      "/staff/verification",
      "Attorney profiles under review",
      "No application is waiting for review",
    ],
    [
      "complaints",
      "Complaints open",
      ["complaints.opened", "complaints.in_review", "complaints.escalated"],
      "complaints",
      "/staff/complaints",
      "Opened, in review or escalated",
      "No complaint is open",
    ],
    [
      "payment-exceptions",
      "Payment exceptions",
      ["finance.exceptions_open"],
      "finance",
      "/staff/finance/exceptions",
      "Open financial exceptions",
      "No payment exception is open",
    ],
    [
      "data-requests",
      "Data requests open",
      ["data_requests.submitted", "data_requests.in_review"],
      "data-requests",
      "/staff/data-requests",
      "Submitted or in review",
      "No data request is waiting",
    ],
  ];
  for (const [id, label, names, surface, href, note, zero] of fallbacks) {
    const value = total(counts, names);
    if (value !== null && holds(surface)) {
      tiles.push({
        id,
        label,
        value,
        of: null,
        note: { kind: "text", text: value === 0 ? zero : note },
        href,
      });
    }
  }
  return Object.freeze(tiles.slice(0, 4));
}

export type Task = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly count: number;
  readonly href: string;
};

// One task per answered queue whose surface the caller holds, with its
// exact count.
export function dashboardTasks(
  counts: QueueCounts | null,
  surfaces: readonly StaffSurface[],
): readonly Task[] {
  if (counts === null) {
    return Object.freeze([]);
  }
  const holds = (surface: StaffSurface) => surfaces.includes(surface);
  const value = (name: QueueName) => counts.get(name)?.value ?? 0;
  const definitions: readonly [
    string,
    string,
    readonly QueueName[],
    StaffSurface | null,
    string,
    () => string,
  ][] = [
    [
      "applications",
      "Applications to review",
      ["verification.under_review"],
      "verification",
      "/staff/verification",
      () => "Attorney profiles under review",
    ],
    [
      "practice-areas",
      "Practice-area requests",
      ["practice_areas.waiting"],
      "verification",
      "/staff/verification/practice-areas",
      () =>
        `${value("practice_areas.information_requested")} waiting for the attorney's information`,
    ],
    [
      "outcomes",
      "Outcome can be recorded",
      ["consultations.outcome_due"],
      "consultations",
      "/staff/consultations",
      () => "Consultations whose outcome window is open",
    ],
    [
      "complaints",
      "Complaints",
      ["complaints.opened", "complaints.in_review", "complaints.escalated"],
      "complaints",
      "/staff/complaints",
      () => `${value("complaints.escalated")} escalated`,
    ],
    [
      "reviews",
      "Reviews to moderate",
      ["reviews.submitted"],
      "reviews",
      "/staff/reviews",
      () => "Submitted client reviews",
    ],
    [
      "data-requests",
      "Data requests",
      ["data_requests.submitted", "data_requests.in_review"],
      "data-requests",
      "/staff/data-requests",
      () => `${value("data_requests.in_review")} in review`,
    ],
    [
      "payment-exceptions",
      "Payment exceptions and disputes",
      ["finance.exceptions_open"],
      "finance",
      "/staff/finance/exceptions",
      // DEV-001 release 6 (pass 18d): one dispute is said in the singular.
      () =>
        value("finance.disputes_open") === 1
          ? "1 dispute"
          : `${value("finance.disputes_open")} disputes`,
    ],
    [
      "compliance",
      "Compliance review items",
      ["review_exceptions.compliance"],
      "compliance",
      "/staff/compliance",
      () => "Open compliance review items",
    ],
    [
      "operations-items",
      "Operations review items",
      ["review_exceptions.operations"],
      "consultations",
      "/staff/consultations",
      () => "Open operations review items",
    ],
    [
      "break-glass",
      "Break-glass approvals",
      ["break_glass.requested"],
      "break-glass",
      "/staff/break-glass",
      () => "Requests waiting for a decision",
    ],
    [
      "jobs",
      "Escalated jobs",
      ["operations.jobs_escalated"],
      null,
      holds("jobs") ? "/staff/jobs" : "/staff/operations",
      () => "Jobs that stopped retrying",
    ],
    [
      "emails",
      "Undelivered emails",
      ["operations.notifications_failed"],
      "operations",
      "/staff/operations",
      () => "Email notifications that failed permanently",
    ],
  ];
  const tasks: Task[] = [];
  for (const [id, title, names, surface, href, description] of definitions) {
    const count = total(counts, names);
    const opens =
      surface === null ? holds("jobs") || holds("operations") : holds(surface);
    if (count !== null && opens) {
      tasks.push({ id, title, description: description(), count, href });
    }
  }
  return Object.freeze(tasks);
}

export type AttentionRow =
  | { readonly kind: "request"; readonly item: ScheduleItem }
  | { readonly kind: "live"; readonly item: ScheduleItem }
  | { readonly kind: "outcomes"; readonly count: number };

export const ATTENTION_LIMIT = 8;

// What needs attention: requests by their response deadline (soonest
// first; none recorded last), then live consultations, then the outcomes
// that can be recorded. All of them, for the panel's count; the page shows
// the first eight.
export function attentionRows(
  dashboard: StaffDashboard,
  surfaces: readonly StaffSurface[],
): readonly AttentionRow[] {
  const counts = ready<QueueCounts>(dashboard.counts);
  const schedule = ready<{ readonly items: readonly ScheduleItem[] }>(
    dashboard.schedule,
  );
  const rows: AttentionRow[] = [];
  if (schedule !== null) {
    const requests = schedule.items
      .filter((item) => item.kind === "request")
      .map((item, order) => ({ item, order }))
      .sort((a, b) => {
        const x =
          a.item.respondBy === null ? Infinity : Date.parse(a.item.respondBy);
        const y =
          b.item.respondBy === null ? Infinity : Date.parse(b.item.respondBy);
        return x === y ? a.order - b.order : x < y ? -1 : 1;
      });
    for (const { item } of requests) {
      rows.push({ kind: "request", item });
    }
    for (const item of schedule.items) {
      if (item.kind === "consultation" && item.state === "live") {
        rows.push({ kind: "live", item });
      }
    }
  }
  const outcomes = counts?.get("consultations.outcome_due");
  if (
    outcomes !== undefined &&
    outcomes.value > 0 &&
    surfaces.includes("consultations")
  ) {
    rows.push({ kind: "outcomes", count: outcomes.value });
  }
  return Object.freeze(rows);
}
