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

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveCatalog } from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import {
  RecordSide,
  RecordSplit,
} from "../../../src/presentation/staff-record.tsx";
import { Empty } from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { pageHref, PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import {
  NewPracticeAreaPanel,
  PracticeAreaRecord,
  PracticeAreaTable,
} from "../marketplace.tsx";

export const metadata: Metadata = {
  title: "Practice-area catalog",
  robots: { index: false, follow: false },
};

export default async function CatalogPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: string | string[];
    readonly area?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/catalog");
  const { page, area } = await searchParams;
  const view = await resolveCatalog(STAFF_CONFIGURATION_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/catalog", "Practice-area catalog");
  }
  // The open record: "new", or an area this page listed (matched against
  // the list the use case answered; anything else opens nothing found).
  const base = pageHref("/staff/catalog", view.pager.page);
  const join = base.includes("?") ? "&" : "?";
  const wanted = typeof area === "string" && area !== "" ? area : null;
  const open =
    wanted === null
      ? null
      : (view.areas.find((candidate) => candidate.id === wanted) ?? wanted);
  return (
    <StaffFrame
      title="Marketplace"
      subtitle="Practice areas and jurisdictions."
    >
      <div className="st-ph">
        <p className="st-emd">
          {`${view.areas.length} ${view.areas.length === 1 ? "practice area" : "practice areas"} on this page.`}
        </p>
        <span className="grow"></span>
        <AppLink className="btn btn-ink btn-sm" href={`${base}${join}area=new`}>
          New practice area
        </AppLink>
      </div>
      <RecordSplit
        list={
          <PracticeAreaTable
            areas={view.areas}
            subcategories={view.subcategories}
            presentations={view.presentations}
            selected={
              typeof open === "object" && open !== null ? open.id : null
            }
            hrefOf={(id) => `${base}${join}area=${id}`}
            firstPage={view.pager.page === 1}
          />
        }
        record={
          open === null ? null : open === "new" ? (
            <NewPracticeAreaPanel closeHref={base} />
          ) : typeof open === "string" ? (
            <RecordSide
              titleId="marketplace-area-title"
              title="Practice area not on this page"
              closeHref={base}
              closeLabel="Back to practice areas"
            >
              <Empty
                title="This practice area isn't on this page of the catalog."
                note="Practice areas are listed by code, one page at a time; open it from the page that lists it."
                small
              />
            </RecordSide>
          ) : (
            <PracticeAreaRecord
              area={open}
              subcategories={
                view.subcategories === null
                  ? null
                  : (view.subcategories[open.id] ?? [])
              }
              presentation={view.presentations?.[open.id] ?? null}
              presentationsReadable={view.presentations !== null}
              closeHref={base}
            />
          )
        }
      />
      <PagerLinks
        pager={view.pager}
        base="/staff/catalog"
        noun="practice areas"
        shown={view.areas.length}
      />
    </StaffFrame>
  );
}
