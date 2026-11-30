// The account pages' layout (DEV-001).
//
// Rendered on the server for every request: the signed-in account strip
// (who is signed in, as which role, the account's other workspaces and
// sign-out) above each account page. Every page keeps its own access
// decision; the layout decides nothing and reads no route parameter, query,
// header or cookie of its own.

import { connection } from "next/server";
import type { ReactNode } from "react";

import { SignedInStrip } from "./strip.tsx";

export default async function AccountLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  // DEV-001 pass 15c: one area, so a page drawn in the staff frame (the
  // sign-in security pages of a staff member) fills the window below the
  // strip, as in the staff layout.
  return (
    <div className="rz-acct-area">
      <SignedInStrip area={null} />
      {children}
    </div>
  );
}
