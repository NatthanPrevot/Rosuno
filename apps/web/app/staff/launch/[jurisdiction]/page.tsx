// One jurisdiction's launch gates and launch authorization (MVP-001 S1).
//
// Rendered on the server for every request. The route segment only names
// which jurisdiction to look at: a fresh staff identity and the database's
// own capability predicate for exactly that jurisdiction decide access and
// what is offered. Gate definitions and evaluations need the jurisdiction-
// configuration capability; a launch authorization, a human decision, needs
// the launch-authorization capability. Nothing here makes a jurisdiction
// live: that is a lifecycle change the database decides.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Marketplace launch
// record): the design's record panel with the required gates passed as its
// key fact, the launch readiness, the gates and their evaluations, and the
// launch authorizations, each with its unchanged forms.
//
// DEV-001 release 4 (pass 15a): the same table and jurisdiction record as
// /staff/jurisdictions/[jurisdiction] (launch conditions, authorizations,
// lifecycle and service areas together); a holder of the launch
// authorization alone sees the launch parts and is told which others need
// another permission.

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
  title: "Launch gates and authorization",
  robots: { index: false, follow: false },
};

export default async function JurisdictionLaunchPage({
  params,
}: {
  readonly params: Promise<{ readonly jurisdiction: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/launch/[jurisdiction]", params);
  const { jurisdiction } = await params;
  const view = await resolveLaunch(STAFF_CONFIGURATION_SOURCES, jurisdiction);
  const facts = await resolveJurisdiction(
    STAFF_CONFIGURATION_SOURCES,
    jurisdiction,
  );
  const list = await resolveLaunchList(STAFF_CONFIGURATION_SOURCES);
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/launch/[jurisdiction]",
      "Launch gates and authorization",
      params,
    );
  }
  // The table beside the record: the jurisdictions the caller can read (or
  // this one alone when that list cannot be read now).
  const rows =
    list.status === "ready" ? list.jurisdictions : [view.jurisdiction];
  return (
    <StaffFrame
      title="Jurisdictions"
      subtitle="Practice areas and jurisdictions."
    >
      <RecordSplit
        list={
          <JurisdictionTable
            jurisdictions={rows}
            selected={view.jurisdiction.id}
            hrefOf={(id) => `/staff/launch/${id}`}
            firstPage
          />
        }
        record={
          <JurisdictionRecord
            row={view.jurisdiction}
            facts={facts.status === "ready" ? facts : null}
            launch={view}
            closeHref="/staff/launch"
            closeLabel="Back to launch"
          />
        }
      />
    </StaffFrame>
  );
}
