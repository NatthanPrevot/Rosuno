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

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveJurisdiction,
  resolveLaunch,
  resolveLaunchList,
} from "../../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { RecordSplit } from "../../../../src/presentation/staff-record.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage, StaffFrame } from "../../frame.tsx";
import { JurisdictionRecord, JurisdictionTable } from "../../marketplace.tsx";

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
  const view = await resolveJurisdiction(
    STAFF_CONFIGURATION_SOURCES,
    jurisdiction,
  );
  const launch = await resolveLaunch(STAFF_CONFIGURATION_SOURCES, jurisdiction);
  const list = await resolveLaunchList(STAFF_CONFIGURATION_SOURCES);
  if (view.status !== "ready" && launch.status !== "ready") {
    return refusalPage(
      view,
      "/staff/jurisdictions/[jurisdiction]",
      "Jurisdiction",
      params,
    );
  }
  const row =
    view.status === "ready"
      ? view.jurisdiction
      : launch.status === "ready"
        ? launch.jurisdiction
        : null;
  if (row === null) {
    return null;
  }
  // The table beside the record: the jurisdictions the caller can read (or
  // this one alone when that list cannot be read now).
  const rows = list.status === "ready" ? list.jurisdictions : [row];
  return (
    <StaffFrame
      title="Marketplace"
      subtitle="Practice areas and jurisdictions."
    >
      <RecordSplit
        list={
          <JurisdictionTable
            jurisdictions={rows}
            selected={row.id}
            hrefOf={(id) => `/staff/jurisdictions/${id}`}
            firstPage
          />
        }
        record={
          <JurisdictionRecord
            row={row}
            facts={view.status === "ready" ? view : null}
            launch={launch.status === "ready" ? launch : null}
            closeHref="/staff/jurisdictions"
            closeLabel="Back to jurisdictions"
          />
        }
      />
    </StaffFrame>
  );
}
