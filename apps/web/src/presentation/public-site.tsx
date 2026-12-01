// Public site presentation (MVP-001 S5; MBS section 18.1), in the owner's
// UI/UX design (site pages: the site-pages list beside the article).
//
// The fixed public page list and the fail-closed frames every public content
// page uses. Both are fixed first-party links and text supplied by the
// caller: no marketing claim, status claim, legal text or disclosure is
// written here (MVP-001 Packet rule 11).

import type { ReactNode } from "react";

import { AppLink } from "./app-link.tsx";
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
        <AppLink
          className={entry.href === current ? "nav-i on" : "nav-i"}
          key={entry.href}
          href={entry.href}
          aria-current={entry.href === current ? "page" : undefined}
        >
          <span>{entry.label}</span>
        </AppLink>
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
// entry, and "Sign in" (DEV-001 release 5, pass 16e: the role-neutral
// sign-in page's own name; the design said "Attorney sign in"). Fixed
// first-party links only, navigation
// and no content claim, so the page's own statement stays the fail-closed
// one until its content is approved.
export const CONTENT_ACTIONS: Readonly<
  Record<string, readonly { readonly href: string; readonly label: string }[]>
> = Object.freeze({
  "For attorneys": Object.freeze([
    { href: "/sign-up?path=attorney", label: "Apply to join" },
    { href: "/sign-in", label: "Sign in" },
  ]),
});

// DEV-001 visual reconciliation: the For attorneys page also shows two of
// the design's workspace illustrations (ForAttorneys.dc.html, "Meet in the
// browser" and "Your profile, previewed"), drawn with the design's
// self-hosted illustrative images. They are pictures only: they add no
// text, link or claim to the page (its statement stays the fail-closed one),
// name no one and show no figure; the profile preview's text is drawn as
// blank lines.
function ForAttorneysIllustration() {
  return (
    <div className="rz-fa-visuals">
      <div className="well fa-pv">
        <div className="l-posrelative-w100pc-h160-r12-ovhidd-036d40">
          <img
            className="l-w100pc-h100pc-ofcover"
            src="/images/illustrations/client-video-self-view.jpg"
            alt="A client on a video consultation in the browser"
            width={480}
            height={320}
            loading="lazy"
            decoding="async"
          />
          <span
            className="row l-posabsolute-l50pc-bo10-tftranslate-2280e9"
            aria-hidden="true"
          >
            <span className="cbtn l-w32-h32" />
            <span className="cbtn l-w32-h32" />
            <span className="cbtn end l-h32-fs12-p0-12-dgrid-picenter">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 15.5c4.4-4 11.6-4 16 0l-2 2.5-3-1.2v-2.2a9 9 0 0 0-6 0v2.2L6 18z" />
              </svg>
            </span>
          </span>
        </div>
      </div>
      <div className="well fa-pv" aria-hidden="true">
        <div className="row l-g12-w100pc-aistretch">
          <div className="panel l-w120-p5-ovhidden-fnone">
            <img
              className="l-w100pc-h80-ofcover-object50pc-22pc-r8"
              src="/images/illustrations/portrait-1.jpg"
              alt=""
              width={880}
              height={1100}
              loading="lazy"
              decoding="async"
            />
            <span className="rz-ill-line rz-ill-line--name" />
            <span className="rz-ill-line rz-ill-line--short" />
          </div>
          <div className="panel stack l-f1-p12-g8">
            <span className="rz-ill-line rz-ill-line--label" />
            <span className="rz-ill-line" />
            <span className="rz-ill-line rz-ill-line--label" />
            <span className="row l-g4-fwrwrap">
              <span className="tag rz-ill-tag" />
              <span className="tag rz-ill-tag" />
            </span>
            <span className="btn btn-ink btn-sm rz-ill-button" />
          </div>
        </div>
      </div>
    </div>
  );
}

const CONTENT_ILLUSTRATIONS: Readonly<Record<string, () => ReactNode>> =
  Object.freeze({
    "For attorneys": ForAttorneysIllustration,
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
  const Illustration = Object.hasOwn(CONTENT_ILLUSTRATIONS, title)
    ? CONTENT_ILLUSTRATIONS[title]
    : null;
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
                <AppLink className="btn btn-line" href="/">
                  Return to the home page
                </AppLink>
              </p>
            ) : (
              <div className="rz-content-actions">
                {actions.map((action, index) => (
                  <AppLink
                    key={action.href}
                    className={index === 0 ? "btn btn-ink" : "btn btn-line"}
                    href={action.href}
                  >
                    {action.label}
                  </AppLink>
                ))}
                <AppLink className="btn btn-quiet" href="/">
                  Return to the home page
                </AppLink>
              </div>
            )}
            {Illustration === null ? null : <Illustration />}
          </article>
        </div>
      </div>
    </SitePage>
  );
}
