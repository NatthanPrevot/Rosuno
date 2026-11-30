// Signed-in workspace routing (DEV-001).
//
// Where a sign-in without a continuation lands, and where the email
// confirmation's completion and finish step continue. Rendered on the server
// for every request, it renders nothing of its own: the centralized routing
// module (src/application/workspace-routing.ts) decides the one destination
// from existing reads only: staff to the staff workspace; an existing
// attorney profile by its standing (the application while it is prepared,
// the application status page while it is reviewed, suspended or removed,
// the attorney workspace once approved); an account created through the
// attorney entry with no attorney profile to start the application; and the
// home page otherwise (DEV-001 pass 15c: a client's landing page). A request
// that is not signed in goes to sign-in; anything unreadable, an account
// without a Rosuno User or an inactive account fails closed to the neutral
// account page, which decides what it shows again, as every destination
// does. Nothing the caller sends chooses the destination, and it confers
// nothing.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { resolveWorkspaceDestination } from "../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_SOURCES } from "../../src/infrastructure/identity/account-standing-source.ts";

export const metadata: Metadata = {
  title: "Your workspace",
  robots: { index: false, follow: false },
};

export default async function WorkspacePage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  redirect(await resolveWorkspaceDestination(ACCOUNT_STANDING_SOURCES));
}
