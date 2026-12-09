// Reviews attorneys reported (DEV-001). Rendered on the server for every
// request. The step-up gate comes first (aal2); access then needs
// moderate_reviews in some scope, and the database lists only the published
// reviews reported by the attorney they are about, in the jurisdictions the
// caller holds the capability for: the rating, the text, the number of
// reports and their fixed reasons; never a client, an attorney or a
// consultation. A reported review stays published until a moderator takes it
// down; nothing is removed automatically.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveReportedReviews } from "../../../../src/application/review-reports.ts";
import { STAFF_REPORT_SOURCES } from "../../../../src/infrastructure/consultations/review-reports-adapter.ts";
import { RATING_LABELS } from "../../../../src/presentation/completion-labels.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import { RecordedNotice } from "../../../../src/presentation/recorded-notice.tsx";
import { REPORT_REASON_LABELS } from "../../../../src/presentation/review-report-labels.ts";
import {
  Empty,
  Note,
  PagerRow,
  Pill,
  TabLinks,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage, StaffFrame } from "../../frame.tsx";
import { ModerationForm } from "../forms.tsx";

export const metadata: Metadata = {
  title: "Reported reviews",
  robots: { index: false, follow: false },
};

const BASE = "/staff/reviews/reported";

export default async function ReportedReviewsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/reviews/reported",
    null,
    searchParams,
  );
  const { page } = await searchParams;
  const view = await resolveReportedReviews(STAFF_REPORT_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, BASE, "Reported reviews");
  }
  return (
    <StaffFrame
      title="Support"
      subtitle="Published reviews an attorney has reported."
      lead={
        <p>
          A report asks you to look again; it does not remove the review. Read
          the review, then leave it published or take it down.
        </p>
      }
      local
    >
      <RecordedNotice />
      <TabLinks
        label="Review lists"
        links={[
          { href: "/staff/reviews?state=submitted", label: "All reviews" },
          { href: BASE, label: "Reported by attorneys" },
        ]}
        current={BASE}
      />
      {view.reviews.length === 0 ? (
        <section className="st-listbox" aria-label="Reported reviews">
          <Empty
            title={
              view.pager.page === 1
                ? "No published review is reported."
                : "There are no reviews on this page."
            }
          />
        </section>
      ) : (
        view.reviews.map((review) => (
          <section
            key={review.id}
            className="w-card st-panel"
            aria-labelledby={`reported-${review.id}`}
          >
            <div className="st-ptop">
              <h2 className="st-h2" id={`reported-${review.id}`}>
                {`Rating: ${RATING_LABELS[review.rating as 1 | 2 | 3 | 4 | 5]}`}
              </h2>
              <span className="grow"></span>
              <Pill tone="warning">
                {review.reportCount === 1
                  ? "Reported once"
                  : `Reported ${review.reportCount} times`}
              </Pill>
            </div>
            {review.text === null ? (
              <p className="st-emd">No text.</p>
            ) : (
              <Note>{review.text}</Note>
            )}
            <p className="st-emd">
              {"Reasons given: "}
              {review.reasons
                .map((reason) => REPORT_REASON_LABELS[reason])
                .join("; ")}
              {". Published "}
              <LocalTime at={review.publishedAt} />
            </p>
            <ModerationForm review={review.id} state="published" />
          </section>
        ))
      )}
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of this list.`}
          previous={
            view.pager.page > 1 ? `${BASE}?page=${view.pager.page - 1}` : null
          }
          next={
            view.pager.hasNext ? `${BASE}?page=${view.pager.page + 1}` : null
          }
        />
      )}
    </StaffFrame>
  );
}
