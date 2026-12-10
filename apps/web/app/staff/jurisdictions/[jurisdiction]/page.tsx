// One jurisdiction: lifecycle and service areas (MVP-001 S1).
//
// Rendered on the server for every request. The route segment only names
// which jurisdiction to look at: a fresh staff identity and the database's
// own capability predicate for exactly that jurisdiction decide access, and
// a jurisdiction the caller's session cannot read looks exactly like one
// that does not exist. LIVE is decided by the database from the launch gates
// and the human launch authorization.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Marketplace record):
// the design's record panel with the lifecycle pill, the jurisdiction, its
// lifecycle form, the link to its launch gates and its service areas.
//
// DEV-001 release 4 (pass 15a; the owner's design, Marketplace ›
// Jurisdictions record; HOSTED-UX-AUDIT 4.5 and S5): the jurisdictions'
// table with this jurisdiction's record beside it: its facts in plain words
// (with its regulatory mode where the caller may read it), the lifecycle as
// a read-only stepper and its change, the launch conditions as a checklist
// of the gates (resolveLaunch, the same record /staff/launch/[jurisdiction]
// shows), the launch authorizations, the service areas, and Technical
// details for the codes. A part the caller's capability does not open says
// so instead of disappearing; the page is refused only when neither opens.
//
// DEV-001 release 6 (pass 18c; the owner's direction of 2026-12-05,
// DEC-20261205-REFERENCE-CATALOGS): the jurisdiction's own full-width
// management page (resolveJurisdictionManagement): marketplace status with
// the existing lifecycle and launch flow, practice areas, attorney
// requirements, payment architecture and platform fees, cancellation and
// refunds, verification requirements and the readiness checklist, each
// policy "Not decided" until an approved version applies, with a link to
// Approvals; then the related records and, only for an unsupported
// jurisdiction nothing refers to, its deletion (otherwise retire it through
// its status). Nothing on the page activates anything.

import { resolveIdentityConfig } from "../../../../src/application/staff-identity.ts";
import { STAFF_IDENTITY_SOURCES } from "../../../../src/infrastructure/staff/staff-identity-adapter.ts";
import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveJurisdictionManagement } from "../../../../src/application/staff-catalogs.ts";
import {
  resolveJurisdiction,
  resolveLaunch,
} from "../../../../src/application/staff-configuration.ts";
import { STAFF_CATALOG_SOURCES } from "../../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { requireSteppedUp } from "../../../account/gate.ts";
import { JurisdictionManagementPage } from "../../catalogs.tsx";
import { refusalPage, StaffFrame } from "../../frame.tsx";

export const metadata: Metadata = {
  title: "Jurisdiction",
  robots: { index: false, follow: false },
};

export default async function JurisdictionPage({
  params,
}: {
  readonly params: Promise<{ readonly jurisdiction: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/jurisdictions/[jurisdiction]",
    params,
  );
  const { jurisdiction } = await params;
  const view = await resolveJurisdictionManagement(
    STAFF_CATALOG_SOURCES,
    jurisdiction,
  );
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/jurisdictions/[jurisdiction]",
      "Jurisdiction",
      params,
    );
  }
  // The existing lifecycle and launch parts, where the caller's capability
  // opens them (each is refused on its own otherwise).
  // Independent reads, started together.
  const [facts, launch, identity] = await Promise.all([
    resolveJurisdiction(STAFF_CONFIGURATION_SOURCES, jurisdiction),
    resolveLaunch(STAFF_CONFIGURATION_SOURCES, jurisdiction),
    resolveIdentityConfig(STAFF_IDENTITY_SOURCES, jurisdiction),
  ]);
  return (
    <StaffFrame
      title="Jurisdictions"
      subtitle="Practice areas and jurisdictions."
      local
    >
      <JurisdictionManagementPage
        management={view.management}
        references={view.references}
        facts={facts.status === "ready" ? facts : null}
        launch={launch.status === "ready" ? launch : null}
        identity={identity.status === "ready" ? identity.config : null}
      />
    </StaffFrame>
  );
}
