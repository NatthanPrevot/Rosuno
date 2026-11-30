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

import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveAttorneyUnreadCount } from "../../src/application/notification-center.ts";
import { ATTORNEY_CENTER_SOURCES } from "../../src/infrastructure/communications/communication-adapter.ts";
import { NotificationBell } from "../../src/presentation/notification-bell.tsx";
import { SignedInStrip } from "../account/strip.tsx";
import { AttorneyPresence } from "./presence.tsx";

export default async function AttorneyLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const unread = await resolveAttorneyUnreadCount(ATTORNEY_CENTER_SOURCES);
  return (
    <div className="rz-acct-area">
      <SignedInStrip
        area="attorney"
        notifications={
          unread.status === "ready" ? (
            <NotificationBell
              href="/attorney/notifications"
              unread={unread.unread}
            />
          ) : null
        }
      />
      {children}
      <AttorneyPresence />
    </div>
  );
}
