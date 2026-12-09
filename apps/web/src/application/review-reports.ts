// Reports of published reviews (DEV-001). A review exists only for a
// completed consultation of its own client and is published only by staff;
// an attorney who believes a published review about them breaks the rules
// (inaccurate, abusive, not from a client, confidential, other) reports it
// with one fixed reason, and staff with the moderation capability see the
// reported reviews and can take them down. A report changes nothing about the
// review by itself, and no free text is taken or stored.
//
// Provider-neutral and strict: the database decides again (the attorney's own
// published review, one report each, the capability for the review's
// jurisdiction) and audits; anything unexpected is "unavailable".

import {
  attempt,
  portFrom,
  rowsOf,
  UNAVAILABLE,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import type { AttorneyPrincipalSource } from "./attorney-access.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import type { ServerSessionSource } from "./session.ts";
import {
  verifiedStaffWithAny,
  type ConfigurationSources,
} from "./staff-configuration.ts";
import {
  admittedAttorney,
  staffOffsetOf,
  staffPageOf,
  staffPageRows,
  type StaffPager,
} from "./workspace-support.ts";

export const REPORT_REASONS = Object.freeze([
  "inaccurate",
  "abusive",
  "not_a_client",
  "confidential",
  "other",
] as const);
export type ReportReason = (typeof REPORT_REASONS)[number];

const RATINGS = Object.freeze([1, 2, 3, 4, 5]);
const MAX_TEXT = 20000;
const MAX_OWN = 200;
const REPORT_OUTCOMES = Object.freeze([
  "reported",
  "unchanged",
  "invalid",
  "not_found",
]);

export type ReviewReportPort = {
  // attorney_published_reviews()
  readonly mine: () => Promise<RowsResult>;
  // attorney_report_review(review, reason): the text outcome.
  readonly report: (reviewId: string, reason: ReportReason) => Promise<unknown>;
  // staff_reported_reviews(offset)
  readonly reported: (offset: number) => Promise<RowsResult>;
};

export type AttorneyReportSources = {
  readonly session: ServerSessionSource;
  readonly attorney: AttorneyPrincipalSource;
  readonly port: () => Promise<ReviewReportPort | null>;
};

export type StaffReportSources = {
  readonly staff: ConfigurationSources;
  readonly port: () => Promise<ReviewReportPort | null>;
};

const isRating = (value: unknown): value is number =>
  RATINGS.includes(value as number);
const isText = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= MAX_TEXT);

export type ReportableReview = {
  readonly id: string;
  readonly rating: number;
  readonly text: string | null;
  readonly publishedAt: string;
  readonly reported: boolean;
};

function readMine(row: unknown): ReportableReview | null {
  const f = readExact(row, [
    "review_id",
    "rating",
    "review_text",
    "published_at",
    "reported",
  ]);
  const id = f?.get("review_id");
  const rating = f?.get("rating");
  const text = f?.get("review_text");
  const at = f?.get("published_at");
  const reported = f?.get("reported");
  if (
    !isUuid(id) ||
    !isRating(rating) ||
    !isText(text) ||
    !isTimestamp(at) ||
    typeof reported !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({ id, rating, text, publishedAt: at, reported });
}

export type ReportableReviewsView =
  | { readonly status: "ready"; readonly reviews: readonly ReportableReview[] }
  | Refusal;

export async function resolveReportableReviews(
  sources: AttorneyReportSources,
): Promise<ReportableReviewsView> {
  try {
    const access = await admittedAttorney(sources.session, sources.attorney);
    if (access !== "granted") {
      return access;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(port.mine));
    if (rows === null || rows.length > MAX_OWN) {
      return UNAVAILABLE;
    }
    const reviews = readRows(rows, readMine);
    return reviews === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", reviews });
  } catch {
    return UNAVAILABLE;
  }
}

export type ReportActionState =
  | { readonly status: "idle" }
  | { readonly status: "reported" | "invalid" | "not-found" }
  | Refusal;

export const INITIAL_REPORT_STATE: ReportActionState = Object.freeze({
  status: "idle",
});

const single = (formData: FormData, name: string): string | null => {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
};

// The attorney reports one of their own published reviews with a fixed
// reason and explicit confirmation.
export async function reportReview(
  sources: AttorneyReportSources,
  formData: unknown,
): Promise<ReportActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const review = single(formData, "review");
    const reason = single(formData, "reason");
    if (
      !isUuid(review) ||
      !isOneOf(REPORT_REASONS, reason) ||
      single(formData, "confirm") !== "yes"
    ) {
      return Object.freeze({ status: "invalid" });
    }
    const access = await admittedAttorney(sources.session, sources.attorney);
    if (access !== "granted") {
      return access;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const outcome = await attempt(() => port.report(review, reason));
    switch (outcome) {
      case "reported":
      case "unchanged":
        return Object.freeze({ status: "reported" });
      case "not_found":
        return Object.freeze({ status: "not-found" });
      case "invalid":
        return Object.freeze({ status: "invalid" });
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Staff: the reported reviews
// ---------------------------------------------------------------------------

export type ReportedReview = {
  readonly id: string;
  readonly jurisdictionId: string;
  readonly rating: number;
  readonly text: string | null;
  readonly submittedAt: string;
  readonly publishedAt: string;
  readonly reportCount: number;
  readonly reasons: readonly ReportReason[];
};

function readReported(row: unknown): ReportedReview | null {
  const f = readExact(row, [
    "review_id",
    "jurisdiction_id",
    "state",
    "rating",
    "review_text",
    "submitted_at",
    "published_at",
    "moderated_at",
    "report_count",
    "reasons",
  ]);
  const id = f?.get("review_id");
  const jurisdiction = f?.get("jurisdiction_id");
  const rating = f?.get("rating");
  const text = f?.get("review_text");
  const submitted = f?.get("submitted_at");
  const published = f?.get("published_at");
  const count = f?.get("report_count");
  const reasons = f?.get("reasons");
  if (
    !isUuid(id) ||
    !isUuid(jurisdiction) ||
    f?.get("state") !== "published" ||
    !isRating(rating) ||
    !isText(text) ||
    !isTimestamp(submitted) ||
    !isTimestamp(published) ||
    !isTimestamp(f?.get("moderated_at")) ||
    !Number.isSafeInteger(count) ||
    (count as number) < 1 ||
    typeof reasons !== "string"
  ) {
    return null;
  }
  const list = reasons.split(",");
  if (!list.every((reason) => isOneOf(REPORT_REASONS, reason))) {
    return null;
  }
  return Object.freeze({
    id,
    jurisdictionId: jurisdiction,
    rating,
    text,
    submittedAt: submitted,
    publishedAt: published,
    reportCount: count as number,
    reasons: Object.freeze(list as ReportReason[]),
  });
}

export type ReportedReviewsView =
  | {
      readonly status: "ready";
      readonly reviews: readonly ReportedReview[];
      readonly pager: StaffPager;
    }
  | Refusal;

export async function resolveReportedReviews(
  sources: StaffReportSources,
  pageValue: unknown,
): Promise<ReportedReviewsView> {
  try {
    const page = staffPageOf(pageValue);
    const staff = await verifiedStaffWithAny(sources.staff, "moderate_reviews");
    if (!("userId" in staff)) {
      return staff;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const read = staffPageRows(
      rowsOf(await attempt(() => port.reported(staffOffsetOf(page)))),
      readReported,
      page,
    );
    return read === null
      ? UNAVAILABLE
      : Object.freeze({
          status: "ready",
          reviews: read.rows,
          pager: read.pager,
        });
  } catch {
    return UNAVAILABLE;
  }
}

void REPORT_OUTCOMES;
