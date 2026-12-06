// The staff dashboard (DEV-001 pass 6, PASS6-SPEC §3; the owner's UI/UX
// design, Staff.dc.html, the Dashboard).
//
// Provider-neutral and injectable: each request hands in its own ports. The
// staff home's use case (resolveStaffHome) has already verified the caller
// and decided the surfaces it holds; this module reads the dashboard's three
// figures (staff_queue_counts, staff_dashboard_schedule and
// staff_marketplace_counts) and the jurisdictions' names, each strictly, and
// never refuses the page as a whole: a read that fails or answers anything
// unexpected leaves only its own section "not available right now". The
// database decides every count and row again for the caller (aal2, the
// capability and its scope); the schedule is read only for a caller holding
// consultation or referral operations and the marketplace counts only for
// the global operations grant. Identifiers, states, codes, counts and times
// only: no participant identity (owner decision D5). Nothing here writes.

import {
  jurisdictionNamesOf,
  type JurisdictionNames,
} from "./operations-workspace.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  UNAVAILABLE,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import {
  verifiedStaffWithAny,
  type ConfigurationSources,
  type StaffSurface,
} from "./staff-configuration.ts";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export type StaffDashboardReads = {
  // staff_queue_counts()
  readonly queueCounts: () => Promise<RowsResult>;
  // staff_dashboard_schedule(p_days)
  readonly schedule: (days: number) => Promise<RowsResult>;
  // staff_marketplace_counts()
  readonly marketplaceCounts: () => Promise<RowsResult>;
  // staff_jurisdiction_names() (the operations adapter's read)
  readonly jurisdictionNames: () => Promise<RowsResult>;
};

export type StaffDashboardSources = {
  readonly staff: ConfigurationSources;
  readonly reads: () => Promise<StaffDashboardReads | null>;
};

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

// Every queue the database answers, by section; a section is answered whole
// (zeros included) or not at all.
export const QUEUE_SECTIONS = Object.freeze({
  requests: ["requests.awaiting_attorney"],
  consultations: ["consultations.live", "consultations.outcome_due"],
  verification: ["verification.under_review"],
  practice_areas: [
    "practice_areas.waiting",
    "practice_areas.information_requested",
  ],
  complaints: [
    "complaints.opened",
    "complaints.in_review",
    "complaints.escalated",
  ],
  reviews: ["reviews.submitted"],
  data_requests: ["data_requests.submitted", "data_requests.in_review"],
  finance: ["finance.exceptions_open", "finance.disputes_open"],
  review_exceptions_compliance: ["review_exceptions.compliance"],
  review_exceptions_operations: ["review_exceptions.operations"],
  break_glass: ["break_glass.requested"],
  operations: ["operations.jobs_escalated", "operations.notifications_failed"],
} as const);

export type QueueName =
  (typeof QUEUE_SECTIONS)[keyof typeof QUEUE_SECTIONS][number];

export const QUEUE_NAMES: readonly QueueName[] = Object.freeze(
  Object.values(QUEUE_SECTIONS).flat(),
);

export const QUEUE_COLUMNS = Object.freeze(["queue", "value", "marker_at"]);

export type QueueCount = {
  readonly value: number;
  // The queue's marker time (its next deadline or oldest item), or null.
  readonly markerAt: string | null;
};

export type QueueCounts = ReadonlyMap<QueueName, QueueCount>;

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const isOptionalTimestamp = (value: unknown): value is string | null =>
  value === null || isTimestamp(value);

function readQueueRow(
  row: unknown,
): { readonly queue: QueueName; readonly count: QueueCount } | null {
  const f = readExact(row, QUEUE_COLUMNS);
  const queue = f?.get("queue");
  const value = f?.get("value");
  const markerAt = f?.get("marker_at");
  if (
    !isOneOf(QUEUE_NAMES, queue) ||
    !isCount(value) ||
    !isOptionalTimestamp(markerAt)
  ) {
    return null;
  }
  return { queue, count: Object.freeze({ value, markerAt }) };
}

// The queue counts, read strictly: known queues only, each at most once, and
// every queue of an answered section present; anything else, null.
export function queueCountsOf(rows: readonly unknown[]): QueueCounts | null {
  if (rows.length > QUEUE_NAMES.length) {
    return null;
  }
  const read = readRows(rows, readQueueRow);
  if (read === null) {
    return null;
  }
  const counts = new Map<QueueName, QueueCount>();
  for (const { queue, count } of read) {
    if (counts.has(queue)) {
      return null;
    }
    counts.set(queue, count);
  }
  for (const names of Object.values(QUEUE_SECTIONS)) {
    const present = names.filter((name) => counts.has(name)).length;
    if (present !== 0 && present !== names.length) {
      return null;
    }
  }
  return counts;
}

export const SCHEDULE_COLUMNS = Object.freeze([
  "item_kind",
  "item_id",
  "jurisdiction_id",
  "state",
  "request_path",
  "modality",
  "duration_minutes",
  "starts_at",
  "ends_at",
  "respond_by",
]);

// The schedule's days and its row cap (the database's own bounds).
export const SCHEDULE_DAYS = 14;
export const SCHEDULE_LIMIT = 200;

const CONSULTATION_STATES = Object.freeze([
  "live",
  "created",
  "scheduled",
  "ready",
] as const);
const REQUEST_PATHS = Object.freeze(["instant", "scheduled"] as const);
const MODALITY = /^[a-z][a-z0-9_]{0,63}$/;

export type ScheduleItem = {
  readonly kind: "consultation" | "request";
  readonly id: string;
  readonly jurisdictionId: string;
  readonly state: string;
  readonly path: "instant" | "scheduled";
  readonly modality: string;
  readonly durationMinutes: number | null;
  // The confirmed booking (a consultation) or the held slot (a request).
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  // A request's response deadline (null for a consultation).
  readonly respondBy: string | null;
};

function readScheduleRow(row: unknown): ScheduleItem | null {
  const f = readExact(row, SCHEDULE_COLUMNS);
  if (f === null) {
    return null;
  }
  const kind = f.get("item_kind");
  const id = f.get("item_id");
  const jurisdictionId = f.get("jurisdiction_id");
  const state = f.get("state");
  const path = f.get("request_path");
  const modality = f.get("modality");
  const duration = f.get("duration_minutes");
  const startsAt = f.get("starts_at");
  const endsAt = f.get("ends_at");
  const respondBy = f.get("respond_by");
  const stateFits =
    kind === "consultation"
      ? isOneOf(CONSULTATION_STATES, state) && respondBy === null
      : kind === "request" &&
        state === "awaiting_attorney" &&
        isOptionalTimestamp(respondBy);
  if (
    !stateFits ||
    !isUuid(id) ||
    !isUuid(jurisdictionId) ||
    !isOneOf(REQUEST_PATHS, path) ||
    typeof modality !== "string" ||
    !MODALITY.test(modality) ||
    !(
      duration === null ||
      (Number.isSafeInteger(duration) && (duration as number) > 0)
    ) ||
    !isOptionalTimestamp(startsAt) ||
    !isOptionalTimestamp(endsAt) ||
    (startsAt === null) !== (endsAt === null)
  ) {
    return null;
  }
  return Object.freeze({
    kind: kind as ScheduleItem["kind"],
    id,
    jurisdictionId,
    state: state as string,
    path,
    modality,
    durationMinutes: duration as number | null,
    startsAt,
    endsAt,
    respondBy: respondBy as string | null,
  });
}

export function scheduleOf(
  rows: readonly unknown[],
): readonly ScheduleItem[] | null {
  if (rows.length > SCHEDULE_LIMIT) {
    return null;
  }
  const items = readRows(rows, readScheduleRow);
  if (items === null) {
    return null;
  }
  const ids = new Set(items.map((item) => `${item.kind}:${item.id}`));
  return ids.size === items.length ? Object.freeze([...items]) : null;
}

export const MARKETPLACE_COLUMNS = Object.freeze([
  "jurisdiction_id",
  "listed",
  "available_now",
  "scheduled",
]);

export type MarketplaceCount = {
  readonly listed: number;
  readonly availableNow: number;
  readonly scheduled: number;
};

export type MarketplaceCounts = {
  readonly jurisdictions: ReadonlyMap<string, MarketplaceCount>;
  // Distinct attorneys over every listed jurisdiction.
  readonly total: MarketplaceCount;
};

function readMarketplaceRow(row: unknown): {
  readonly jurisdictionId: string | null;
  readonly count: MarketplaceCount;
} | null {
  const f = readExact(row, MARKETPLACE_COLUMNS);
  const jurisdictionId = f?.get("jurisdiction_id");
  const listed = f?.get("listed");
  const availableNow = f?.get("available_now");
  const scheduled = f?.get("scheduled");
  if (
    !(jurisdictionId === null || isUuid(jurisdictionId)) ||
    !isCount(listed) ||
    !isCount(availableNow) ||
    !isCount(scheduled) ||
    availableNow > listed ||
    scheduled > listed
  ) {
    return null;
  }
  return {
    jurisdictionId,
    count: Object.freeze({ listed, availableNow, scheduled }),
  };
}

// The marketplace counts: the listed jurisdictions' rows, then exactly one
// total row (the last).
export function marketplaceCountsOf(
  rows: readonly unknown[],
): MarketplaceCounts | null {
  if (rows.length === 0 || rows.length > 101) {
    return null;
  }
  const read = readRows(rows, readMarketplaceRow);
  if (read === null) {
    return null;
  }
  const total = read[read.length - 1];
  const jurisdictions = new Map<string, MarketplaceCount>();
  for (const entry of read.slice(0, -1)) {
    if (
      entry.jurisdictionId === null ||
      jurisdictions.has(entry.jurisdictionId)
    ) {
      return null;
    }
    jurisdictions.set(entry.jurisdictionId, entry.count);
  }
  return total.jurisdictionId === null
    ? Object.freeze({ jurisdictions, total: total.count })
    : null;
}

// ---------------------------------------------------------------------------
// The dashboard
// ---------------------------------------------------------------------------

// A section of the page: not shown (null), not available right now, or read.
export type Section<T> =
  | null
  | { readonly kind: "unavailable" }
  | { readonly kind: "ready"; readonly value: T };

const SECTION_UNAVAILABLE = Object.freeze({ kind: "unavailable" } as const);

function sectionOf<T>(value: T | null): Section<T> {
  return value === null
    ? SECTION_UNAVAILABLE
    : Object.freeze({ kind: "ready", value });
}

export type ScheduleView = {
  readonly items: readonly ScheduleItem[];
  // False when the database's row cap was reached (later rows not read).
  readonly complete: boolean;
};

export type StaffDashboard = {
  readonly counts: Section<QueueCounts>;
  readonly schedule: Section<ScheduleView>;
  readonly marketplace: Section<MarketplaceCounts>;
  // The jurisdictions' names (empty when unreadable: rows then show none).
  readonly jurisdictionNames: JurisdictionNames;
};

async function rowsFrom(
  call: () => Promise<RowsResult>,
): Promise<readonly unknown[] | null> {
  return rowsOf(await attempt(call));
}

// Whether the caller's surfaces open the schedule (consultations or
// referrals) and the marketplace counts (operations).
export const scheduleShown = (surfaces: readonly StaffSurface[]) =>
  surfaces.includes("consultations") || surfaces.includes("referrals");
export const marketplaceShown = (surfaces: readonly StaffSurface[]) =>
  surfaces.includes("operations");

export async function resolveStaffDashboard(
  sources: StaffDashboardSources,
  surfaces: readonly StaffSurface[],
): Promise<StaffDashboard> {
  const reads = await portFrom(sources.reads);
  if (reads === null) {
    return Object.freeze({
      counts: SECTION_UNAVAILABLE,
      schedule: scheduleShown(surfaces) ? SECTION_UNAVAILABLE : null,
      marketplace: marketplaceShown(surfaces) ? SECTION_UNAVAILABLE : null,
      jurisdictionNames: new Map(),
    });
  }
  const [counts, schedule, marketplace, names] = await Promise.all([
    rowsFrom(() => reads.queueCounts()),
    scheduleShown(surfaces)
      ? rowsFrom(() => reads.schedule(SCHEDULE_DAYS))
      : Promise.resolve(undefined),
    marketplaceShown(surfaces)
      ? rowsFrom(() => reads.marketplaceCounts())
      : Promise.resolve(undefined),
    scheduleShown(surfaces)
      ? jurisdictionNamesOf(() => reads.jurisdictionNames())
      : Promise.resolve(null),
  ]);
  const items = schedule == null ? null : scheduleOf(schedule);
  return Object.freeze({
    counts: sectionOf(counts === null ? null : queueCountsOf(counts)),
    schedule:
      schedule === undefined
        ? null
        : sectionOf(
            items === null
              ? null
              : Object.freeze({
                  items,
                  complete: items.length < SCHEDULE_LIMIT,
                }),
          ),
    marketplace:
      marketplace === undefined
        ? null
        : sectionOf(
            marketplace === null ? null : marketplaceCountsOf(marketplace),
          ),
    jurisdictionNames: names ?? new Map(),
  });
}

// ---------------------------------------------------------------------------
// Upcoming and live consultations (/staff/consultations?view=upcoming)
// ---------------------------------------------------------------------------

export type UpcomingView =
  | Refusal
  | {
      readonly status: "ready";
      readonly items: readonly ScheduleItem[];
      readonly complete: boolean;
      readonly jurisdictionNames: JurisdictionNames;
    };

// The upcoming and live consultations of the next 14 days, for a holder of
// consultation operations in some scope (the database lists only the
// jurisdictions the caller holds it for).
export async function resolveUpcomingConsultations(
  sources: StaffDashboardSources,
): Promise<UpcomingView> {
  try {
    const staff = await verifiedStaffWithAny(
      sources.staff,
      "manage_consultation_operations",
    );
    if (!("userId" in staff)) {
      return staff;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const [rows, names] = await Promise.all([
      rowsFrom(() => reads.schedule(SCHEDULE_DAYS)),
      jurisdictionNamesOf(() => reads.jurisdictionNames()),
    ]);
    const items = rows === null ? null : scheduleOf(rows);
    if (items === null) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      items: Object.freeze(
        items.filter((item) => item.kind === "consultation"),
      ),
      complete: items.length < SCHEDULE_LIMIT,
      jurisdictionNames: names ?? new Map(),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 release 6 (pass 18d): only the queue counts (staff_queue_counts,
// which answers within the caller's own grants and scopes), for the staff
// notifications page and bell; null when they could not be read.
export async function resolveStaffQueueCounts(
  sources: StaffDashboardSources,
): Promise<QueueCounts | null> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return null;
    }
    const rows = await rowsFrom(() => reads.queueCounts());
    return rows === null ? null : queueCountsOf(rows);
  } catch {
    return null;
  }
}
