// Jurisdictions (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access; the jurisdictions listed
// are only those the caller's own session may read under the row policies,
// one page at a time, by code. The one query value read, page, only asks
// which page to show; the server checks it. Creating a jurisdiction is
// offered only with the global jurisdiction-configuration grant, and a new
// jurisdiction is never live.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Marketplace):
// the design's list of jurisdictions, each row opening its record, then the
// pager and the creation form.
//
// DEV-001 release 4 (pass 15a; the owner's design, Marketplace ›
// Jurisdictions; HOSTED-UX-AUDIT 4.5 and S5): the jurisdictions as a table
// (name, region type, status) with "Add a jurisdiction" opening its panel
// beside the table (?add=jurisdiction): a state, DC or territory picked from
// a list fills the name, region type and code (a typing aid; nothing exists
// until staff save). A row opens the jurisdiction's record beside the
// table (/staff/jurisdictions/[jurisdiction]).
//
// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01): the
// add panel also offers "Add all US states" (every missing state and the
// District of Columbia, each created as not supported through the same staff
// write), and below the table staff keep the licence-type and coverage-type
// option lists applicants choose from.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveCredentialOptions,
  resolveJurisdictionList,
} from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import { RecordSplit } from "../../../src/presentation/staff-record.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { pageHref, PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import { AddJurisdictionPanel, JurisdictionTable } from "../marketplace.tsx";
import { CredentialOptionsPanel } from "./credential-options.tsx";

export const metadata: Metadata = {
  title: "Jurisdictions",
  robots: { index: false, follow: false },
};

export default async function JurisdictionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly add?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/jurisdictions");
  const { page, add } = await searchParams;
  const view = await resolveJurisdictionList(STAFF_CONFIGURATION_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/jurisdictions", "Jurisdictions");
  }
  // DEV-001 release 6 (pass 17c1): the credential option lists, for holders
  // of the jurisdiction-configuration capability (the read answers nothing
  // otherwise, and the panel is then not drawn).
  const options = await resolveCredentialOptions(STAFF_CONFIGURATION_SOURCES);
  const base = pageHref("/staff/jurisdictions", view.pager.page);
  const adding = add === "jurisdiction";
  return (
    <StaffFrame
      title="Marketplace"
      subtitle="Practice areas and jurisdictions."
    >
      <div className="st-ph">
        <p className="st-emd">
          {`${view.jurisdictions.length} ${view.jurisdictions.length === 1 ? "jurisdiction" : "jurisdictions"} on this page.`}
        </p>
        <span className="grow"></span>
        {view.canCreate ? (
          <AppLink
            className="btn btn-ink btn-sm"
            href={`${base}${base.includes("?") ? "&" : "?"}add=jurisdiction`}
          >
            Add a jurisdiction
          </AppLink>
        ) : null}
      </div>
      <RecordSplit
        list={
          <JurisdictionTable
            jurisdictions={view.jurisdictions}
            selected={null}
            hrefOf={(id) => `/staff/jurisdictions/${id}`}
            firstPage={view.pager.page === 1}
          />
        }
        record={
          adding ? (
            <AddJurisdictionPanel closeHref={base} canCreate={view.canCreate} />
          ) : null
        }
      />
      <PagerLinks
        pager={view.pager}
        base="/staff/jurisdictions"
        noun="jurisdictions"
        shown={view.jurisdictions.length}
      />
      {view.canCreate ? null : (
        <p className="st-emd">
          Adding a jurisdiction needs the jurisdiction-configuration capability
          for all jurisdictions.
        </p>
      )}
      {options.status === "ready" && options.canManage ? (
        <CredentialOptionsPanel
          licenseTypes={options.licenseTypes}
          coverageTypes={options.coverageTypes}
        />
      ) : null}
    </StaffFrame>
  );
}
