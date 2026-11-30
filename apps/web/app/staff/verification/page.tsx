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

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  DEFAULT_QUEUE_TAB,
  QUEUE_STAGE_TABS,
  resolveStaffQueue,
  type QueueStageTab,
} from "../../../src/application/staff-verification.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../src/infrastructure/staff/staff-verification-adapter.ts";
import { Alert } from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  Cell,
  DenyCard,
  Empty,
  Lead,
  ListBox,
  ListRow,
  PagerRow,
  PillCell,
  StaffBody,
  StaffHeader,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";

export const metadata: Metadata = {
  title: "Verification review",
  robots: { index: false, follow: false },
};

const STAGE_LABELS: Readonly<Record<ProfileState, string>> = {
  applicant: "Applicant (editing)",
  under_review: "Under review",
  approved: "Approved (stage only)",
  suspended: "Suspended",
  removed: "Removed",
};

const TITLE_ID = "staff-verification-title";

const COLUMNS = [
  "Attorney",
  "Waiting since",
  "License claims",
  "Pending practice-area requests",
  "Profile stage",
] as const;

const TAB_LABELS: Readonly<Record<QueueStageTab, string>> = {
  under_review: "Under review",
  applicant: "Applicants (editing)",
  approved: "Approved",
  suspended: "Suspended",
  all: "All",
};

// The queue's own address for a tab, a checked name and a page.
function queueHref(
  tab: QueueStageTab,
  name: string | null,
  page: number,
): string {
  const query = [
    ...(tab === DEFAULT_QUEUE_TAB ? [] : [`stage=${tab}`]),
    ...(name === null ? [] : [`q=${encodeURIComponent(name)}`]),
    ...(page === 1 ? [] : [`page=${page}`]),
  ];
  return query.length === 0
    ? "/staff/verification"
    : `/staff/verification?${query.join("&")}`;
}

export default async function StaffVerificationQueuePage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly stage?: string | string[];
    readonly q?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/verification");
  const { page, stage, q } = await searchParams;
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
              <a
                className="btn btn-ink btn-sm"
                href="/sign-in?continuation=%2Fstaff%2Fverification"
              >
                Sign in
              </a>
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
              <a className="btn btn-line btn-sm" href="/staff">
                Other staff tools
              </a>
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
  return (
    <>
      <StaffHeader
        titleId={TITLE_ID}
        title="Applications & verification"
        subtitle="Attorney applications and professional records waiting for review."
      />
      <Lead>
        <p>{`Your current scope: ${view.scope.join(", ")}.`}</p>
      </Lead>
      <StaffBody>
        {view.global ? null : (
          <Alert tone="information" title="Jurisdiction-scoped access">
            Profile details and profile-stage changes need jurisdiction-free
            access. You can review the professional records in your
            jurisdictions.
          </Alert>
        )}
        {view.global ? (
          <div className="st-ph">
            <nav className="w-tabs st-tabs" aria-label="Applications by stage">
              {QUEUE_STAGE_TABS.map((tab) => (
                <a
                  key={tab}
                  className={tab === view.tab ? "w-tb on" : "w-tb"}
                  aria-current={tab === view.tab ? "page" : undefined}
                  href={queueHref(tab, view.name, 1)}
                >
                  {TAB_LABELS[tab]}
                </a>
              ))}
            </nav>
            <form action="/staff/verification" method="get" role="search">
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
                  placeholder="Search by name"
                  aria-label="Search by name"
                  maxLength={80}
                />
              </label>
            </form>
          </div>
        ) : null}
        <ListBox label="Applications and records in scope" columns={COLUMNS}>
          {view.entries.length === 0 && view.page === 1 ? (
            <Empty
              title="Nothing in your scope is waiting."
              note="An application appears here once it is submitted through the attorney application."
            />
          ) : null}
          {view.entries.length === 0 && view.page > 1 ? (
            <Empty
              title="There is nothing on this page of the queue."
              note={
                <a className="st-link" href="/staff/verification">
                  Show the first page
                </a>
              }
            />
          ) : null}
          {view.entries.map((entry) => (
            <ListRow
              key={entry.attorneyId}
              href={`/staff/verification/${entry.attorneyId}`}
              columns={5}
            >
              <Cell label="Attorney" strong>
                {entry.name}
              </Cell>
              {/* DEV-001 pass 11 (S-APP-3): since the profile entered review
                  (its last change), in the viewer's zone. */}
              <Cell label="Waiting since">
                {entry.waitingSince === null ? (
                  "—"
                ) : (
                  <LocalTime at={entry.waitingSince} />
                )}
              </Cell>
              <Cell label="License claims">{entry.licenseClaims}</Cell>
              <Cell label="Pending practice-area requests">
                {entry.pendingRequests}
              </Cell>
              {entry.stage === null ? (
                <PillCell label="Profile stage" tone="neutral">
                  Not in your scope
                </PillCell>
              ) : (
                <PillCell label="Profile stage" tone="neutral">
                  {STAGE_LABELS[entry.stage]}
                </PillCell>
              )}
            </ListRow>
          ))}
        </ListBox>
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
