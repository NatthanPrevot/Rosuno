// The attorney area's layout (DEV-001).
//
// Rendered on the server for every request: the signed-in account strip
// (who is signed in, as which role, the account's other workspaces and
// sign-out) above each attorney page. Every page keeps its own step-up gate
// and its own access decision; the layout decides nothing and reads no route
// parameter, query, header or cookie of its own.

import { connection } from "next/server";
import type { ReactNode } from "react";

import { SignedInStrip } from "../account/strip.tsx";

export default async function AttorneyLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  return (
    <div className="rz-acct-area">
      <SignedInStrip area="attorney" />
      {children}
    </div>
  );
}
