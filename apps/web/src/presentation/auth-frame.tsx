// The sign-in, sign-up and password recovery frame of the owner's UI/UX
// design (UIUX-HANDOFF-P2 build_p8, Auth): the public header, the page's own
// account card on the left and three plain statements on the right.
//
// Presentation only: fixed first-party text around the caller's card. The
// statements describe how Rosuno works in every configuration: the public
// directory needs no account, the fee preview comes before a request is
// sent, and a Consultation is never created before the attorney accepts
// (every allowed consultation-creation setting requires that acceptance).
// No status claim, legal text or account rule is written here. Usable from
// client components: it holds no state and reads nothing.

import type { ReactNode } from "react";

import type { SignInAudience } from "./sign-in-entry.ts";
import { SitePage } from "./site-chrome.tsx";

export const AUTH_POINTS = Object.freeze([
  {
    title: "Browse without an account",
    detail: "Sign in only when you’re ready to send a request.",
  },
  {
    title: "See prices first",
    detail: "The attorney’s fee is shown before you send anything.",
  },
  {
    title: "Nothing is booked until accepted",
    detail: "The attorney reviews your request and responds.",
  },
] as const);

function CheckIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

// DEV-001: the design's attorney entry (Auth, attorney mode): its statement
// and three points about the attorney workspace, each true of every
// configuration (Talk Now is optional and ends at sign-out, every request is
// accepted or declined by the attorney, and hours, formats and prices are
// set within Rosuno's policies).
export type AuthAside = {
  readonly title: string;
  readonly points: readonly {
    readonly title: string;
    readonly detail: string;
  }[];
};

export const CLIENT_AUTH_ASIDE: AuthAside = Object.freeze({
  title: "Talk to an attorney, now or later.",
  points: AUTH_POINTS,
});

export const ATTORNEY_AUTH_ASIDE: AuthAside = Object.freeze({
  title: "Your consultations, availability and requests in one place.",
  points: Object.freeze([
    {
      title: "Talk Now when you choose",
      detail: "Turn it on when you’re ready — it turns off when you sign out.",
    },
    {
      title: "Requests you decide on",
      detail: "Accept or decline each request before anything is confirmed.",
    },
    {
      title: "Your hours, formats and prices",
      detail: "Set within the limits of Rosuno’s policies.",
    },
  ] as const),
});

// DEV-001 release 4 (pass 15c; the owner's directive: administrators never
// appear as clients while signing in): the plain sign-in card's statement
// and three points, each true for every account and configuration: each
// account continues to its own workspace, attorney and staff accounts
// confirm each sign-in with a code from an authenticator app (the step-up
// every attorney and staff route requires), and the public directory needs
// no account.
export const NEUTRAL_AUTH_ASIDE: AuthAside = Object.freeze({
  title: "One sign-in, the right workspace.",
  points: Object.freeze([
    {
      title: "Each account opens its own workspace",
      detail:
        "Clients, attorneys and Rosuno staff each continue to their own place.",
    },
    {
      title: "Two-step sign-in for professionals",
      detail:
        "Attorney and staff accounts confirm each sign-in with a code from an authenticator app.",
    },
    {
      title: "Browse without an account",
      detail: "Clients sign in only when they’re ready to send a request.",
    },
  ] as const),
});

// DEV-001 pass 15c: the statement for the sign-in card's audience (the
// fixed copy of the checked continuation decides it).
export function asideOf(audience: SignInAudience): AuthAside {
  return audience === "client"
    ? CLIENT_AUTH_ASIDE
    : audience === "attorney"
      ? ATTORNEY_AUTH_ASIDE
      : NEUTRAL_AUTH_ASIDE;
}

type AuthFrameProps = {
  // The page's account card (a design-system Surface).
  readonly children: ReactNode;
  // The statement beside the card; the client entry's by default. DEV-001
  // release 6 (pass 17c1): null draws the card alone (registration).
  readonly aside?: AuthAside | null;
};

export function AuthFrame({
  children,
  aside = CLIENT_AUTH_ASIDE,
}: AuthFrameProps) {
  if (aside === null) {
    return (
      <SitePage session="anonymous">
        <main className="rz-auth l-bgpaper-minh820" data-rz="auth.frame">
          <div className="wrap l-pt56-pb80">
            <div className="rz-auth__solo">{children}</div>
          </div>
        </main>
      </SitePage>
    );
  }
  return (
    <SitePage session="anonymous">
      <main className="rz-auth l-bgpaper-minh820" data-rz="auth.frame">
        <div className="wrap l-pt56-pb80">
          <div className="l-dgrid-cols460-mm0-1fr-g56-aistart-f24738">
            {children}
            <aside className="stack l-g16-pt8" aria-label="How Rosuno works">
              <p className="h2 l-fs36-mw460" data-rz="auth.aside.title">
                {aside.title}
              </p>
              <ul className="stack l-g14-mt10 rz-auth__points">
                {aside.points.map((point) => (
                  <li className="row l-g12-aiflex-start" key={point.title}>
                    <span className="ti l-w32-h32-r9-dgrid-picenter-bgpage-s-9d9f88">
                      <CheckIcon />
                    </span>
                    <span className="stack l-g1">
                      <span className="sm l-fw600">{point.title}</span>
                      <span className="sm muted">{point.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </div>
      </main>
    </SitePage>
  );
}
