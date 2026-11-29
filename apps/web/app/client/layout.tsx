// The client area's layout (DEV-001).
//
// Rendered on the server for every request: the signed-in account strip
// (who is signed in, as which role, the account's other workspaces and
// sign-out) above each client page. Every page keeps its own access
// decision; the layout decides nothing and reads no route parameter, query,
// header or cookie of its own.

import { connection } from "next/server";
import type { ReactNode } from "react";

import { SignedInStrip } from "../account/strip.tsx";

export default async function ClientLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  return (
    <>
      <SignedInStrip area="client" />
      {children}
    </>
  );
}
