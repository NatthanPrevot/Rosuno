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
  resolveAccountStanding,
  siteSessionOf,
} from "../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_SOURCES } from "../src/infrastructure/identity/account-standing-source.ts";
import type { SiteSession } from "../src/presentation/site-chrome.tsx";

export async function siteSessionFor(shell: ShellView): Promise<SiteSession> {
  if (shell.session !== "authenticated") {
    return "anonymous";
  }
  return siteSessionOf(await resolveAccountStanding(ACCOUNT_STANDING_SOURCES));
}
