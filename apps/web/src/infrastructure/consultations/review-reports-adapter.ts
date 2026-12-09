// Server-only review reports adapter (DEV-001).
//
// Builds the review report port for one request through the request-scoped,
// unprivileged server client (the publishable key and the request's own
// cookie session). Each database function is called by its literal name
// exactly once; no privileged credential is used; every call is bounded in
// time and anything that fails or is too slow is reported as unreadable.

import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import {
  REPORT_REASONS,
  type AttorneyReportSources,
  type ReportReason,
  type ReviewReportPort,
  type StaffReportSources,
} from "../../application/review-reports.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../requests/attorney-request-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../staff/staff-configuration-adapter.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

const OUTCOMES = Object.freeze([
  "reported",
  "unchanged",
  "invalid",
  "not_found",
]);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function outcomeOf(result: unknown): string {
  const data =
    result !== null && typeof result === "object"
      ? (result as { readonly data?: unknown; readonly error?: unknown })
      : null;
  return data !== null &&
    data.error === null &&
    typeof data.data === "string" &&
    OUTCOMES.includes(data.data)
    ? data.data
    : "unreadable";
}

export function createReviewReportPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<ReviewReportPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      mine: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("attorney_published_reviews")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      report: (reviewId: string, reason: ReportReason) =>
        ID.test(reviewId) && REPORT_REASONS.includes(reason)
          ? withinDeadline(
              async () =>
                outcomeOf(
                  await client.rpc("attorney_report_review", {
                    p_review_id: reviewId,
                    p_reason: reason,
                  }),
                ),
              "unreadable",
              deadlineMs,
            )
          : Promise.resolve("invalid"),
      reported: (offset: number) =>
        Number.isSafeInteger(offset) && offset >= 0 && offset <= 100000
          ? withinDeadline(
              async () =>
                rowsResultOf(
                  await client.rpc("staff_reported_reviews", {
                    p_offset: offset,
                  }),
                ),
              UNREADABLE_ROWS,
              deadlineMs,
            )
          : Promise.resolve(UNREADABLE_ROWS),
    } satisfies ReviewReportPort);
  };
}

const REVIEW_REPORT_PORT = createReviewReportPort();

export const ATTORNEY_REPORT_SOURCES: AttorneyReportSources = Object.freeze({
  session: ATTORNEY_REQUEST_SOURCES.session,
  attorney: ATTORNEY_REQUEST_SOURCES.attorney,
  port: REVIEW_REPORT_PORT,
});

export const STAFF_REPORT_SOURCES: StaffReportSources = Object.freeze({
  staff: STAFF_CONFIGURATION_SOURCES,
  port: REVIEW_REPORT_PORT,
});
