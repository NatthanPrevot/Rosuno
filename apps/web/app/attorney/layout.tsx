// The attorney area's layout (DEV-001).
//
// Rendered on the server for every request: the signed-in account strip
// (who is signed in, as which role, the account's other workspaces and
// sign-out) above each attorney page, and the workspace presence (the Talk
// Now heartbeat, the sidebar's Talk Now switch and the incoming-request
// alert), so Talk Now stays alive and a request is seen on every attorney
// page. Every page keeps its own step-up gate and its own access decision;
// the layout decides nothing and reads no route parameter, query, header or
// cookie of its own, and the presence asks the server through the same
// step-up gate as every attorney action. DEV-001 pass 8: the account strip
// carries the notification bell with the count of the attorney's own unread
// notifications, read through the notification center's own use case
// (resolveAttorneyUnreadCount: the attorney principal, and the database's
// aal2 rule); with no answer (a session not stepped up included) there is no
// bell.
//
// DEV-001 release 6 (pass 17a; the owner's directive: workspace shells stay
// in place between views): for an attorney whose session passes the step-up
// gate (asked as the staff layout asks it, sending nothing anywhere) the
// layout also draws the workspace frame and its sidebar (AttorneyShell: the
// workspace's once approved, the applicant's before), so they stay mounted
// while the attorney moves between the workspace's pages and each page draws
// only its column; the application's own pages draw their own frame inside
// it, as before. Anyone else (not stepped up, another kind of account, or an
// answer that could not be read) gets the pages as before, each drawing its
// own frame. This is presentation
// only: every page still runs its own step-up gate and its own use case, and
// a page that refuses draws its own refusal frame.
//
// DEV-001 release 6 (pass 18b; the owner's direction): the strip's bell
// opens the latest notifications (app/notification-bells.tsx) and the strip ends
// with the account avatar menu.
//
// DEV-001 release 6 staging fixes (F6; the owner's decision on time zones):
// for a stepped-up attorney the layout also reads the attorney's own
// preferred time zone (in parallel with the workspace's access read) and
// shows every time in the area in it (ViewerZoneProvider: LocalTime and the
// zone labels); with none recorded the browser's zone is shown, as before,
// and saved once as the preference (AttorneyZoneDefault). Display only.

import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { resolveAttorneyWorkspaceAccess } from "../../src/application/attorney-access.ts";
import {
  resolvePreferredZone,
  type PreferredZoneView,
} from "../../src/application/attorney-schedule.ts";
import { ATTORNEY_PRINCIPAL_SOURCE } from "../../src/infrastructure/identity/attorney-principal-source.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { AttorneyShell } from "../../src/presentation/attorney-shell.tsx";
import { ViewerZoneProvider } from "../../src/presentation/local-time.tsx";
import { AttorneyBell } from "../notification-bells.tsx";
import { steppedUp } from "../account/gate.ts";
import { SignedInStrip } from "../account/strip.tsx";
import { AttorneyPresence } from "./presence.tsx";
import { AttorneyZoneDefault } from "./zone-default.tsx";

// Which workspace frame is drawn here, if any: for a stepped-up session of
// an attorney, as the workspace's own access read answers it, the
// workspace's sidebar once approved and the applicant's before.
async function workspaceShown(): Promise<"approved" | "applicant" | null> {
  if (!(await steppedUp("attorney"))) {
    return null;
  }
  const access = await resolveAttorneyWorkspaceAccess({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    attorney: ATTORNEY_PRINCIPAL_SOURCE,
  });
  if (access.status !== "granted") {
    return null;
  }
  return access.stage === "approved" ? "approved" : "applicant";
}

// The stepped-up attorney's own preferred time zone; unknown for anyone
// else (the database answers only the caller's own).
async function preferredZone(): Promise<PreferredZoneView> {
  if (!(await steppedUp("attorney"))) {
    return { status: "unknown" };
  }
  return resolvePreferredZone(ATTORNEY_SCHEDULE_SOURCES);
}

export default async function AttorneyLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const [shown, zone] = await Promise.all([workspaceShown(), preferredZone()]);
  return (
    <ViewerZoneProvider zone={zone.status === "set" ? zone.zone : null}>
      <div className="rz-acct-area">
        {/* DEV-001 release 6 (pass 17a): the bell streams in on its own
          (Suspense), so the page never waits for it; pass 18b: it opens the
          latest notifications (app/notification-bells.tsx). */}
        <SignedInStrip
          area="attorney"
          notifications={
            <Suspense fallback={null}>
              <AttorneyBell />
            </Suspense>
          }
          notificationsHref="/attorney/notifications"
        />
        {shown === null ? (
          children
        ) : (
          <AttorneyShell stage={shown}>{children}</AttorneyShell>
        )}
        <AttorneyPresence />
        {shown !== null && zone.status === "none" ? (
          <AttorneyZoneDefault />
        ) : null}
      </div>
    </ViewerZoneProvider>
  );
}
