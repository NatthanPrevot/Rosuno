// Staff practice-area queue (DEV-001 pass 5; under Applications &
// Verification).
//
// Rendered on the server for every request and never indexed, behind the
// step-up gate. The rows are the database's own scope-checked queue
// (manage_attorney_verification in each row's jurisdiction, never the
// caller's own attorney profile). The tab and page query values are checked
// against fixed values.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveStaffPracticeAreaQueue,
  STAFF_PRACTICE_AREA_TABS,
  staffPageOf,
  staffTabOf,
  type StaffPracticeAreaTab,
} from "../../../../src/application/staff-practice-areas.ts";
import { STAFF_PRACTICE_AREA_SOURCES } from "../../../../src/infrastructure/staff/staff-practice-area-adapter.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import {
  APPROVAL_NOTE,
  MEMBERSHIP_LABELS,
  REQUEST_KIND_LABELS,
  REQUEST_ORIGIN_LABELS,
  REQUEST_STATE_LABELS,
} from "../../../../src/presentation/practice-area-labels.ts";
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
  TabLinks,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";

export const metadata: Metadata = {
  title: "Practice-area review",
  robots: { index: false, follow: false },
};

const TITLE_ID = "staff-practice-areas-title";

const TAB_LABELS: Readonly<Record<StaffPracticeAreaTab, string>> = {
  waiting: "Waiting",
  information_requested: "Information requested",
  decided: "Decided",
  memberships: "Memberships",
};

function hrefOf(tab: StaffPracticeAreaTab, page: number): string {
  const query = [
    ...(tab === "waiting" ? [] : [`tab=${tab}`]),
    ...(page === 1 ? [] : [`page=${page}`]),
  ];
  return query.length === 0
    ? "/staff/verification/practice-areas"
    : `/staff/verification/practice-areas?${query.join("&")}`;
}

export default async function StaffPracticeAreaQueuePage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly tab?: string | string[];
    readonly page?: string | string[];
  }>;
}) {
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/verification/practice-areas",
    null,
    searchParams,
  );
  const { tab: rawTab, page: rawPage } = await searchParams;
  const tab = staffTabOf(rawTab);
  const page = staffPageOf(rawPage);
  const view = await resolveStaffPracticeAreaQueue(
    STAFF_PRACTICE_AREA_SOURCES,
    tab,
    page,
  );
  if (view.status !== "ready") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Practice-area review" />
        <StaffBody>
          <DenyCard
            pill={
              view.status === "sign-in-required"
                ? "Signed out"
                : view.status === "denied"
                  ? "No access"
                  : "Unavailable"
            }
            tone={view.status === "unavailable" ? "error" : "warning"}
            role={view.status === "unavailable" ? "alert" : "status"}
          >
            {view.status === "sign-in-required"
              ? "Practice-area review is available only to signed-in staff."
              : view.status === "denied"
                ? "This account does not hold current verification access."
                : "The practice-area queue could not be opened right now."}
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  return (
    <>
      <StaffHeader
        titleId={TITLE_ID}
        title="Practice-area review"
        subtitle="Attorney requests for Rosuno approval of practice areas and specializations."
      />
      <Lead>
        <p>{APPROVAL_NOTE}</p>
      </Lead>
      <StaffBody>
        <TabLinks
          label="Practice-area queue"
          current={hrefOf(tab, 1)}
          links={STAFF_PRACTICE_AREA_TABS.map((t) => ({
            href: hrefOf(t, 1),
            label: TAB_LABELS[t],
          }))}
        />
        {view.rows.length === 0 ? (
          <Empty title="Nothing here" note="No rows in this tab right now." />
        ) : (
          <ListBox
            label={TAB_LABELS[tab]}
            columns={[
              "Attorney",
              "Jurisdiction",
              "Practice area",
              "Request",
              "State",
              "Submitted",
            ]}
          >
            {view.rows.map((row) => {
              const state =
                row.requestState !== null &&
                row.requestState in REQUEST_STATE_LABELS
                  ? REQUEST_STATE_LABELS[
                      row.requestState as keyof typeof REQUEST_STATE_LABELS
                    ]
                  : (MEMBERSHIP_LABELS[
                      row.membershipStatus as keyof typeof MEMBERSHIP_LABELS
                    ] ?? MEMBERSHIP_LABELS.other);
              return (
                <ListRow
                  key={`${row.authorisationId}:${row.requestId ?? "m"}`}
                  href={`/staff/verification/practice-areas/${row.authorisationId}`}
                  columns={6}
                >
                  <Cell label="Attorney" strong>
                    {row.displayName ?? "Name not set"}
                  </Cell>
                  <Cell label="Jurisdiction">{row.jurisdiction}</Cell>
                  <Cell label="Practice area">{row.practiceArea}</Cell>
                  <Cell label="Request">
                    {row.requestKind === null
                      ? "Membership"
                      : `${REQUEST_KIND_LABELS[row.requestKind as keyof typeof REQUEST_KIND_LABELS] ?? row.requestKind}${row.origin === null ? "" : ` · ${REQUEST_ORIGIN_LABELS[row.origin as keyof typeof REQUEST_ORIGIN_LABELS] ?? row.origin}`}`}
                  </Cell>
                  <PillCell label="State" tone={state.tone}>
                    {state.label}
                  </PillCell>
                  <Cell label="Submitted">
                    {row.submittedAt === null ? (
                      "—"
                    ) : (
                      <LocalTime at={row.submittedAt} style="date" />
                    )}
                  </Cell>
                </ListRow>
              );
            })}
          </ListBox>
        )}
        <PagerRow
          note={`Page ${view.page}`}
          previous={view.page > 1 ? hrefOf(tab, view.page - 1) : null}
          next={view.hasMore ? hrefOf(tab, view.page + 1) : null}
        />
      </StaffBody>
    </>
  );
}
