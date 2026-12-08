// Public site chrome: the header, the footer and the page frame of the
// owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, public header and footer).
//
// Presentation only: fixed first-party links and caller-supplied state. The
// signed-in variant is chosen by the caller from the server's session view;
// sign-out is the caller's server action. No marketing claim, status claim,
// legal text or disclosure is written here: where the design shows one, the
// design's own placeholder marks it until the approved text exists.
//
// DEV-001 website and appearance studio: the header, its logo and links, the
// footer, its logo and its link columns carry data-rz ids, so the published
// appearance can restyle them; their labels, links and the footer's pending
// statements stay fixed (they are never text slots).
//
// DEV-001 registration and routing: the signed-in header names no one
// role's pages. "Your workspace" goes to the fixed workspace route, which
// lands each account on its own workspace (staff, attorney or client), and
// "Account" to the signed-in account page; the signed-in areas draw the
// account strip that names the account and its role.
//
// DEV-001 release 4 (pass 15c; the owner's directive: administrators never
// appear as clients): a signed-in staff member's header offers "Admin" (the
// staff workspace) in place of "Your workspace"; the caller decides it from
// the server's account standing (siteSessionOf). The staff workspace decides
// its own access, as every destination does.
//
// DEV-001 release 6 (pass 18b; the owner's direction): where the caller read
// the signed-in account (the public pages' shell), Account and Sign out give
// way to the account avatar menu and the bell's popover; elsewhere the
// header is as before.

import type { ReactNode } from "react";
import {
  AppLink,
  FormSubmit,
  ShellFrame,
  WorkspaceShellProvider,
} from "./app-link.tsx";

export type SiteSession = "anonymous" | "authenticated" | "staff";

// Primary navigation (the design's header links).
export const SITE_NAVIGATION = Object.freeze([
  { href: "/find-an-attorney", label: "Find an attorney" },
  { href: "/#legal-issues", label: "Legal matters" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/help", label: "Help" },
] as const);

// Footer columns (the design's footer).
export const SITE_FOOTER = Object.freeze([
  {
    heading: "Clients",
    links: [
      { href: "/find-an-attorney", label: "Find an attorney" },
      { href: "/client/intakes", label: "Help me find an attorney" },
      { href: "/how-it-works", label: "How it works" },
      { href: "/client/consultations", label: "My consultations" },
      { href: "/auth/confirm", label: "Finish account confirmation" },
    ],
  },
  {
    heading: "Attorneys",
    links: [
      { href: "/for-attorneys", label: "Rosuno for attorneys" },
      { href: "/attorney/apply", label: "Apply to join" },
      // DEV-001 release 5 (pass 16e; hosted E2E O1): the sign-in page is
      // role-neutral, so its link says "Sign in" everywhere.
      { href: "/sign-in", label: "Sign in" },
    ],
  },
  {
    heading: "Rosuno",
    links: [
      { href: "/about", label: "About" },
      { href: "/help", label: "Help & FAQ" },
      { href: "/contact", label: "Contact" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { href: "/privacy", label: "Privacy" },
      { href: "/terms", label: "Terms" },
      { href: "/disclosures", label: "Disclosures" },
    ],
  },
] as const);

// DEV-001 release 6 staging fixes (L4): the footer follows the signed-in
// state as the header does. Signed in, the account-confirmation and sign-in
// links give way: account confirmation is not shown, and "Sign in" becomes
// the workspace the header offers (a staff member's "Admin").
export function siteFooterLinkFor(
  link: { readonly href: string; readonly label: string },
  session: SiteSession,
): { readonly href: string; readonly label: string } | null {
  if (session === "anonymous") {
    return link;
  }
  if (link.href === "/auth/confirm") {
    return null;
  }
  if (link.href === "/sign-in") {
    return session === "staff"
      ? { href: "/staff", label: "Admin" }
      : { href: "/workspace", label: "Your workspace" };
  }
  return link;
}

function BrandMark() {
  return <span className="mark" aria-hidden="true" />;
}

type SiteHeaderProps = {
  readonly session: SiteSession;
  // The caller's sign-out server action, offered when signed in.
  readonly signOut?: () => Promise<void>;
  // DEV-001 release 6 (pass 17b2; Main.dc.html's signed-in client header):
  // an area's own account controls in place of the signed-in defaults
  // (the client layout's shell: My consultations with its pending count,
  // the notification bell, the account avatar and sign-out).
  readonly controls?: ReactNode;
  // DEV-001 release 6 (pass 18b; the owner's direction): the signed-in
  // account's avatar menu (src/presentation/account-menu.tsx, in place of
  // Account and Sign out) and its bell, when the caller read them.
  readonly account?: ReactNode;
  readonly bell?: ReactNode;
};

export function SiteHeader({
  session,
  signOut,
  controls,
  account = null,
  bell = null,
}: SiteHeaderProps) {
  return (
    <header className="rz-site-header" data-rz="site.header">
      <div className="wrap nav">
        <AppLink
          className="brand"
          data-rz="site.header.brand"
          href="/"
          aria-label="Rosuno home"
        >
          <BrandMark />
          rosuno
        </AppLink>
        <nav className="nlinks" data-rz="site.header.nav" aria-label="Primary">
          {SITE_NAVIGATION.map((entry) => (
            <AppLink key={entry.href} href={entry.href}>
              {entry.label}
            </AppLink>
          ))}
        </nav>
        <div className="row l-mlauto-g4">
          {session === "anonymous" ? (
            <>
              <AppLink className="btn btn-quiet btn-sm" href="/for-attorneys">
                For attorneys
              </AppLink>
              {/* DEV-001 release 5 (pass 16e; hosted E2E O1): "Sign in", as
                  the sign-in page and every other link to it say. */}
              <AppLink className="btn btn-quiet btn-sm" href="/sign-in">
                Sign in
              </AppLink>
              <AppLink className="btn btn-ink btn-sm l-ml6" href="/sign-up">
                Sign up
              </AppLink>
            </>
          ) : controls !== undefined ? (
            controls
          ) : (
            <>
              {session === "staff" ? (
                <AppLink className="btn btn-quiet btn-sm" href="/staff">
                  Admin
                </AppLink>
              ) : (
                <AppLink className="btn btn-quiet btn-sm" href="/workspace">
                  Your workspace
                </AppLink>
              )}
              {account !== null ? (
                <span className="row l-g4 rz-hdr-acct">
                  {bell}
                  {account}
                </span>
              ) : (
                <>
                  {/* DEV-001 (hosted E2E D13): where a signed-in area draws
                      its account strip, the strip's Account and Sign out are
                      the only ones shown (rz-hdr-acct, product.css). */}
                  <AppLink
                    className="btn btn-quiet btn-sm rz-hdr-acct"
                    href="/account"
                    aria-label="Your account"
                  >
                    Account
                  </AppLink>
                  {signOut === undefined ? null : (
                    <span className="rz-hdr-acct">
                      <form action={signOut}>
                        <FormSubmit className="btn btn-quiet btn-sm">
                          Sign out
                        </FormSubmit>
                      </form>
                    </span>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({
  session = "anonymous",
}: {
  readonly session?: SiteSession;
} = {}) {
  return (
    <footer className="l-bt1-solid-line-p56-0-36-bgpage" data-rz="site.footer">
      <div className="wrap">
        <div className="l-dgrid-cols4fr-2fr-2fr-2fr-2fr-g40">
          <div className="stack l-g14">
            <AppLink className="brand" data-rz="site.footer.brand" href="/">
              <BrandMark />
              rosuno
            </AppLink>
            <p className="sm muted l-mw320">
              Talk to an attorney by video or audio — now, or at a time that
              suits you.{" "}
              <span className="ph">[platform statement — counsel’s text]</span>
            </p>
          </div>
          {SITE_FOOTER.map((column) => (
            <nav
              className="stack l-g10-aiflex-start"
              data-rz="site.footer.column"
              key={column.heading}
              aria-label={column.heading}
            >
              <span className="sm l-fw600">{column.heading}</span>
              {column.links.flatMap((entry) => {
                const link = siteFooterLinkFor(entry, session);
                return link === null
                  ? []
                  : [
                      <AppLink
                        className="sm link l-fw400-cmuted"
                        key={`${column.heading}-${link.href}`}
                        href={link.href}
                      >
                        {link.label}
                      </AppLink>,
                    ];
              })}
            </nav>
          ))}
        </div>
        <div className="row between l-mt48-pt22-bt1-solid-line-g24">
          <span className="xs subtle">© Rosuno</span>
          <AppLink className="xs subtle link l-fw400" href="/disclosures">
            Legal and regulatory disclosures{" "}
            <span className="ph">
              [jurisdiction disclosures — counsel’s text]
            </span>
          </AppLink>
        </div>
      </div>
    </footer>
  );
}

type SitePageProps = SiteHeaderProps & {
  readonly children: ReactNode;
};

// DEV-001 release 6 (pass 17a): the design root around the header, the
// page's own sections and the footer.
export function SiteFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="rz rz-site">
      <div className="app-scroll">{children}</div>
    </div>
  );
}

// DEV-001 release 6 (pass 17b2; the owner's directive: workspace shells stay
// in place between views): the public pages' persistent shell, drawn once by
// the public route group's layout (app/(public)/layout.tsx) with the session
// the trusted session source answered: the design root, the header and the
// footer stay mounted while the visitor moves between public pages, and each
// page draws only its own sections (SitePage inside it). Presentation only:
// every page still reads and decides everything of its own on the server.
export function PublicShell({
  session,
  signOut,
  account = null,
  bell = null,
  children,
}: SitePageProps) {
  return (
    <WorkspaceShellProvider shell="site">
      <SiteFrame>
        <SiteHeader
          session={session}
          signOut={signOut}
          account={account}
          bell={bell}
        />
        {children}
        <SiteFooter session={session} />
      </SiteFrame>
    </WorkspaceShellProvider>
  );
}

// The public page frame: the design root, the header, the page's own
// sections, and the footer. DEV-001 release 6 (pass 17a): inside the client
// layout's shell, which keeps the header and footer in place across the
// client's pages, a page draws only its own sections (ShellFrame); anywhere
// else the whole frame, as before. DEV-001 release 6 (pass 17b2): and inside
// the public pages' shell (PublicShell) alike.
export function SitePage({ session, signOut, children }: SitePageProps) {
  return (
    <ShellFrame
      shell="site"
      frame={
        <SiteFrame>
          <SiteHeader session={session} signOut={signOut} />
          {children}
          <SiteFooter session={session} />
        </SiteFrame>
      }
    >
      {children}
    </ShellFrame>
  );
}
