// The client area's layout (DEV-001).
//
// Rendered on the server for every request: the signed-in account strip
// (who is signed in, as which role, the account's other workspaces and
// sign-out) above each client page. Every page keeps its own access
// decision; the layout decides nothing and reads no route parameter, query,
// header or cookie of its own.
//
// DEV-001 pass 7 (PASS6-SPEC §5, PASS3 N-C9): and the design's Talk Now bar.
// The client's own open requests are read through the existing use case
// (client_requests('open'), which re-verifies the client; anyone else gets
// none), and the newest Talk Now request still waiting for the attorney's
// answer, if any, is handed to the bar: the attorney's first name, the
// stored response deadline and its request page. The bar hides itself on
// the request and consultation pages.

import { connection } from "next/server";
import type { ReactNode } from "react";

import { requestPathFor } from "../../src/application/consultation-request.ts";
import { resolveClientRequests } from "../../src/application/participant-workspaces.ts";
import { CLIENT_WORKSPACE_SOURCES } from "../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  ClientTalkNowBar,
  type TalkNowBarRequest,
} from "../../src/presentation/client-talk-now-bar.tsx";
import { firstNameOf } from "../../src/presentation/consultation-labels.ts";
import { SignedInStrip } from "../account/strip.tsx";

// The newest Talk Now request of the client's own still waiting for the
// attorney's answer, or none (also when the requests cannot be read).
async function waitingTalkNowRequest(): Promise<TalkNowBarRequest | null> {
  const view = await resolveClientRequests(
    CLIENT_WORKSPACE_SOURCES,
    "open",
    "1",
  );
  if (view.status !== "ready") {
    return null;
  }
  const waiting = view.requests.find(
    (entry) =>
      entry.path === "instant" &&
      entry.displayState === "awaiting_attorney" &&
      entry.responseDeadline !== null,
  );
  return waiting === undefined || waiting.responseDeadline === null
    ? null
    : Object.freeze({
        attorneyFirstName: firstNameOf(waiting.attorneyName),
        responseDeadline: waiting.responseDeadline,
        href: requestPathFor(waiting.id),
      });
}

export default async function ClientLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const talkNow = await waitingTalkNowRequest();
  return (
    <>
      <SignedInStrip area="client" />
      <ClientTalkNowBar request={talkNow} serverNow={Date.now()} />
      {children}
    </>
  );
}
