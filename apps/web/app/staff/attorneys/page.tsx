// Attorneys: the staff list of attorney profiles by stage (DEV-001: the
// owner's UI/UX design, UIUX-HANDOFF-P2 build_p8, Staff.dc.html, People ›
// Attorneys).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); the page then asks the existing compliance workspace use case
// (staff_compliance_records through the operations adapter), which lists the
// attorney records only to holders of manage_attorney_verification in some
// scope, and the database scopes every row by jurisdiction. A caller the use
// case refuses, or one whose grants do not include the attorney records,
// sees the fixed refusal and no record. One page of profiles at one stage
// (under review, approved, suspended or removed), each opening the
// attorney's lifecycle page for holders of the global grant that page
// requires (a plain row otherwise). The two query values read, section and
// page, only choose the stage and the page; a section that is not a profile
// stage shows the first stage.
//
// DEV-001 release 6 (pass 18d; the owner's direction: searchable directory
// tables with filters): the profile stages stay the filter tabs, with a
// search by name (one more query value, q, trimmed and bounded on the
// server). DEV-001 release 6 staging fixes (the owner's decision of
// 2026-12-07): the database searches the stage's whole list
// (staff_profile_stage_search, the same gates and page size), and the pages
// of the matches carry the search.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveComplianceWorkspace } from "../../../src/application/administration-workspace.ts";
import { ADMINISTRATION_SOURCES } from "../../../src/infrastructure/staff/operations-adapter.ts";
import { AppForm, AppLink } from "../../../src/presentation/app-link.tsx";
import {
  COMPLIANCE_SECTION_LABELS,
  COMPLIANCE_SECTION_NOTES,
  PROFILE_STAGE_LABELS,
} from "../../../src/presentation/operations-labels.ts";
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
import { LocalTime } from "../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Attorneys",
  robots: { index: false, follow: false },
};

// The attorney profile stages of the compliance workspace's sections.
const STAGES = ["under_review", "approved", "suspended", "removed"] as const;

// A profile stage answers no jurisdiction; its time is the profile's last
// change.
const COLUMNS = ["Attorney", "Last changed", "Stage"];

export default async function AttorneysPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly section?: string | string[];
    readonly page?: string | string[];
    readonly q?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/attorneys", null, searchParams);
  const { section, page, q } = await searchParams;
  const workspace = await resolveComplianceWorkspace(
    ADMINISTRATION_SOURCES,
    STAGES.some((stage) => stage === section) ? section : undefined,
    page,
    q,
  );
  if (workspace.status !== "ready") {
    return refusalPage(workspace, "/staff/attorneys", "Attorneys");
  }
  // The attorney records are the page: without them (not held, or not
  // readable right now) nothing of the workspace is shown.
  if (workspace.sections.records !== "ready") {
    return refusalPage(
      {
        status:
          workspace.sections.records === "not_held" ? "denied" : "unavailable",
      },
      "/staff/attorneys",
      "Attorneys",
    );
  }
  const records = workspace.records ?? [];
  const search = workspace.search;
  const filtered = search !== null;
  const pager = workspace.pager ?? { page: 1, hasNext: false };
  const stageBase = `/staff/attorneys?section=${workspace.section}`;
  const base =
    search === null
      ? stageBase
      : `${stageBase}&${new URLSearchParams({ q: search }).toString()}`;
  return (
    <StaffFrame
      title="Attorneys"
      subtitle="Attorney profiles by stage, in your scope."
      lead={
        <p>
          Each status is separate. A profile stage does not verify credentials,
          authorize a practice area or make an attorney eligible.
        </p>
      }
      local
    >
      <TabLinks
        label="Attorney profiles by stage"
        links={STAGES.map((stage) => ({
          href: `/staff/attorneys?section=${stage}`,
          label: COMPLIANCE_SECTION_LABELS[stage],
        }))}
        current={stageBase}
      />
      <p className="st-emd">{COMPLIANCE_SECTION_NOTES[workspace.section]}</p>
      <AppForm
        className="st-pol-filters"
        action="/staff/attorneys"
        role="search"
        aria-label="Search attorneys"
      >
        <input type="hidden" name="section" value={workspace.section} />
        <label className="st-pol-filter">
          <span>Search</span>
          <input
            className="inp"
            type="search"
            name="q"
            defaultValue={search ?? ""}
            maxLength={80}
            placeholder="Attorney name"
          />
        </label>
        <span className="st-pol-filterbtns">
          <button className="btn btn-line btn-sm" type="submit">
            Show
          </button>
          {filtered ? (
            <AppLink className="btn btn-quiet btn-sm" href={stageBase}>
              Clear search
            </AppLink>
          ) : null}
        </span>
      </AppForm>
      {filtered ? (
        <p className="st-emd">
          {`Profiles at this stage whose name contains “${search}”, across every page.`}
        </p>
      ) : null}
      <ListBox
        label={COMPLIANCE_SECTION_LABELS[workspace.section]}
        columns={COLUMNS}
      >
        {records.length === 0 ? (
          <Empty
            title={
              pager.page === 1
                ? filtered
                  ? "No profile at this stage matches the search."
                  : "There is nothing in this section."
                : "There is nothing on this page."
            }
          />
        ) : (
          records.map((record) => {
            const stage = PROFILE_STAGE_LABELS[record.profileState];
            return (
              <ListRow
                key={`${record.recordType}-${record.recordId}`}
                href={
                  workspace.attorneyPages
                    ? `/staff/attorneys/${record.attorneyId}`
                    : undefined
                }
                columns={4}
              >
                <Cell label="Attorney" strong>
                  {record.displayName ?? "No name recorded"}
                </Cell>
                <Cell label="Last changed">
                  {record.recordedAt === null ? (
                    "Not recorded"
                  ) : (
                    <LocalTime at={record.recordedAt} />
                  )}
                </Cell>
                <PillCell label="Stage" tone={stage.tone}>
                  {stage.label}
                </PillCell>
              </ListRow>
            );
          })
        )}
      </ListBox>
      {workspace.attorneyPages ? null : (
        <p className="st-emd">
          An attorney&apos;s own page needs verification access for every
          jurisdiction, so the rows above do not open one.
        </p>
      )}
      {pager.page === 1 && !pager.hasNext ? null : (
        <PagerRow
          note={`Page ${pager.page} of this stage.`}
          previous={pager.page > 1 ? `${base}&page=${pager.page - 1}` : null}
          next={pager.hasNext ? `${base}&page=${pager.page + 1}` : null}
        />
      )}
    </StaffFrame>
  );
}
