// Staff review of one attorney's application and records (P3-003).
//
// Rendered on the server for every request. The route segment only names
// which attorney to look at: a fresh Staff identity and the database's own
// verification scope predicate decide access, every record shown is read
// through the reviewer's own session under the row policies, and an
// attorney outside that scope looks exactly like one that does not exist.
// Current assessments are computed for display and never persisted; a
// determination is recorded only when a reviewer explicitly asks for one.
// MVP-001 S3: a finding whose source is an uploaded document offers its
// download, which the server authorizes again for each request.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Applications &
// verification record): the design's record panel with the application,
// the professional records and their evidence, the current assessment
// (shown, never recorded), the recorded determinations and the history,
// each with its unchanged forms.
//
// DEV-001 (journey fixes, S-APP-2): a "What remains before listing" block,
// per jurisdiction of the records in scope, from the data this page already
// read: the profile stage (when in scope), whether a licence there has a
// recorded source check, whether a practice area there is authorised, and the
// current assessment's result, each line linking to where it is decided;
// offers and hours are set by the attorney. A "Recorded" notice stays in view
// after any change on the page (hosted-test D5).
//
// DEV-001 pass 5 (Feature 4): a "Profile photo" block (with the profile in
// scope): the attorney's photo, previewed privately through the photo route,
// its state, and Approve and Reject while it waits for review.
//
// DEV-001 hosted E2E r116 R9: every time on the record (evidence retrieval,
// the assessment's as-of instant, the recorded determinations and the
// application history) is shown as its exact UTC minute (instantShown), the
// audit record's own time, never as a raw ISO string.
//
// DEV-001 release 4 (approved but not listed): "What remains before listing"
// follows the directory's own rule from what this page already computed: the
// licence line is met only when the current assessment's licence factor is
// (with each licence's own reason and a link to that licence's finding form),
// the policy, insurance and discipline lines likewise, the practice-area line
// says it matters for practice-area filters only, and a "Listed now" line
// gives the public profile read exactly as a visitor's page makes it. Listing
// never uses a recorded determination, and the note says so. The factor
// tables show each record's own outcome and reason, and a licence's finding
// form chooses its reported status from the policy's own lists.
//
// DEV-001 release 4 (pass 15a): the record itself is drawn by record.tsx,
// the same record panel the review queue opens beside its list
// (/staff/verification?record=); this page keeps its own address, gate and
// refusals and draws that record on its own page.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveStaffReview } from "../../../../src/application/staff-verification.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../../src/infrastructure/staff/staff-verification-adapter.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import {
  DenyCard,
  StaffBody,
  StaffHeader,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { ApplicationRecord, applicationRecordData } from "../record.tsx";

export const metadata: Metadata = {
  title: "Verification review",
  robots: { index: false, follow: false },
};

const TITLE_ID = "staff-review-title";

const BACK = { href: "/staff/verification", label: "Back to the queue" };

export default async function StaffReviewPage({
  params,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/verification/[attorney]", params);
  const { attorney } = await params;
  const view = await resolveStaffReview(STAFF_VERIFICATION_SOURCES, attorney);
  if (view.status === "sign-in-required") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Sign in to continue" />
        <StaffBody>
          <DenyCard
            pill="Signed out"
            tone="neutral"
            role="status"
            links={
              <AppLink
                className="btn btn-ink btn-sm"
                href={`/sign-in?continuation=%2Fstaff%2Fverification%2F${encodeURIComponent(attorney)}`}
              >
                Sign in
              </AppLink>
            }
          >
            Verification review is available only to signed-in staff.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "denied") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Review not available" />
        <StaffBody>
          <DenyCard
            pill="Not available"
            tone="warning"
            role="status"
            links={
              <AppLink className="btn btn-line btn-sm" href={BACK.href}>
                {BACK.label}
              </AppLink>
            }
          >
            There is nothing to review here within your current verification
            access.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "unavailable") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Review unavailable" />
        <StaffBody>
          <DenyCard
            pill="The review could not be opened"
            tone="error"
            role="alert"
            links={
              <AppLink className="btn btn-line btn-sm" href={BACK.href}>
                {BACK.label}
              </AppLink>
            }
          >
            This review could not be opened right now. Please try again later.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  return (
    <ApplicationRecord
      view={view}
      data={await applicationRecordData(view)}
      frame="page"
      closeHref={BACK.href}
    />
  );
}
