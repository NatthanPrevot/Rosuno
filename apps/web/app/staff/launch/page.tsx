// Launch gates and authorization: jurisdictions (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access: the jurisdiction-
// configuration or the launch-authorization capability, in some scope. The
// jurisdictions listed are only those the caller's own session may read
// under the row policies, one page at a time, by code. The one query value
// read, page, only asks which page to show; the server checks it.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Marketplace):
// the design's list of jurisdictions, each row opening its launch record.
//
// DEV-001 release 4 (pass 15a): the Marketplace's jurisdictions table (name,
// region type, status), each row opening the jurisdiction's record beside
// it with its launch conditions (/staff/launch/[jurisdiction]).

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveLaunchList } from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import { PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import { JurisdictionTable } from "../marketplace.tsx";

export const metadata: Metadata = {
  title: "Launch gates and authorization",
  robots: { index: false, follow: false },
};

export default async function LaunchPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/launch", null, searchParams);
  const { page } = await searchParams;
  const view = await resolveLaunchList(STAFF_CONFIGURATION_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/launch", "Launch gates and authorization");
  }
  return (
    <StaffFrame
      title="Jurisdictions"
      subtitle="Practice areas and jurisdictions."
      lead={
        <p>
          A jurisdiction becomes live only when every required launch
          gate&apos;s latest evaluation has passed and a staff member has
          recorded a launch authorization. Neither alone makes it live.
        </p>
      }
    >
      <JurisdictionTable
        jurisdictions={view.jurisdictions}
        selected={null}
        hrefOf={(id) => `/staff/launch/${id}`}
        firstPage={view.pager.page === 1}
      />
      <PagerLinks
        pager={view.pager}
        base="/staff/launch"
        noun="jurisdictions"
        shown={view.jurisdictions.length}
      />
    </StaffFrame>
  );
}
