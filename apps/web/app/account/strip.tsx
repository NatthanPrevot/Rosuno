// The signed-in account strip of an area's layout (DEV-001).
//
// Server-only. Each signed-in area (the client, attorney, staff and account
// pages) draws it once above its pages: the centralized account standing
// (src/application/workspace-routing.ts), read for the request through its
// own session, says who is signed in, as which role, and which other
// workspaces the account holds; sign-out is the existing server action. A
// request that is not signed in, or whose standing cannot be read, draws
// nothing here (each page shows its own signed-out or unavailable state).
// It reads nothing the request carries and decides no access. DEV-001
// (hosted E2E D6): it reads the standing with the staff requests for more
// information (only for an application in progress), so its label matches
// the application page ("More information needed"). DEV-001 release 6
// (pass 18b): and the account avatar menu's destinations from the same read.

import type { ReactNode } from "react";

import {
  accountMenuLinksOf,
  accountSummaryOf,
  resolveAccountStanding,
  type WorkspaceRole,
} from "../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_WITH_REQUESTS } from "../../src/infrastructure/identity/account-standing-source.ts";
import { accountMenuViewOf } from "../../src/presentation/account-menu-view.ts";
import { AccountMenu } from "../../src/presentation/account-menu.tsx";
import { AccountStrip } from "../../src/presentation/account-strip.tsx";
import { signOut } from "../sign-in/actions.ts";

export async function SignedInStrip({
  area,
  notifications = null,
  notificationsHref = null,
}: {
  readonly area: WorkspaceRole | null;
  // DEV-001 pass 8: the notification bell the area's layout read, if any.
  readonly notifications?: ReactNode;
  // DEV-001 release 6 (pass 18b): the area's notification center, listed in
  // the account menu.
  readonly notificationsHref?: string | null;
}) {
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_WITH_REQUESTS);
  const summary = accountSummaryOf(standing, area);
  const links = accountMenuLinksOf(standing, area);
  return summary === null || links === null ? null : (
    <AccountStrip
      view={summary}
      menu={
        <AccountMenu
          view={accountMenuViewOf(summary, links, notificationsHref)}
          signOut={signOut}
          variant="strip"
        />
      }
      notifications={notifications}
    />
  );
}
