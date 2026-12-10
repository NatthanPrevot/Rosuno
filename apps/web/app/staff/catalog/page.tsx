// Practice-area catalog (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access: the catalog needs the
// jurisdiction-configuration capability for all jurisdictions, exactly as its
// row policy and its functions do. Practice areas are listed one page at a
// time, by code. The one query value read, page, only asks which page to
// show; the server checks it.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Marketplace,
// practice areas): the design's list, each row holding its activity form,
// then the pager and the creation form. DEV-001 pass 6: each listed area's
// subcategories (pass 5), with their on/off and approval changes and the
// creation form, in one disclosure per area. DEV-001 pass 7 (PASS6-SPEC
// §1.3, J-5): each listed area's home page text (the summary and example
// situations the home page's legal-issue explorer shows), one disclosure per
// area, saved through the audited staff change; nothing is pre-filled
// beyond what was saved.
//
// DEV-001 release 4 (pass 15a; the owner's design, Marketplace › Practice
// areas; HOSTED-UX-AUDIT 4.5 and S5): the practice areas as a table, the
// selected area's record in a panel beside it (?area=, matched against the
// areas this page listed; "new" opens the new practice area), with its
// catalog facts, its focus items (subcategories) and their "Approval
// required", their creation as tokens, its home page text and a link to the
// requests; codes only under Technical details. Each form is the existing
// one, posting to the existing action.
//
// DEV-001 release 6 (pass 18c; the owner's direction of 2026-12-05,
// DEC-20261205-REFERENCE-CATALOGS): the practice-area library, full width
// (resolvePracticeAreaLibrary): every area with its specializations,
// attorneys, jurisdictions and open requests, searched and filtered by
// status (q and status, read strictly; an unknown value filters nothing).
// A row opens the area's own page (/staff/catalog/[area]); "New practice
// area" opens its panel beside the table (?area=new).

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  filterLibrary,
  libraryFilterOf,
  resolvePracticeAreaLibrary,
} from "../../../src/application/staff-catalogs.ts";
import { STAFF_CATALOG_SOURCES } from "../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import { RecordSplit } from "../../../src/presentation/staff-record.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { LibraryFilters, LibraryTable } from "../catalogs.tsx";
import { BoundNotice, refusalPage, StaffFrame } from "../frame.tsx";
import { NewPracticeAreaPanel } from "../marketplace.tsx";

export const metadata: Metadata = {
  title: "Practice-area library",
  robots: { index: false, follow: false },
};

type Query = string | string[] | undefined;

export default async function CatalogPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly q?: Query;
    readonly status?: Query;
    readonly area?: Query;
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/catalog", null, searchParams);
  const { q, status, area } = await searchParams;
  const view = await resolvePracticeAreaLibrary(STAFF_CATALOG_SOURCES);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/catalog", "Practice-area library");
  }
  const filter = libraryFilterOf({ q, status });
  const filtered = filter.q !== "" || filter.status !== "";
  const areas = filterLibrary(view.areas, filter);
  const active = view.areas.filter((candidate) => candidate.active).length;
  const specializations = view.areas.reduce(
    (sum, candidate) => sum + candidate.subcategories,
    0,
  );
  return (
    <StaffFrame
      title="Practice areas"
      subtitle="Practice areas and jurisdictions."
    >
      <div className="st-ph">
        <p className="st-emd">
          {filtered
            ? `${areas.length} of ${view.areas.length} practice areas match.`
            : `${view.areas.length} practice areas (${active} active) with ${specializations} specializations.`}
        </p>
        <span className="grow"></span>
        <AppLink className="btn btn-ink btn-sm" href="/staff/catalog?area=new">
          New practice area
        </AppLink>
      </div>
      <LibraryFilters filter={filter} />
      <BoundNotice complete={view.complete} noun="practice areas" />
      <RecordSplit
        list={<LibraryTable areas={areas} filtered={filtered} />}
        record={
          area === "new" ? (
            <NewPracticeAreaPanel closeHref="/staff/catalog" />
          ) : null
        }
      />
      <p className="st-emd">
        An active practice area can be requested by attorneys and chosen by
        clients; each attorney&apos;s request is still decided per jurisdiction.
        A practice area that records refer to is retired (made inactive), never
        deleted.
      </p>
    </StaffFrame>
  );
}
