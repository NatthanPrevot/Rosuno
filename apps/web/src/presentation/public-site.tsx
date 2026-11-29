// Public site presentation (MVP-001 S5; MBS section 18.1), in the owner's
// UI/UX design (site pages: the site-pages list beside the article).
//
// The fixed public page list and the fail-closed frames every public content
// page uses. Both are fixed first-party links and text supplied by the
// caller: no marketing claim, status claim, legal text or disclosure is
// written here (MVP-001 Packet rule 11).

import type { ReactNode } from "react";

import { SitePage, type SiteSession } from "./site-chrome.tsx";

// The public pages, in navigation order (MBS section 18.1).
export const PUBLIC_NAVIGATION = Object.freeze([
  { href: "/", label: "Home" },
  { href: "/find-an-attorney", label: "Find an attorney" },
  { href: "/how-it-works", label: "How Rosuno works" },
  { href: "/for-attorneys", label: "For attorneys" },
  { href: "/about", label: "About" },
  { href: "/help", label: "Help" },
  { href: "/contact", label: "Contact" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/disclosures", label: "Disclosures" },
] as const);

// The site-pages list, with the current page marked.
export function PublicNavigation({ current }: { readonly current?: string }) {
  return (
    <nav
      className="stack l-g2-possticky-t24"
      data-rz="content.pages-nav"
      aria-label="Site pages"
    >
      <span className="lbl-sm l-p0-10-8">Rosuno</span>
      {PUBLIC_NAVIGATION.map((entry) => (
        <a
          className={entry.href === current ? "nav-i on" : "nav-i"}
          key={entry.href}
          href={entry.href}
          aria-current={entry.href === current ? "page" : undefined}
        >
          <span>{entry.label}</span>
        </a>
      ))}
    </nav>
  );
}

// A public page frame: the site chrome, then the page's title and content.
// DEV-001 (D12): a page that read the request's session passes it (and the
// sign-out action) so a signed-in visitor sees the signed-in header; without
// it the frame is the anonymous one, as before.
export function PublicFrame({
  title,
  titleId,
  session = "anonymous",
  signOut,
  children,
}: {
  readonly title: string;
  readonly titleId: string;
  readonly session?: SiteSession;
  readonly signOut?: () => Promise<void>;
  readonly children: ReactNode;
}) {
  return (
    <SitePage session={session} signOut={signOut}>
      <div className="wrap l-pt40-pb96">
        <section
          className="stack rz-frame"
          data-rz="content.frame"
          aria-labelledby={titleId}
        >
          <span className="kicker">Rosuno</span>
          <h1 className="h2 l-mt14" id={titleId}>
            {title}
          </h1>
          <div className="stack rz-frame__body">{children}</div>
        </section>
      </div>
    </SitePage>
  );
}

// A public content page with no approved content: the site-pages list, its
// title and the fixed statement that its information is not yet available,
// and the way home, and nothing else.
// DEV-001 registration and routing: the design's For attorneys entry points
// (ForAttorneys.dc.html hero): "Apply to join", the attorney registration
// entry, and "Attorney sign in". Fixed first-party links only, navigation
// and no content claim, so the page's own statement stays the fail-closed
// one until its content is approved.
export const CONTENT_ACTIONS: Readonly<
  Record<string, readonly { readonly href: string; readonly label: string }[]>
> = Object.freeze({
  "For attorneys": Object.freeze([
    { href: "/sign-up?path=attorney", label: "Apply to join" },
    { href: "/sign-in", label: "Attorney sign in" },
  ]),
});

export function PublicContentPage({
  title,
  statement,
}: {
  readonly title: string;
  readonly statement: string;
}) {
  const current = PUBLIC_NAVIGATION.find(
    (entry) => entry.label === title,
  )?.href;
  const actions = Object.hasOwn(CONTENT_ACTIONS, title)
    ? CONTENT_ACTIONS[title]
    : [];
  return (
    <SitePage session="anonymous">
      <div className="wrap l-pt40-pb96">
        <div className="l-dgrid-cols220-mm0-1fr-g64-aistart">
          <PublicNavigation current={current} />
          <article className="l-mw860" aria-labelledby="public-content-title">
            <span className="kicker">Rosuno</span>
            <h1
              className="h2 l-mt14"
              data-rz="content.title"
              id="public-content-title"
            >
              {title}
            </h1>
            <p className="lead l-mt16">{statement}</p>
            {actions.length === 0 ? (
              <p className="l-mt32">
                <a className="btn btn-line" href="/">
                  Return to the home page
                </a>
              </p>
            ) : (
              <div className="rz-content-actions">
                {actions.map((action, index) => (
                  <a
                    key={action.href}
                    className={index === 0 ? "btn btn-ink" : "btn btn-line"}
                    href={action.href}
                  >
                    {action.label}
                  </a>
                ))}
                <a className="btn btn-quiet" href="/">
                  Return to the home page
                </a>
              </div>
            )}
          </article>
        </div>
      </div>
    </SitePage>
  );
}
