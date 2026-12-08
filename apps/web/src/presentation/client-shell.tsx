"use client";

// The client area's persistent shell (DEV-001 release 6, pass 17a; the
// owner's directive: workspace shells stay in place between views).
//
// Drawn by the client layout for every client page: the public site frame
// (the header with the session the server answered, and the footer) and,
// for a visitor the layout's own read admits as the client, the account
// navigation beside the page's column (the current area is the browser
// path's). Both stay mounted while the visitor moves between the client's
// pages, so they keep their place and state; each page draws only its own
// part (SitePage and ClientAccount draw the whole frame only outside this
// shell). The request pages draw their own wide layout inside the site
// frame, without the navigation, as before.
//
// Presentation only: every page still decides its own access on the server,
// and a page that refuses draws its own refusal frame (the stylesheet then
// hides the navigation).
//
// DEV-001 release 6 (pass 17b2; Client.dc.html and Main.dc.html, CX-01: the
// signed-in client's header and the account block of the navigation, in
// place of the slim account strip above the page): for the client the
// layout's own reads admit, the header shows My consultations with the count
// of requests awaiting an answer, the notification bell, the account's
// initials (the account page, which lists every workspace the account holds)
// and sign-out (on a phone, where the row has no room for it, sign-out is
// the account page's own); the navigation starts with the account's initials, name and
// email address. Every value is the layout's server read (the account
// standing, the client's own open requests, the unread count); nothing here
// reads, stores or decides anything.
//
// DEV-001 release 6 (pass 18b; the owner's direction: an account avatar menu
// in place of the header's Account and Sign out): the initials open the
// account menu (the account's name, email and role, its workspaces, Account,
// Notifications and Sign out, on a phone too), and the bell opens the latest
// notifications.

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { AppLink, FormSubmit, WorkspaceShellProvider } from "./app-link.tsx";
import {
  ClientFrame,
  ClientNavigation,
  type ClientAccountView,
  type ClientArea,
} from "./client-account.tsx";
import { PendingPill } from "./client-navigation-count.tsx";
import {
  SiteFooter,
  SiteFrame,
  SiteHeader,
  type SiteSession,
} from "./site-chrome.tsx";

// The account area a client path belongs to (each page's own area, as it
// names it), or null for a page drawn without the account navigation.
const AREA_PATHS: readonly (readonly [RegExp, ClientArea])[] = Object.freeze([
  [/^\/client\/?$/, "overview"],
  [
    /^\/client\/(?:consultations|documents|messages|reviews)(?:\/|$)/,
    "consultations",
  ],
  [/^\/client\/intakes(?:\/|$)/, "matters"],
  [/^\/client\/payments(?:\/|$)/, "payments"],
  [/^\/client\/settings\/?$/, "profile"],
  [
    /^\/client\/(?:settings\/security|notifications|privacy)(?:\/|$)/,
    "settings",
  ],
  [/^\/client\/complaints(?:\/|$)/, "help"],
]);

export function clientAreaOfPath(path: string | null): ClientArea | null {
  if (path === null) {
    return null;
  }
  return AREA_PATHS.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}

export function ClientShell({
  session,
  signOut,
  navigation,
  account = null,
  menu = null,
  bell = null,
  children,
}: {
  readonly session: SiteSession;
  readonly signOut: () => Promise<void>;
  // Whether the layout's own read admitted the client (the account
  // navigation is drawn only then).
  readonly navigation: boolean;
  // DEV-001 release 6 (pass 17b2): the admitted client's account, as the
  // account standing read answered it, and the streamed notification bell.
  readonly account?: ClientAccountView | null;
  // DEV-001 release 6 (pass 18b): the account avatar menu
  // (src/presentation/account-menu.tsx), drawn by the layout.
  readonly menu?: ReactNode;
  readonly bell?: ReactNode;
  readonly children: ReactNode;
}) {
  const area = clientAreaOfPath(usePathname());
  const client = navigation ? account : null;
  return (
    <WorkspaceShellProvider shell="site">
      <SiteFrame>
        <SiteHeader
          session={session}
          signOut={signOut}
          controls={
            client === null ? undefined : (
              <>
                <AppLink
                  className="btn btn-quiet btn-sm"
                  href="/client/consultations"
                >
                  <span>My consultations</span>
                  <PendingPill />
                </AppLink>
                {bell}
                {menu === null ? (
                  <>
                    <AppLink
                      className="btn btn-quiet btn-sm rz-hdr-me"
                      href="/account"
                      aria-label="Your account"
                    >
                      <span className="ini rz-hdr-ini">{client.initials}</span>
                    </AppLink>
                    <form className="rz-hdr-out" action={signOut}>
                      <FormSubmit className="btn btn-quiet btn-sm">
                        Sign out
                      </FormSubmit>
                    </form>
                  </>
                ) : (
                  menu
                )}
              </>
            )
          }
        />
        {navigation && area !== null ? (
          <ClientFrame>
            <ClientNavigation area={area} account={client} />
            <WorkspaceShellProvider shell="client">
              {children}
            </WorkspaceShellProvider>
          </ClientFrame>
        ) : (
          children
        )}
        <SiteFooter session={session} />
      </SiteFrame>
    </WorkspaceShellProvider>
  );
}
