// Intake configuration (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access: publishing needs the
// manage_intake_configuration capability for all jurisdictions, exactly as
// the publishing function does. Published versions are listed one page at a
// time, newest first; the newest is the current one. The one query value
// read, page, only asks which page to show; the server checks it. MVP-001
// S3 part 2: the page also says whether the current version asks for the
// category that routes an Intake; question sets stay one platform-wide
// sequence (PS-A1 section 1.8), so no version is tied to a category.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Marketplace,
// forms and intake): the design's list of published versions, then the
// category routing note and the publishing form in a panel.
//
// DEV-001 release 4 (pass 15b; UX plan package 9; HOSTED-UX-AUDIT 4.5 item
// 4 and S5): the design's forms table (the client intake, what uses it, the
// version in force and its questions), the question builder with the
// client's preview beside it in place of the JSON box (forms.tsx), and the
// published versions in the viewer's own time.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveIntakeConfiguration } from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { TechnicalDetails } from "../../../src/presentation/staff-record.tsx";
import {
  Cell,
  Empty,
  ListBox,
  ListRow,
  Panel,
  PillCell,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import { IntakeBuilder } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Intake configuration",
  robots: { index: false, follow: false },
};

const COLUMNS = ["Version", "Published", "Questions", "Status"] as const;
const FORM_COLUMNS = [
  "Form",
  "Used by",
  "In force since",
  "Questions",
] as const;

export default async function IntakeConfigurationPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/intake-configuration",
    null,
    searchParams,
  );
  const { page } = await searchParams;
  const view = await resolveIntakeConfiguration(
    STAFF_CONFIGURATION_SOURCES,
    page,
  );
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/intake-configuration",
      "Intake configuration",
    );
  }
  const current = view.versions.find(
    (version) => version.versionKey === view.currentVersionKey,
  );
  return (
    <StaffFrame
      title="Marketplace"
      subtitle="Forms & intake: the questions behind Help me find an attorney, with the version in force. Answers are never shown here."
      local
    >
      <ListBox label="Forms" columns={FORM_COLUMNS}>
        <ListRow columns={4}>
          <Cell label="Form" strong>
            Client intake
          </Cell>
          <Cell label="Used by">Help me find an attorney (clients)</Cell>
          <Cell label="In force since">
            {current === undefined ? (
              view.currentVersionKey === null ? (
                "Nothing published yet"
              ) : (
                "Listed below"
              )
            ) : (
              <LocalTime at={current.publishedAt} />
            )}
          </Cell>
          <Cell label="Questions">
            {current === undefined ? "—" : String(current.questions)}
          </Cell>
        </ListRow>
      </ListBox>
      {view.currentAsksCategory === null ? null : (
        <p className="st-emd">
          {view.currentAsksCategory
            ? "Category routing: the current version asks for a practice area. An Intake's category is the practice area its client saves; a missing or not-sure answer stays unresolved and is never guessed."
            : "Category routing: the current version asks for no practice area, so Intakes answered under it carry no category."}
        </p>
      )}
      <Panel id="intake-publish-title" title="Edit the client intake">
        <p className="st-emd">
          {view.currentVersionKey === null
            ? "No version is published yet: every question, wording and limit is entered here. Publishing makes it the first version."
            : "The builder starts from the version in force. Publishing makes the new version current; clients keep their saved answers and review them under it."}
        </p>
        <details
          className="st-tech st-act-details"
          open={view.currentVersionKey === null}
        >
          <summary>
            {view.currentVersionKey === null
              ? "Build the first version"
              : "Open the builder"}
          </summary>
          <div className="st-tech-body">
            <IntakeBuilder
              key={view.currentVersionKey ?? "none"}
              currentVersionKey={view.currentVersionKey}
              currentDefinition={view.currentDefinition}
              publishedKinds={view.publishedKinds}
              listedKeys={view.listedKeys}
              previewAreas={view.previewAreas}
              previewJurisdictions={view.previewJurisdictions}
            />
          </div>
        </details>
      </Panel>
      <ListBox label="Published versions, newest first" columns={COLUMNS}>
        {view.versions.length === 0 && view.pager.page === 1 ? (
          <Empty title="No question-set version is published yet." />
        ) : null}
        {view.versions.map((version) => (
          <ListRow key={version.id} columns={4}>
            <Cell label="Version" strong>
              {version.versionKey}
            </Cell>
            <Cell label="Published">
              <LocalTime at={version.publishedAt} />
            </Cell>
            <Cell label="Questions">{version.questions}</Cell>
            {version.versionKey === view.currentVersionKey ? (
              <PillCell label="Status" tone="success">
                Current
              </PillCell>
            ) : (
              <PillCell label="Status" tone="neutral">
                Earlier version
              </PillCell>
            )}
          </ListRow>
        ))}
      </ListBox>
      <PagerLinks
        pager={view.pager}
        base="/staff/intake-configuration"
        noun="versions"
        shown={view.versions.length}
      />
      <TechnicalDetails
        items={
          view.currentVersionKey === null
            ? []
            : [["Version in force", view.currentVersionKey]]
        }
      />
    </StaffFrame>
  );
}
