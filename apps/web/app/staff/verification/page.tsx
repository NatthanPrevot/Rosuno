// Staff verification queue (P3-003).
//
// Rendered on the server for every request. A fresh Staff identity and the
// database's own verification scope predicate decide access; the queue lists
// only what the reviewer's own session may read under the row policies, and
// never the reviewer's own attorney profile. MVP-001 D-4: the queue is shown
// one page at a time, at any size. The one query value read, page, only asks
// which page to show; the server checks it and shows the first page for
// anything else. When a page does not hold the whole queue, it says so and
// links to its neighbours, so nothing in scope is left out unseen. The page
// reads no route parameter, header, or cookie of its own and offers no
// change.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Applications &
// verification): the design's list of the queue, one row per attorney
// opening the review, then the pager. The other staff tools are in the
// staff layout's navigation.
//
// DEV-001 (journey fixes, S-APP-1): for jurisdiction-free access, the
// design's tabs by stage (Under review by default, so applications still
// being edited stay out of the default view; Applicants, Approved,
// Suspended, All) and a search on the display name, both applied by the
// database before the page is cut; the stage and search query values are
// checked by the use case and anything else falls back to the default.
//
// DEV-001 pass 11 (PASS3 S-APP-3): a "Waiting since" column: for a profile
// under review, its last change as the queue read already answers it (the
// submission; the attorney cannot edit a profile under review), in the
// viewer's zone.
//
// DEV-001 release 4 (pass 15a; the owner's design, Applications &
// verification; HOSTED-UX-AUDIT 4.2 and S2): the tabs in plain words with
// their counts (All, Under review, With the applicant, Approved, Suspended:
// the data model has no "More information needed" or "Not approved" stage,
// so a returned application shows "More information needed" in its row),
// "Search applicants", and the columns Applicant, Jurisdictions, Practice
// areas, Submitted (the viewer's time), Waiting and Status. A row opens the
// record in a panel beside the list (?record=, read by the review's own use
// case, which checks it and decides access exactly as the record's own page
// does); the list stays visible, the row is marked, and a phone shows the
// record full screen with a way back.
//
// DEV-001 release 4 (pass 15c): Submitted shows the date, with the time on a
// quieter line below it; names and lists wrap instead of being cut, and the
// status pills stay on one line.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  DEFAULT_QUEUE_TAB,
  resolveStaffQueue,
  resolveStaffReview,
  type QueueStageTab,
} from "../../../src/application/staff-verification.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../src/infrastructure/staff/staff-verification-adapter.ts";
import {
  Alert,
  AppForm,
  AppLink,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  RecordSide,
  RecordSplit,
} from "../../../src/presentation/staff-record.tsx";
import {
  QUEUE_COLUMNS,
  QUEUE_TAB_LABELS,
  QUEUE_TAB_ORDER,
  queueStatusOf,
  waitingText,
} from "../../../src/presentation/staff-review-labels.ts";
import {
  Cell,
  DenyCard,
  Empty,
  ListBox,
  ListRow,
  PagerRow,
  PillCell,
  StaffBody,
  StaffHeader,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import {
  ApplicationRecord,
  applicationRecordData,
  type ApplicationRecordData,
} from "./record.tsx";

export const metadata: Metadata = {
  title: "Verification review",
  robots: { index: false, follow: false },
};

const TITLE_ID = "staff-verification-title";

// The queue's own address for a tab, a checked name, a page and, when one is
// open, a record.
function queueHref(
  tab: QueueStageTab,
  name: string | null,
  page: number,
  record: string | null = null,
): string {
  const query = [
    ...(tab === DEFAULT_QUEUE_TAB ? [] : [`stage=${tab}`]),
    ...(name === null ? [] : [`q=${encodeURIComponent(name)}`]),
    ...(page === 1 ? [] : [`page=${page}`]),
    ...(record === null ? [] : [`record=${record}`]),
  ];
  return query.length === 0
    ? "/staff/verification"
    : `/staff/verification?${query.join("&")}`;
}

// The record panel for the record the address names, as its own use case
// decided it (a refused or unavailable record says so in the panel).
function QueueRecord({
  review,
  data,
  closeHref,
}: {
  readonly review: Awaited<ReturnType<typeof resolveStaffReview>>;
  readonly data: ApplicationRecordData | null;
  readonly closeHref: string;
}) {
  if (review.status === "ready" && data !== null) {
    return (
      <ApplicationRecord
        view={review}
        data={data}
        frame="side"
        closeHref={closeHref}
      />
    );
  }
  const unavailable =
    review.status === "unavailable" ||
    (review.status === "ready" && data === null);
  return (
    <RecordSide
      titleId="staff-review-title"
      title={unavailable ? "Review unavailable" : "Review not available"}
      closeHref={closeHref}
      closeLabel="Back to the queue"
    >
      <DenyCard
        pill={unavailable ? "The review could not be opened" : "Not available"}
        tone={unavailable ? "error" : "warning"}
        role={unavailable ? "alert" : "status"}
      >
        {unavailable
          ? "This review could not be opened right now. Please try again later."
          : "There is nothing to review here within your current verification access."}
      </DenyCard>
    </RecordSide>
  );
}

export default async function StaffVerificationQueuePage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly stage?: string | string[];
    readonly q?: string | string[];
    readonly record?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/verification", null, searchParams);
  const { page, stage, q, record } = await searchParams;
  const view = await resolveStaffQueue(
    STAFF_VERIFICATION_SOURCES,
    page,
    stage,
    q,
  );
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
                href="/sign-in?continuation=%2Fstaff%2Fverification"
              >
                Sign in
              </AppLink>
            }
          >
            Verification review is available only to signed-in staff with the
            required access.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "denied") {
    return (
      <>
        <StaffHeader
          titleId={TITLE_ID}
          title="Verification review not available"
        />
        <StaffBody>
          <DenyCard
            pill="No verification access"
            tone="warning"
            role="status"
            links={
              <AppLink className="btn btn-line btn-sm" href="/staff">
                Other staff tools
              </AppLink>
            }
          >
            This account does not hold current verification access. A staff
            profile alone grants none.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "unavailable") {
    return (
      <>
        <StaffHeader
          titleId={TITLE_ID}
          title="Verification review unavailable"
        />
        <StaffBody>
          <DenyCard
            pill="Access could not be confirmed"
            tone="error"
            role="alert"
          >
            Verification review could not be opened right now. Please try again
            later.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  // The record the address names: one plain value, checked again by the
  // review's own use case.
  const open = typeof record === "string" && record !== "" ? record : null;
  const review =
    open === null
      ? null
      : await resolveStaffReview(STAFF_VERIFICATION_SOURCES, open);
  const reviewData =
    review === null || review.status !== "ready"
      ? null
      : await applicationRecordData(review);
  const closeHref = queueHref(view.tab, view.name, view.page);
  return (
    <>
      <StaffHeader
        titleId={TITLE_ID}
        title="Applications & verification"
        subtitle="Attorney applications waiting for review."
      />
      <StaffBody>
        {view.global ? null : (
          <Alert tone="information" title="Jurisdiction-scoped access">
            {`Your current scope: ${view.scope.join(", ")}. Profile details and application decisions need jurisdiction-free access; you can review the professional records in your jurisdictions.`}
          </Alert>
        )}
        {view.global ? (
          <div className="st-ph">
            <nav className="w-tabs st-tabs" aria-label="Applications by status">
              {QUEUE_TAB_ORDER.map((tab) => (
                <AppLink
                  key={tab}
                  className={tab === view.tab ? "w-tb on" : "w-tb"}
                  aria-current={tab === view.tab ? "page" : undefined}
                  href={queueHref(tab, view.name, 1)}
                >
                  {QUEUE_TAB_LABELS[tab]}
                  {view.counts === null ? null : (
                    <span className="num">{view.counts[tab]}</span>
                  )}
                </AppLink>
              ))}
            </nav>
            <span className="grow"></span>
            <AppForm action="/staff/verification" role="search">
              {view.tab === DEFAULT_QUEUE_TAB ? null : (
                <input type="hidden" name="stage" value={view.tab} />
              )}
              <label className="field w-search st-search">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <input
                  name="q"
                  type="search"
                  defaultValue={view.name ?? ""}
                  placeholder="Search applicants"
                  aria-label="Search applicants"
                  maxLength={80}
                />
              </label>
            </AppForm>
          </div>
        ) : null}
        <RecordSplit
          list={
            // DEV-001 pass 15c: the queue's own layout (names wrap instead of
            // being cut, status pills stay on one line).
            <div className="rz-st-queue">
              <ListBox
                label="Applications and records in scope"
                columns={QUEUE_COLUMNS}
              >
                {view.entries.length === 0 && view.page === 1 ? (
                  <Empty
                    title={
                      view.name === null
                        ? "Nothing in your scope is waiting."
                        : "No applicant matches this search."
                    }
                    note="An application appears here once it is submitted through the attorney application."
                  />
                ) : null}
                {view.entries.length === 0 && view.page > 1 ? (
                  <Empty
                    title="There is nothing on this page of the queue."
                    note={
                      <AppLink className="st-link" href="/staff/verification">
                        Show the first page
                      </AppLink>
                    }
                  />
                ) : null}
                {view.entries.map((entry) => {
                  // DEV-001 release 6 (pass 18a): on "Approved — not
                  // listed", why: the attorney hasn't gone live (or paused),
                  // or Rosuno's checks aren't met (open the record's "What
                  // remains before listing").
                  const status =
                    entry.notListed === "not-live"
                      ? { label: "Not live yet", tone: "neutral" as const }
                      : entry.notListed === "paused"
                        ? { label: "Listing paused", tone: "neutral" as const }
                        : entry.notListed === "checks"
                          ? {
                              label: "Checks not met",
                              tone: "warning" as const,
                            }
                          : queueStatusOf(
                              entry.stage,
                              entry.returned,
                              entry.submittedAt,
                            );
                  const waiting =
                    entry.waitingSince === null
                      ? null
                      : waitingText(entry.waitingSince, view.asOf);
                  // An application under review with no recorded submission
                  // was submitted when it entered review (its last change).
                  const submitted =
                    entry.submittedAt ??
                    (entry.stage === "under_review"
                      ? entry.waitingSince
                      : null);
                  return (
                    // DEV-001 release 6 (pass 18d): a row opens the
                    // full-width application review page; the side panel
                    // (?record=) stays reachable by its address.
                    <ListRow
                      key={entry.attorneyId}
                      href={`/staff/verification/${entry.attorneyId}`}
                      columns={6}
                      selected={entry.attorneyId === open}
                    >
                      <Cell label="Applicant" strong>
                        {entry.name}
                      </Cell>
                      <Cell label="Jurisdictions">
                        {entry.jurisdictions.length === 0
                          ? "None claimed"
                          : entry.jurisdictions.join(", ")}
                      </Cell>
                      <Cell label="Practice areas">
                        {entry.practiceAreas === null
                          ? "Not shown right now"
                          : entry.practiceAreas.length === 0
                            ? "None requested"
                            : entry.practiceAreas.join(", ")}
                      </Cell>
                      {/* DEV-001 pass 15c: the date, with the time on its own
                        quieter line. */}
                      <Cell label="Submitted">
                        {submitted === null ? (
                          entry.stage === "applicant" ? (
                            "Not submitted"
                          ) : (
                            "—"
                          )
                        ) : (
                          <>
                            <LocalTime at={submitted} style="short-date" />
                            <span className="rz-st-time">
                              <LocalTime at={submitted} style="time" />
                            </span>
                          </>
                        )}
                      </Cell>
                      {/* DEV-001 pass 11 (S-APP-3), pass 15a: how long the
                        application has waited for review, from its latest
                        submission. */}
                      <Cell label="Waiting">{waiting ?? "—"}</Cell>
                      <PillCell label="Status" tone={status.tone}>
                        {status.label}
                      </PillCell>
                    </ListRow>
                  );
                })}
              </ListBox>
            </div>
          }
          record={
            review === null ? null : (
              <QueueRecord
                review={review}
                data={reviewData}
                closeHref={closeHref}
              />
            )
          }
        />
        {view.previousPage === null && view.nextPage === null ? null : (
          <PagerRow
            note={
              <>
                {`Page ${view.page} of the queue.`}
                {view.global
                  ? " Profiles are listed most recently changed first."
                  : " Attorneys are listed from your license claims and pending requests; an attorney whose records span pages appears on each, always with full counts."}
                {view.nextPage === null
                  ? " This is the last page."
                  : " More of the queue is on the next page."}
              </>
            }
            previous={
              view.previousPage === null
                ? null
                : queueHref(view.tab, view.name, view.previousPage)
            }
            next={
              view.nextPage === null
                ? null
                : queueHref(view.tab, view.name, view.nextPage)
            }
          />
        )}
      </StaffBody>
    </>
  );
}
