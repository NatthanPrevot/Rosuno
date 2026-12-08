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
//
// DEV-001 pass 8 (the design's accepted variant): with no request waiting,
// the client's newest accepted Talk Now request whose Consultation has not
// ended is read through its own client read (client_talk_now_consultation,
// the same authorization as the open requests), and the bar is handed the
// attorney's first name and the client's own consultation page. The account
// strip carries the design's notification bell with the count of the
// client's own unread notifications, read through the notification center's
// own use case (resolveClientUnreadCount, the verified client); with no
// answer there is no bell.
//
// DEV-001 pass 10 (PASS3 C-ONB-3): the same open requests read, made once,
// also gives the account navigation's "N pending" beside My consultations
// (those still awaiting the attorney's answer), handed to the pages through
// a display-only provider.
//
// DEV-001 release 6 (pass 17a; the owner's directive: workspace shells stay
// in place between views): the layout also draws the site frame (the header
// with the session the trusted session source answers, and the footer) and,
// when that same open requests read admits the client, the account
// navigation (ClientShell), so they stay mounted while the client moves
// between pages and each page draws only its own part. This is presentation
// only: every page still decides its own access on the server and draws its
// own refusal.
//
// DEV-001 release 6 (pass 17b2; Client.dc.html and Main.dc.html, CX-01: the
// reference's signed-in client header and the account block of the
// navigation): the slim account strip above the page is no longer drawn
// here; for the client the open requests read admits, the shell's header
// shows My consultations with the pending count, the notification bell
// (still streamed on its own), the account's initials (the account page,
// which lists every workspace the account holds) and sign-out, and the
// navigation starts with the account's name and email address, read from
// the centralized account standing through the request's own session (as
// the strip read it).
//
// DEV-001 release 6 (pass 18b; the owner's direction): the initials open the
// account avatar menu (its destinations from the same standing read) and the
// bell opens the latest notifications.
//
// DEV-001 release 6 staging fixes (P4; the owner's decision on time zones,
// the F6 pattern): for the client the open requests read admits, the layout
// also reads the client's own preferred time zone and shows every time in
// the area in it (ViewerZoneProvider: LocalTime and the zone labels); with
// none recorded the browser's zone is shown, as before, and saved once as
// the preference (BrowserZoneDefault). Display only.

import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { requestPathFor } from "../../src/application/consultation-request.ts";
import {
  accountMenuLinksOf,
  accountSummaryOf,
  resolveAccountStanding,
} from "../../src/application/workspace-routing.ts";
import { getShellView } from "../../src/application/shell.ts";
import { clientConsultationPathFor } from "../../src/application/consultations.ts";
import {
  resolveClientRequests,
  resolveClientTalkNowConsultation,
  type ClientRequestsView,
} from "../../src/application/participant-workspaces.ts";
import { ACCOUNT_STANDING_SOURCES } from "../../src/infrastructure/identity/account-standing-source.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import {
  resolveClientZone,
  type ClientZoneView,
} from "../../src/application/preferences.ts";
import { PREFERENCE_SOURCES } from "../../src/infrastructure/workspaces/preference-adapter.ts";
import { CLIENT_WORKSPACE_SOURCES } from "../../src/infrastructure/workspaces/workspace-adapter.ts";
import { AccountMenu } from "../../src/presentation/account-menu.tsx";
import { accountMenuViewOf } from "../../src/presentation/account-menu-view.ts";
import { clientAccountViewOf } from "../../src/presentation/client-account.tsx";
import { ClientPendingCount } from "../../src/presentation/client-navigation-count.tsx";
import { ClientShell } from "../../src/presentation/client-shell.tsx";
import {
  ClientTalkNowBar,
  type TalkNowBarAccepted,
  type TalkNowBarRequest,
} from "../../src/presentation/client-talk-now-bar.tsx";
import { firstNameOf } from "../../src/presentation/consultation-labels.ts";
import { ViewerZoneProvider } from "../../src/presentation/local-time.tsx";
import { BrowserZoneDefault } from "../../src/presentation/preference-forms.tsx";
import { ClientBell } from "../notification-bells.tsx";
import { signOut } from "../sign-in/actions.ts";
import { saveClientBrowserZone } from "./settings/actions.ts";

const ZONE_UNKNOWN: ClientZoneView = Object.freeze({ status: "unknown" });

// The newest Talk Now request of the client's own still waiting for the
// attorney's answer, or none (also when the requests cannot be read).
function waitingTalkNowRequest(
  view: ClientRequestsView,
): TalkNowBarRequest | null {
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

// DEV-001 pass 10 (PASS3 C-ONB-3): how many of the same requests still
// await the attorney's answer (not those the server reports past their
// deadline), "+" when another page follows; none when there are none or
// they cannot be read.
function pendingCountOf(view: ClientRequestsView): string | null {
  if (view.status !== "ready") {
    return null;
  }
  const count = view.requests.filter(
    (entry) => entry.displayState !== "expired",
  ).length;
  return count === 0 ? null : `${count}${view.pager.hasNext ? "+" : ""}`;
}

// The client's newest accepted Talk Now request whose Consultation has not
// ended, or none (also when it cannot be read).
async function acceptedTalkNowConsultation(): Promise<TalkNowBarAccepted | null> {
  const view = await resolveClientTalkNowConsultation(CLIENT_WORKSPACE_SOURCES);
  if (view.status !== "ready" || view.consultation === null) {
    return null;
  }
  return Object.freeze({
    attorneyFirstName: firstNameOf(view.consultation.attorneyName),
    href: clientConsultationPathFor(view.consultation.consultationId),
  });
}

export default async function ClientLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const open = await resolveClientRequests(
    CLIENT_WORKSPACE_SOURCES,
    "open",
    "1",
  );
  const talkNow = waitingTalkNowRequest(open);
  const accepted =
    talkNow === null ? await acceptedTalkNowConsultation() : null;
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 release 6 (pass 17b2): the account's name and email address for
  // the header and the navigation, only for the client the read admits.
  // DEV-001 release 6 staging fixes (P4): the client's preferred time zone,
  // read alongside the standing, only for the client the read admits.
  const zoneRead: Promise<ClientZoneView> =
    open.status === "ready"
      ? resolveClientZone(PREFERENCE_SOURCES)
      : Promise.resolve(ZONE_UNKNOWN);
  const standing =
    open.status === "ready"
      ? await resolveAccountStanding(ACCOUNT_STANDING_SOURCES)
      : null;
  const summary =
    standing === null ? null : accountSummaryOf(standing, "client");
  // DEV-001 release 6 (pass 18b): the account avatar menu, from the same
  // standing read.
  const links =
    standing === null ? null : accountMenuLinksOf(standing, "client");
  const menu =
    summary === null || links === null ? null : (
      <AccountMenu
        view={accountMenuViewOf(summary, links, "/client/notifications")}
        signOut={signOut}
      />
    );
  const zone = await zoneRead;
  return (
    <ViewerZoneProvider zone={zone.status === "set" ? zone.zone : null}>
      <ClientTalkNowBar
        request={talkNow}
        accepted={accepted}
        serverNow={Date.now()}
      />
      <ClientPendingCount pending={pendingCountOf(open)}>
        <ClientShell
          session={shell.session}
          signOut={signOut}
          navigation={open.status === "ready"}
          account={
            summary === null
              ? null
              : clientAccountViewOf(summary.displayName, summary.email)
          }
          menu={menu}
          bell={
            // DEV-001 release 6 (pass 17a): the bell streams in on its own
            // (Suspense), so the page never waits for it; pass 18b: it opens
            // the latest notifications (app/notification-bells.tsx).
            <Suspense fallback={null}>
              <ClientBell />
            </Suspense>
          }
        >
          {children}
        </ClientShell>
      </ClientPendingCount>
      {zone.status === "none" ? (
        <BrowserZoneDefault save={saveClientBrowserZone} />
      ) : null}
    </ViewerZoneProvider>
  );
}
