// Consultation operations: the Consultations nobody decided (MVP-001 S11;
// MBS section 16; TA sections 18 and 41; PS section 30.4).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs manage_consultation_operations in some scope, and
// the database lists only the undecided Consultations, in the jurisdictions
// the caller holds it for, whose outcome may now be recorded (the window
// rule), oldest first, with the three attendance facts and the latest payment
// state; never a participant's identity. Each links to its own page, where
// the outcome is recorded. Holders of the global grant also see the
// operations family's review items. The query values read (page, status and
// items page) only choose the pages and the list; the server checks them.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Bookings & consultations):
// the design's list, one row per consultation opening its own page (the
// booked time or how soon, since when an outcome may be recorded, the
// attendance facts, the latest payment state and the state pill), then the
// operations review items. Never a participant's identity.
//
// DEV-001 pass 6 (PASS6-SPEC §3.4, S-CONS-1): two tabs, "Outcome due" (the
// list above, the default) and "Upcoming and live" (view=upcoming: the
// upcoming and live consultations of the next 14 days the dashboard's
// schedule read lists, each opening its own page). The view value is read
// strictly; anything else is the default.
//
// DEV-001 pass 11 (PASS3 S-CONS-1 residual and S-CONS-2; Staff.dc.html
// Bookings & consultations): two more tabs, "Closed" (view=closed: the
// completed, cancelled, no-show and technical-failure Consultations, newest
// first, under the operations capability per jurisdiction, through
// staff_consultations) and "Awaiting attorney response" (view=awaiting: the
// Requests waiting for the attorney's decision, soonest deadline first,
// under referral operations per jurisdiction, through staff_open_requests),
// each paged by 25. Never a participant's identity.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveConsultationList,
  resolveFamilyExceptions,
  resolveStaleConsultations,
} from "../../../src/application/consultation-outcomes.ts";
import {
  jurisdictionLabel,
  resolveOpenRequests,
} from "../../../src/application/operations-workspace.ts";
import { resolveUpcomingConsultations } from "../../../src/application/staff-dashboard.ts";
import { OPERATIONS_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { OPERATIONS_WORKSPACE_SOURCES } from "../../../src/infrastructure/staff/operations-adapter.ts";
import { STAFF_DASHBOARD_SOURCES } from "../../../src/infrastructure/staff/staff-dashboard-adapter.ts";
import {
  FAMILY_TITLES,
  OPERATIONS_NOTE,
  outcomeLabelOf,
  WINDOW_BASIS_LABELS,
} from "../../../src/presentation/completion-labels.ts";
import {
  consultationStateText,
  PATH_LABELS,
} from "../../../src/presentation/consultation-labels.ts";
import { paymentStateText } from "../../../src/presentation/payment-labels.ts";
import {
  durationText,
  modalityText,
} from "../../../src/presentation/request-labels.ts";
import {
  Cell,
  Empty,
  ListBox,
  ListRow,
  PagerRow,
  PillCell,
  TabLinks,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { refusalPage, StaffFrame } from "../frame.tsx";
import { ReviewItemList } from "../review-item-list.tsx";
import {
  assignOperationsItemAction,
  resolveOperationsItemAction,
} from "./actions.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Consultation operations",
  robots: { index: false, follow: false },
};

const yes = (value: boolean) => (value ? "yes" : "no");

const COLUMNS = ["Consultation", "Attendance", "Payment", "State"] as const;

const UPCOMING_COLUMNS = [
  "Time",
  "Consultation",
  "Jurisdiction",
  "State",
] as const;

// DEV-001 pass 6: the page's two lists. DEV-001 pass 11: and two more.
const VIEW_TABS = [
  { href: "/staff/consultations", label: "Outcome due" },
  { href: "/staff/consultations?view=upcoming", label: "Upcoming and live" },
  { href: "/staff/consultations?view=closed", label: "Closed" },
  {
    href: "/staff/consultations?view=awaiting",
    label: "Awaiting attorney response",
  },
] as const;

const CLOSED_COLUMNS = [
  "Consultation",
  "Attendance",
  "Payment",
  "Outcome",
] as const;

const AWAITING_COLUMNS = [
  "Request",
  "Decide by",
  "Jurisdiction",
  "State",
] as const;

// DEV-001 pass 11 (S-CONS-1): the closed Consultations, newest first.
async function ClosedConsultations({ page }: { readonly page: unknown }) {
  const view = await resolveConsultationList(
    OPERATIONS_SOURCES,
    "closed",
    page,
  );
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/consultations", "Consultation operations");
  }
  return (
    <StaffFrame
      title="Bookings & consultations"
      subtitle="Closed consultations, newest first."
      lead={<p>{OPERATIONS_NOTE}</p>}
      local
    >
      <TabLinks
        label="Consultation lists"
        links={VIEW_TABS}
        current="/staff/consultations?view=closed"
      />
      <ListBox label="Closed consultations" columns={CLOSED_COLUMNS}>
        {view.consultations.length === 0 ? (
          <Empty
            title={
              view.pager.page === 1
                ? "No closed consultations"
                : "There are no consultations on this page."
            }
            note="Completed, cancelled, no-show and technical-failure consultations appear here."
          />
        ) : (
          view.consultations.map((entry) => (
            <ListRow
              key={entry.id}
              href={`/staff/consultations/${entry.id}`}
              columns={4}
            >
              <Cell label="Consultation" strong>
                {entry.bookingStart === null ? (
                  PATH_LABELS[entry.path]
                ) : (
                  <LocalTime at={entry.bookingStart} />
                )}
                {entry.endedAt === null ? null : (
                  <>
                    {" · ended "}
                    <LocalTime at={entry.endedAt} />
                  </>
                )}
              </Cell>
              <Cell label="Attendance">
                {`Attorney ${yes(entry.attorneyJoined)} · client ${yes(entry.clientJoined)} · together ${yes(entry.bothPresent)}`}
              </Cell>
              <Cell label="Payment">
                {paymentStateText(entry.paymentState)}
              </Cell>
              <PillCell label="Outcome" tone="neutral">
                {/* DEV-001 release 6 staging fixes (P2): "· ended early". */}
                {entry.outcomeCode === "early_by_agreement"
                  ? `${consultationStateText(entry.state)} · ended early`
                  : (outcomeLabelOf(entry.outcomeCode) ??
                    consultationStateText(entry.state))}
              </PillCell>
            </ListRow>
          ))
        )}
      </ListBox>
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of the closed consultations.`}
          previous={
            view.pager.page > 1
              ? `/staff/consultations?view=closed&page=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext
              ? `/staff/consultations?view=closed&page=${view.pager.page + 1}`
              : null
          }
        />
      )}
    </StaffFrame>
  );
}

// DEV-001 pass 11 (S-CONS-2): the Requests awaiting the attorney's
// response, soonest decision deadline first.
async function AwaitingRequests({ page }: { readonly page: unknown }) {
  const view = await resolveOpenRequests(OPERATIONS_WORKSPACE_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/consultations", "Referral operations");
  }
  return (
    <StaffFrame
      title="Bookings & consultations"
      subtitle="Requests waiting for the attorney's response, soonest deadline first."
      local
    >
      <TabLinks
        label="Consultation lists"
        links={VIEW_TABS}
        current="/staff/consultations?view=awaiting"
      />
      <ListBox label="Awaiting attorney response" columns={AWAITING_COLUMNS}>
        {view.requests.length === 0 ? (
          <Empty
            title={
              view.pager.page === 1
                ? "No request is waiting for an attorney"
                : "There are no requests on this page."
            }
            note="A request appears here once it reaches the attorney, until they accept or decline it or it expires."
          />
        ) : (
          view.requests.map((request) => (
            <ListRow key={request.id} columns={4}>
              <Cell label="Request" strong>
                {[
                  modalityText(request.modality),
                  durationText(request.durationMinutes),
                  PATH_LABELS[request.path],
                ].join(" · ")}
                {request.slotStart === null ? null : (
                  <>
                    {" · for "}
                    <LocalTime at={request.slotStart} />
                  </>
                )}
              </Cell>
              <Cell label="Decide by">
                {request.decideBy === null ? (
                  "Not recorded"
                ) : (
                  <LocalTime at={request.decideBy} />
                )}
              </Cell>
              <Cell label="Jurisdiction">
                {jurisdictionLabel(view.names, request.jurisdictionId)}
              </Cell>
              <PillCell
                label="State"
                tone={request.expiredDue ? "warning" : "neutral"}
              >
                {request.expiredDue
                  ? "Past its deadline"
                  : "Waiting for the attorney"}
              </PillCell>
            </ListRow>
          ))
        )}
      </ListBox>
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of the requests waiting for an attorney.`}
          previous={
            view.pager.page > 1
              ? `/staff/consultations?view=awaiting&page=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext
              ? `/staff/consultations?view=awaiting&page=${view.pager.page + 1}`
              : null
          }
        />
      )}
    </StaffFrame>
  );
}

async function UpcomingConsultations() {
  const view = await resolveUpcomingConsultations(STAFF_DASHBOARD_SOURCES);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/consultations", "Consultation operations");
  }
  return (
    <StaffFrame
      title="Bookings & consultations"
      subtitle="Upcoming and live consultations in the next 14 days."
      lead={<p>{OPERATIONS_NOTE}</p>}
      local
    >
      <TabLinks
        label="Consultation lists"
        links={VIEW_TABS}
        current="/staff/consultations?view=upcoming"
      />
      <ListBox
        label="Upcoming and live consultations"
        columns={UPCOMING_COLUMNS}
      >
        {view.items.length === 0 ? (
          <Empty
            title="No upcoming consultations"
            note="Confirmed consultations in the next 14 days, and any live now, appear here."
          />
        ) : (
          view.items.map((item) => (
            <ListRow
              key={item.id}
              href={`/staff/consultations/${item.id}`}
              columns={4}
            >
              <Cell label="Time" strong>
                {item.startsAt === null ? (
                  PATH_LABELS[item.path]
                ) : (
                  <>
                    <LocalTime at={item.startsAt} />
                    {item.endsAt === null ? null : (
                      <>
                        {" to "}
                        <LocalTime at={item.endsAt} />
                      </>
                    )}
                  </>
                )}
              </Cell>
              <Cell label="Consultation">
                {[
                  `${modalityText(item.modality)}`,
                  item.durationMinutes === null
                    ? null
                    : durationText(item.durationMinutes),
                  PATH_LABELS[item.path],
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              </Cell>
              <Cell label="Jurisdiction">
                {jurisdictionLabel(view.jurisdictionNames, item.jurisdictionId)}
              </Cell>
              <PillCell
                label="State"
                tone={item.state === "live" ? "success" : "neutral"}
              >
                {item.state === "live" ? "Live" : item.state}
              </PillCell>
            </ListRow>
          ))
        )}
      </ListBox>
      {view.complete ? null : (
        <p className="st-emd">
          Only the first 200 items of the next 14 days are listed.
        </p>
      )}
    </StaffFrame>
  );
}

export default async function StaffConsultationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly status?: string | string[];
    readonly items?: string | string[];
    readonly view?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/consultations", null, searchParams);
  const { page, status, items, view: list } = await searchParams;
  if (list === "upcoming") {
    return UpcomingConsultations();
  }
  if (list === "closed") {
    return ClosedConsultations({ page });
  }
  if (list === "awaiting") {
    return AwaitingRequests({ page });
  }
  const view = await resolveStaleConsultations(OPERATIONS_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/consultations", "Consultation operations");
  }
  const family = view.reviewItems
    ? await resolveFamilyExceptions(
        OPERATIONS_SOURCES,
        "operations",
        status,
        items,
      )
    : null;
  return (
    <StaffFrame
      title="Bookings & consultations"
      subtitle="Consultations waiting for an outcome, and the operations review items."
      lead={<p>{OPERATIONS_NOTE}</p>}
      local
    >
      <TabLinks
        label="Consultation lists"
        links={VIEW_TABS}
        current="/staff/consultations"
      />
      <h2 className="st-h2" id="stale-title">
        Consultations waiting for an outcome
      </h2>
      <ListBox
        label="Consultations waiting for an outcome"
        columns={COLUMNS}
        sub
      >
        {view.consultations.length === 0 ? (
          <Empty
            title={
              view.pager.page === 1
                ? "No consultation is waiting for an outcome."
                : "There are no consultations on this page."
            }
            note="A consultation appears here once its time has passed and nobody ended it."
          />
        ) : (
          view.consultations.map((entry) => (
            <ListRow
              key={entry.id}
              href={`/staff/consultations/${entry.id}`}
              columns={4}
              sub
            >
              <Cell label="Consultation" strong>
                {entry.bookingStart === null ? (
                  PATH_LABELS[entry.path]
                ) : (
                  <>
                    <LocalTime at={entry.bookingStart} />
                    {entry.bookingEnd === null ? null : (
                      <>
                        {" to "}
                        <LocalTime at={entry.bookingEnd} />
                      </>
                    )}
                  </>
                )}
              </Cell>
              <Cell label="">
                {"Outcome may be recorded since "}
                <LocalTime at={entry.recordableSince} />
                {` (${WINDOW_BASIS_LABELS[entry.windowBasis]})`}
              </Cell>
              <Cell label="Attendance">
                {`Attorney ${yes(entry.attorneyJoined)} · client ${yes(entry.clientJoined)} · together ${yes(entry.bothPresent)}`}
              </Cell>
              <Cell label="Payment">
                {paymentStateText(entry.paymentState)}
              </Cell>
              <PillCell label="State" tone="neutral">
                {consultationStateText(entry.state)}
              </PillCell>
            </ListRow>
          ))
        )}
      </ListBox>
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of the consultations waiting for an outcome.`}
          previous={
            view.pager.page > 1
              ? `/staff/consultations?page=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext
              ? `/staff/consultations?page=${view.pager.page + 1}`
              : null
          }
        />
      )}
      {family === null ? null : (
        <>
          <h2 className="st-h2" id="operations-items-title">
            {FAMILY_TITLES.operations}
          </h2>
          {family.status !== "ready" ? (
            <p className="st-emd">
              The review items could not be shown right now.
            </p>
          ) : (
            <ReviewItemList
              view={family}
              base={`/staff/consultations?status=${family.exceptionStatus}`}
              pageParameter="items"
              assignAction={assignOperationsItemAction}
              resolveAction={resolveOperationsItemAction}
            />
          )}
        </>
      )}
    </StaffFrame>
  );
}
