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

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { WorkspaceShellProvider } from "./app-link.tsx";
import {
  ClientFrame,
  ClientNavigation,
  type ClientArea,
} from "./client-account.tsx";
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
  children,
}: {
  readonly session: SiteSession;
  readonly signOut: () => Promise<void>;
  // Whether the layout's own read admitted the client (the account
  // navigation is drawn only then).
  readonly navigation: boolean;
  readonly children: ReactNode;
}) {
  const area = clientAreaOfPath(usePathname());
  return (
    <WorkspaceShellProvider shell="site">
      <SiteFrame>
        <SiteHeader session={session} signOut={signOut} />
        {navigation && area !== null ? (
          <ClientFrame>
            <ClientNavigation area={area} />
            <WorkspaceShellProvider shell="client">
              {children}
            </WorkspaceShellProvider>
          </ClientFrame>
        ) : (
          children
        )}
        <SiteFooter />
      </SiteFrame>
    </WorkspaceShellProvider>
  );
}
