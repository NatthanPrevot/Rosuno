// One practice area of the library (DEV-001 release 6, pass 18c; the
// owner's direction of 2026-12-05, DEC-20261205-REFERENCE-CATALOGS).
//
// Rendered on the server for every request. The route segment only names
// which practice area to look at: a fresh staff identity and the database's
// own capability predicate (the global jurisdiction-configuration grant at
// aal2) decide access, and an area the caller cannot read looks exactly
// like one that does not exist. The page shows the area's name and status
// (rename; activate or retire), its specializations (rename, on or off,
// approval, add), its availability by jurisdiction, its home page text, the
// records that refer to it and, only when nothing does, its deletion.
// Every form posts to its server action; the database decides again.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolvePracticeArea } from "../../../../src/application/staff-catalogs.ts";
import { resolvePracticeAreaParts } from "../../../../src/application/staff-configuration.ts";
import { STAFF_CATALOG_SOURCES } from "../../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { requireSteppedUp } from "../../../account/gate.ts";
import { PracticeAreaPage } from "../../catalogs.tsx";
import { refusalPage, StaffFrame } from "../../frame.tsx";

export const metadata: Metadata = {
  title: "Practice area",
  robots: { index: false, follow: false },
};

export default async function PracticeAreaRoute({
  params,
}: {
  readonly params: Promise<{ readonly area: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/catalog/[area]", params);
  const { area } = await params;
  const view = await resolvePracticeArea(STAFF_CATALOG_SOURCES, area);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/catalog/[area]", "Practice area", params);
  }
  const parts = await resolvePracticeAreaParts(
    STAFF_CONFIGURATION_SOURCES,
    area,
  );
  return (
    <StaffFrame
      title="Practice areas"
      subtitle="Practice areas and jurisdictions."
    >
      <PracticeAreaPage
        area={view.area}
        jurisdictions={view.jurisdictions}
        references={view.references}
        parts={parts.status === "ready" ? parts : null}
      />
    </StaffFrame>
  );
}
