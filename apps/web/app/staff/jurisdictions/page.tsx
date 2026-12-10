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
//
// DEV-001 release 6 (pass 18c; the owner's direction of 2026-12-05,
// DEC-20261205-REFERENCE-CATALOGS): the 50 states and the District of
// Columbia are in the reference catalog (migration 20261216010000), so the
// "Add all US states" action is gone. The page is a full-width directory of
// every jurisdiction the caller configures (resolveJurisdictionDirectory),
// with its marketplace status, readiness, core policies, launch gates and
// attorneys, searched and filtered by status and readiness (q, status and
// readiness, read strictly; an unknown value filters nothing). A row opens
// the jurisdiction's own management page. "Add a jurisdiction" stays for
// anything else (a territory), and the option lists gain the identity checks
// an authenticator reset records (owner decision #40).

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  directoryFilterOf,
  filterDirectory,
  resolveJurisdictionDirectory,
} from "../../../src/application/staff-catalogs.ts";
import {
  resolveCredentialOptions,
  resolveJurisdictionList,
} from "../../../src/application/staff-configuration.ts";
import { STAFF_CATALOG_SOURCES } from "../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import { RecordSplit } from "../../../src/presentation/staff-record.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { DirectoryFilters, DirectoryTable } from "../catalogs.tsx";
import { BoundNotice, refusalPage, StaffFrame } from "../frame.tsx";
import { AddJurisdictionPanel } from "../marketplace.tsx";
import { Disclosure } from "../../../src/presentation/design-system.tsx";
import { CredentialOptionsPanel } from "./credential-options.tsx";

export const metadata: Metadata = {
  title: "Jurisdictions",
  robots: { index: false, follow: false },
};

type Query = string | string[] | undefined;

export default async function JurisdictionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly q?: Query;
    readonly status?: Query;
    readonly readiness?: Query;
    readonly add?: Query;
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/jurisdictions", null, searchParams);
  const { q, status, readiness, add } = await searchParams;
  const view = await resolveJurisdictionDirectory(STAFF_CATALOG_SOURCES);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/jurisdictions", "Jurisdictions");
  }
  const filter = directoryFilterOf({ q, status, readiness });
  const filtered =
    filter.q !== "" || filter.status !== "" || filter.readiness !== "";
  const rows = filterDirectory(view.rows, filter);
  // Whether the caller may add a jurisdiction (the global configuration
  // grant), from the existing list's own answer.
  const list = await resolveJurisdictionList(STAFF_CONFIGURATION_SOURCES, "1");
  const canCreate = list.status === "ready" && list.canCreate;
  // DEV-001 release 6 (pass 17c1): the credential option lists, for holders
  // of the jurisdiction-configuration capability (the read answers nothing
  // otherwise, and the panel is then not drawn).
  const options = await resolveCredentialOptions(STAFF_CONFIGURATION_SOURCES);
  const adding = add === "jurisdiction";
  return (
    <StaffFrame
      title="Jurisdictions"
      subtitle="Practice areas and jurisdictions."
    >
      <div className="st-ph">
        <p className="st-emd">
          {filtered
            ? `${rows.length} of ${view.rows.length} jurisdictions match.`
            : `${view.rows.length} ${view.rows.length === 1 ? "jurisdiction" : "jurisdictions"}.`}
        </p>
        <span className="grow"></span>
        {canCreate ? (
          <AppLink
            className="btn btn-line btn-sm"
            href="/staff/jurisdictions?add=jurisdiction"
          >
            Add a territory or other jurisdiction
          </AppLink>
        ) : null}
      </div>
      <DirectoryFilters filter={filter} />
      <BoundNotice complete={view.complete} noun="jurisdictions" />
      <RecordSplit
        list={<DirectoryTable rows={rows} filtered={filtered} />}
        record={
          adding ? (
            <AddJurisdictionPanel
              closeHref="/staff/jurisdictions"
              canCreate={canCreate}
            />
          ) : null
        }
      />
      <p className="st-emd">
        Every state and the District of Columbia is listed, starting as
        unsupported. Nothing here activates a jurisdiction, authorises a
        practice area or adopts a policy.
      </p>
      {options.status === "ready" && options.canManage ? (
        <Disclosure summary="Licence and insurance options applicants choose from">
          <CredentialOptionsPanel
            licenseTypes={options.licenseTypes}
            coverageTypes={options.coverageTypes}
          />
        </Disclosure>
      ) : null}
    </StaffFrame>
  );
}
