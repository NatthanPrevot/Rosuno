// The staff workspace frame (DEV-001: the owner's UI/UX design,
// UIUX-HANDOFF-P2 build_p8, Staff.dc.html, Admin 1B).
//
// Rendered on the server for every request. The step-up gate comes first,
// then the staff home's own use case answers which staff surfaces the caller
// holds; the sidebar lists only the destinations holding one of them. The
// navigation is presentation only: every staff page decides access again
// for itself (its own use case, its own step-up gate), so a destination left
// out here is never the only thing keeping a page closed, and a destination
// shown here never opens a page the caller does not hold. A caller the staff
// home does not admit sees the frame without any navigation. The layout
// reads no route parameter, query, header or cookie of its own. DEV-001: the
// signed-in account strip (who is signed in, as which role, the account's
// other workspaces and sign-out) sits above the frame. DEV-001 pass 7 (hosted
// E2E D2 residual): the layout asks the gate without redirecting; a session
// that is not stepped up sees the frame without navigation and the staff
// home is not read, while the page's own gate (every staff page has one)
// sends the request to the step-up page asking it to return to that exact
// page. Were the layout to redirect, it could only name the staff home.

import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { resolveStaffHome } from "../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { StaffShell } from "../../src/presentation/staff-workspace.tsx";
import { steppedUp } from "../account/gate.ts";
import { SignedInStrip } from "../account/strip.tsx";
import { StaffBell } from "../notification-bells.tsx";
import { StaffNavigation, StaffViews } from "./navigation.tsx";

export default async function StaffLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const home = (await steppedUp("staff"))
    ? await resolveStaffHome(STAFF_CONFIGURATION_SOURCES)
    : null;
  if (home === null || home.status !== "ready") {
    return (
      <div className="rz-acct-area">
        <SignedInStrip area="staff" />
        <StaffShell navigation={null} views={null}>
          {children}
        </StaffShell>
      </div>
    );
  }
  // DEV-001 release 6 (pass 18d): the staff bell (the work waiting in the
  // caller's scope), streamed on its own, and the notifications page in the
  // account menu.
  return (
    <div className="rz-acct-area">
      <SignedInStrip
        area="staff"
        notifications={
          <Suspense fallback={null}>
            <StaffBell />
          </Suspense>
        }
        notificationsHref="/staff/notifications"
      />
      <StaffShell
        navigation={<StaffNavigation surfaces={home.surfaces} />}
        views={<StaffViews surfaces={home.surfaces} />}
      >
        {children}
      </StaffShell>
    </div>
  );
}
