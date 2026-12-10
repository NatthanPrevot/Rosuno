// Money › Payments & fees (DEV-001 release 6, pass 18d; the owner's
// direction: a per-jurisdiction view of the payment flow and fee policies,
// with refund and cancellation shown as "Not decided" while owner decisions
// #41 to #44 are pending).
//
// Rendered on the server for every request. The jurisdictions are read by
// the jurisdiction directory's own use case (a holder of a jurisdiction,
// policy or launch capability at aal2; anyone else is refused), and the one
// chosen is read by the jurisdiction page's own use case; the policies shown
// are exactly the approved versions that apply, or "Not decided". Nothing is
// written here: a policy is changed only through Approvals. The one query
// value read, jurisdiction, only names the jurisdiction to show; the server
// checks it.

import type { Metadata } from "next";
import { connection } from "next/server";

import { isUuid } from "../../../../src/application/professional-records.ts";
import {
  resolveJurisdictionDirectory,
  resolveJurisdictionManagement,
} from "../../../../src/application/staff-catalogs.ts";
import { STAFF_CATALOG_SOURCES } from "../../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { AppForm, AppLink } from "../../../../src/presentation/app-link.tsx";
import { Panel } from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { JurisdictionPaymentsAndFees } from "../../catalogs.tsx";
import { refusalPage, StaffFrame } from "../../frame.tsx";

export const metadata: Metadata = {
  title: "Fees by jurisdiction",
  robots: { index: false, follow: false },
};

export default async function PaymentsAndFeesPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly jurisdiction?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/finance/fees", null, searchParams);
  const directory = await resolveJurisdictionDirectory(STAFF_CATALOG_SOURCES);
  if (directory.status !== "ready") {
    return refusalPage(
      directory,
      "/staff/finance/fees",
      "Fees by jurisdiction",
    );
  }
  const { jurisdiction } = await searchParams;
  const rows = [...directory.rows].sort(
    (a, b) =>
      Number(b.listed) - Number(a.listed) || a.name.localeCompare(b.name),
  );
  const chosen =
    typeof jurisdiction === "string" &&
    isUuid(jurisdiction) &&
    rows.some((row) => row.id === jurisdiction)
      ? jurisdiction
      : (rows[0]?.id ?? null);
  const management =
    chosen === null
      ? null
      : await resolveJurisdictionManagement(STAFF_CATALOG_SOURCES, chosen);
  const name = rows.find((row) => row.id === chosen)?.name ?? null;
  return (
    <StaffFrame
      title="Payments"
      subtitle="How each jurisdiction's payments and fees are set, as approved."
      lead={
        <p>
          Only approved policy versions apply. A part with no approved version
          says &ldquo;Not decided&rdquo;; nothing is assumed in its place. On a
          development or staging database a development test policy may apply:
          it is marked as such and is not a regulatory requirement.
        </p>
      }
      local
    >
      {rows.length === 0 ? (
        <p className="st-emd">No jurisdiction is recorded yet.</p>
      ) : (
        <AppForm
          className="st-pol-filters"
          action="/staff/finance/fees"
          aria-label="Choose a jurisdiction"
        >
          <label className="st-pol-filter">
            <span>Jurisdiction</span>
            <select
              className="selx"
              name="jurisdiction"
              defaultValue={chosen ?? ""}
            >
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                  {row.listed ? " (attorneys listed)" : ""}
                </option>
              ))}
            </select>
          </label>
          <span className="st-pol-filterbtns">
            <button className="btn btn-line btn-sm" type="submit">
              Show
            </button>
          </span>
        </AppForm>
      )}
      {management === null ? null : management.status !== "ready" ? (
        <p className="st-emd">
          This jurisdiction&apos;s payments and fees cannot be shown right now.
        </p>
      ) : (
        <Panel id="payments-fees-title" title={name ?? "Jurisdiction"}>
          <JurisdictionPaymentsAndFees management={management.management} />
          <p className="st-itemd">
            <AppLink
              className="st-link"
              href={`/staff/jurisdictions/${management.management.jurisdiction.id}#payments`}
            >
              Open the jurisdiction page
            </AppLink>
          </p>
        </Panel>
      )}
    </StaffFrame>
  );
}
