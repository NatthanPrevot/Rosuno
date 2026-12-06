// The public header's session for one request (DEV-001 release 4, pass 15c;
// the owner's directive: administrators never appear as clients).
//
// Server-only. A signed-out request stays anonymous without any further
// read; a signed-in one reads the centralized account standing through its
// own session (src/application/workspace-routing.ts) to tell a staff member
// (whose header offers the staff workspace) from every other account. It
// reads nothing the request carries, writes nothing, and confers nothing:
// every destination decides its own access.

import type { ShellView } from "../src/application/shell.ts";
import {
  accountMenuLinksOf,
  accountSummaryOf,
  resolveAccountStanding,
  roleIn,
  siteSessionOf,
} from "../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_SOURCES } from "../src/infrastructure/identity/account-standing-source.ts";
import {
  accountMenuViewOf,
  type AccountMenuView,
} from "../src/presentation/account-menu-view.ts";
import type { SiteSession } from "../src/presentation/site-chrome.tsx";

export async function siteSessionFor(shell: ShellView): Promise<SiteSession> {
  if (shell.session !== "authenticated") {
    return "anonymous";
  }
  return siteSessionOf(await resolveAccountStanding(ACCOUNT_STANDING_SOURCES));
}

// DEV-001 release 6 (pass 18b; the owner's direction: an account avatar menu
// in place of the header's Account and Sign out, and the bell's popover in
// every shell): the public header's session, account menu and bell from one
// read of the account standing. The menu lists the destinations of the
// account's type (its highest workspace first); the bell is the client's or
// the attorney's own notification center's, by the account's highest role
// (an attorney's only once the database's aal2 rule admits the session), and
// none for a staff member (no staff notification center exists).
export type SiteAccount = {
  readonly session: SiteSession;
  readonly menu: AccountMenuView | null;
  readonly bell: "client" | "attorney" | null;
};

export async function siteAccountFor(shell: ShellView): Promise<SiteAccount> {
  if (shell.session !== "authenticated") {
    return Object.freeze({ session: "anonymous", menu: null, bell: null });
  }
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES);
  const session = siteSessionOf(standing);
  const summary = accountSummaryOf(standing, null);
  const links = accountMenuLinksOf(standing, null);
  const role = roleIn(standing, null);
  const bell = role === "client" || role === "attorney" ? role : null;
  return Object.freeze({
    session,
    menu:
      summary === null || links === null
        ? null
        : accountMenuViewOf(
            summary,
            links,
            bell === null ? null : `/${bell}/notifications`,
          ),
    bell: summary === null ? null : bell,
  });
}
