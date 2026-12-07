// The attorney workspace in the owner's UI/UX design (DEV-001; UIUX-HANDOFF-P2
// build_p8, Attorney.dc.html): the workspace frame (the sidebar with the
// brand, the Talk Now card, the grouped section navigation and the account
// links, then the page header and the scrolling page body), the frame for a
// visitor the page does not admit, and the design's card, page switch, calm
// state, fact list, date badge, status pill and countdown ring.
//
// Presentation only: fixed first-party links and caller-supplied content. It
// reads nothing, runs nothing, holds no form and offers no action; every
// linked page decides its own access on the server (the step-up gate and the
// page's own use case). A page that has not admitted the attorney renders the
// gate frame, which shows no workspace navigation at all. The Talk Now card
// shows Instant mode's state only when the page has read it through its own
// use case; otherwise it links to the page where Instant mode is changed.
// Nothing here names a person, shows a portrait, states a policy value or
// keeps state of its own, and nothing writes an inline style (the
// Content-Security-Policy refuses them, style-src 'self'): the countdown ring
// takes one of a finite set of steps through a data attribute. Times are
// shown in UTC with the label saying so: the viewer's time zone is not part
// of the reads.
//
// DEV-001: the owner's UI/UX design's Overview performance panel, for one
// calendar month in UTC taken from the server clock reading the page passes:
// the Requests the attorney received in the month by outcome ("answered"
// being accepted and declined) and the Consultations that ended in it by
// outcome, exactly the counts the database answers (attorney_activity_counts).
// No rate, rating, ranking or score is derived.

import type { ReactNode } from "react";

import type {
  ActivityCounts,
  ConsultationOutcome,
  RequestOutcome,
} from "../application/participant-workspaces.ts";
import { AppLink, ShellFrame } from "./app-link.tsx";
import type { Tone } from "./design-system.tsx";

export type AttorneySection =
  | "dashboard"
  | "requests"
  | "calendar"
  | "consultations"
  | "messages"
  | "availability"
  | "profile"
  | "earnings"
  | "compliance"
  | "settings";

export type AttorneySectionGroup = "Work" | "Practice" | "Account";

export type AttorneySectionLink = {
  readonly section: AttorneySection;
  readonly href: string;
  readonly label: string;
  readonly group: AttorneySectionGroup;
};

// The design's grouped navigation, in its order, each to the canonical page
// of that section.
export const ATTORNEY_SECTIONS: readonly AttorneySectionLink[] = Object.freeze([
  {
    section: "dashboard",
    href: "/attorney/dashboard",
    label: "Overview",
    group: "Work",
  },
  {
    section: "requests",
    href: "/attorney/requests",
    label: "Requests",
    group: "Work",
  },
  {
    section: "calendar",
    href: "/attorney/schedule/week",
    label: "Calendar",
    group: "Work",
  },
  {
    section: "consultations",
    href: "/attorney/consultations",
    label: "Consultations",
    group: "Work",
  },
  {
    section: "messages",
    href: "/attorney/messages",
    label: "Messages",
    group: "Work",
  },
  {
    section: "availability",
    href: "/attorney/schedule",
    label: "Availability & pricing",
    group: "Practice",
  },
  {
    section: "profile",
    href: "/attorney/professional",
    label: "Public profile",
    group: "Practice",
  },
  {
    section: "earnings",
    href: "/attorney/earnings",
    label: "Earnings",
    group: "Practice",
  },
  {
    section: "compliance",
    href: "/attorney/compliance",
    label: "Compliance & readiness",
    group: "Account",
  },
  {
    section: "settings",
    href: "/attorney/notifications",
    label: "Settings & help",
    group: "Account",
  },
]);

export const ATTORNEY_SECTIONS_LABEL = "Sections";

// DEV-001 release 4: an attorney who is not approved has no workspace yet:
// the pages it opens in this frame show the applicant's own short
// navigation instead of the sections (the same links as the application
// frame's, src/presentation/applicant-frame.tsx), and no Talk Now card.
// DEV-001 release 5 (pass 16b): the applicant workspace's Overview first,
// as in the application frame.
export const APPLICANT_LINKS: readonly AttorneyPageLink[] = Object.freeze([
  { href: "/attorney/application", label: "Overview" },
  { href: "/attorney/professional", label: "Application" },
  { href: "/attorney/practice-areas", label: "Practice areas" },
  { href: "/account/security?to=attorney", label: "Security" },
  { href: "/help", label: "Help" },
]);

// DEV-001 release 5 (pass 16b): on a phone the navigation folds into one
// "Menu" line naming the current page, opening the whole list: a plain
// details element (no script, no inline style). Above 700 px it is hidden
// and the navigation is as before.
function PhoneNav({
  current,
  children,
}: {
  readonly current: string | null;
  readonly children: ReactNode;
}) {
  return (
    <details className="aw-phonenav">
      <summary>
        <span className="aw-phonenav__k">Menu</span>
        <span className="aw-phonenav__c">{current ?? "Sections"}</span>
      </summary>
      <div className="aw-phonenav__list">{children}</div>
    </details>
  );
}

const GROUPS: readonly AttorneySectionGroup[] = Object.freeze([
  "Work",
  "Practice",
  "Account",
]);

// Pages that share one section of the navigation: the design's switch above
// the page (or the Settings categories), each a fixed first-party link.
export type AttorneyPageLink = {
  readonly href: string;
  readonly label: string;
};

export const CONSULTATION_PAGES: readonly AttorneyPageLink[] = Object.freeze([
  { href: "/attorney/consultations", label: "Current" },
  { href: "/attorney/consultations/history", label: "Past" },
  { href: "/attorney/documents", label: "Documents" },
]);

// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A2): the design's sections
// Hours · Response hours · Offerings & fees · Client preview, and the
// Calendar beside them.
export const AVAILABILITY_PAGES: readonly AttorneyPageLink[] = Object.freeze([
  { href: "/attorney/schedule", label: "Hours" },
  { href: "/attorney/schedule?section=response", label: "Response hours" },
  { href: "/attorney/offers", label: "Offerings & fees" },
  { href: "/attorney/schedule?section=preview", label: "Client preview" },
  { href: "/attorney/schedule/week", label: "Calendar" },
]);

// DEV-001 pass 5: and the attorney's practice areas and specializations.
export const PROFILE_PAGES: readonly AttorneyPageLink[] = Object.freeze([
  { href: "/attorney/professional", label: "Profile" },
  { href: "/attorney/practice-areas", label: "Practice areas" },
  { href: "/attorney/reviews", label: "Reviews" },
]);

// The design's Settings categories that have a page: sign-in and sessions
// are the account's own security page, outside the workspace (DEV-001: and
// the signed-in account, the account page, also outside it).
export const SETTINGS_PAGES: readonly AttorneyPageLink[] = Object.freeze([
  { href: "/account", label: "Account" },
  { href: "/account/security", label: "Sign-in & sessions" },
  { href: "/attorney/notifications", label: "Notifications" },
  { href: "/attorney/complaints", label: "Help & support" },
]);

// The design's section glyphs (outline, 24 by 24, current color).
function SectionIcon({ section }: { readonly section: AttorneySection }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {section === "dashboard" ? (
        <path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" />
      ) : section === "requests" ? (
        <path d="M4 13l2-8h12l2 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5" />
      ) : section === "calendar" ? (
        <path d="M4 5h16v15H4zM4 10h16M9 3v4M15 3v4" />
      ) : section === "consultations" ? (
        <path d="M5 4h11l3 3v13H5zM9 10h6M9 14h6" />
      ) : section === "messages" ? (
        <path d="M4 5h16v11H8l-4 4z" />
      ) : section === "availability" ? (
        <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2" />
      ) : section === "profile" ? (
        <path d="M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0" />
      ) : section === "earnings" ? (
        <path d="M4 19h16M7 16V9M12 16V5M17 16v-4" />
      ) : section === "compliance" ? (
        <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4" />
      ) : (
        <>
          <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h12" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="18" cy="17" r="2" />
        </>
      )}
    </svg>
  );
}

// Instant mode as the page read it: on, off, or not read on this page.
export type TalkState = boolean | null;

// The design's page widths: the constrained column of most pages, its
// medium and small steps, the full working width and the Settings column.
export type WorkspaceWidth =
  "regular" | "medium" | "narrow" | "wide" | "settings";

const WRAP_CLASSES: Readonly<Record<WorkspaceWidth, string>> = {
  regular: "w-wrap",
  medium: "w-wrap w-wrap-m",
  narrow: "w-wrap w-wrap-s",
  wide: "w-wide",
  settings: "w-setwrap",
};

// DEV-001 release 4: the applicant's sidebar: the brand and the short
// navigation, with the page's own link marked. DEV-001 release 6 (pass 17a):
// also drawn by the attorney layout's shell for an attorney who is not
// approved yet.
export function ApplicantSidebar({
  current,
}: {
  readonly current: string | null;
}) {
  return (
    <aside className="w-side" data-rz="attorney.sidebar" aria-label="Workspace">
      <div className="w-brand">
        <AppLink
          className="brand"
          data-rz="attorney.sidebar.brand"
          href="/"
          aria-label="Rosuno home — open the public site"
        >
          <span className="mark" aria-hidden="true"></span>rosuno
        </AppLink>
        <span className="xs subtle">for attorneys</span>
      </div>
      <nav
        className="w-nav"
        data-rz="attorney.sidebar.nav"
        aria-label="Your application"
      >
        <div className="aw-ngroup">
          <p className="w-ng">Your application</p>
          {APPLICANT_LINKS.map((link) => (
            <AppLink
              key={link.href}
              className={link.href === current ? "w-ni on" : "w-ni"}
              href={link.href}
              aria-current={link.href === current ? "page" : undefined}
            >
              <span className="grow">{link.label}</span>
            </AppLink>
          ))}
        </div>
      </nav>
      <PhoneNav
        current={
          APPLICANT_LINKS.find((link) => link.href === current)?.label ?? null
        }
      >
        {APPLICANT_LINKS.map((link) => (
          <AppLink
            key={link.href}
            className={link.href === current ? "w-ni on" : "w-ni"}
            href={link.href}
          >
            {link.label}
          </AppLink>
        ))}
      </PhoneNav>
    </aside>
  );
}

// DEV-001 release 6 (pass 17a): also drawn by the attorney layout's shell
// (src/presentation/attorney-shell.tsx), which keeps it in place across the
// workspace's pages; there Instant mode is not read by the page, so the card
// says it as the presence's switch shows it (live: the stylesheet shows the
// matching words once the switch is drawn).
export function Sidebar({
  section,
  talk,
  waiting,
  live = false,
}: {
  readonly section: AttorneySection | null;
  readonly talk: TalkState;
  readonly waiting: number | null;
  readonly live?: boolean;
}) {
  return (
    <aside className="w-side" data-rz="attorney.sidebar" aria-label="Workspace">
      <div className="w-brand">
        <AppLink
          className="brand"
          data-rz="attorney.sidebar.brand"
          href="/"
          aria-label="Rosuno home — open the public site"
        >
          <span className="mark" aria-hidden="true"></span>rosuno
        </AppLink>
        <span className="xs subtle">for attorneys</span>
      </div>
      <section
        className={talk === true ? "w-talk on" : "w-talk"}
        aria-label="Talk Now"
      >
        <div className="row between aw-talkrow">
          <span className="sm b">Talk Now</span>
          {/* DEV-001: the slot the workspace presence draws the Talk Now
              switch into (app/attorney/presence.tsx); empty in the server
              render. */}
          <span className="aw-talk-slot" id="aw-talk-switch"></span>
        </div>
        {talk === null ? (
          live ? (
            <p className="w-tword aw-tword-live">
              <i aria-hidden="true"></i>
              <span className="aw-tword-on">On · taking urgent requests</span>
              <span className="aw-tword-off">Off</span>
            </p>
          ) : null
        ) : (
          <p className="w-tword">
            <i aria-hidden="true"></i>
            {talk ? "On · taking urgent requests" : "Off"}
          </p>
        )}
        {/* DEV-001 release 4 (pass 14b): the slot the workspace presence
            draws Talk Now's status into (local times, or the plain reason it
            is off); empty in the server render. */}
        <span className="aw-talk-status" id="aw-talk-status"></span>
        <AppLink className="link xs w-tfix" href="/attorney/schedule#talk-now">
          Talk Now settings
        </AppLink>
        <p className="xs subtle w-toff">
          Automatically turns off when you sign out.
        </p>
      </section>
      <nav
        className="w-nav"
        data-rz="attorney.sidebar.nav"
        aria-label={ATTORNEY_SECTIONS_LABEL}
      >
        {GROUPS.map((group) => (
          <div className="aw-ngroup" key={group}>
            <p className="w-ng">{group}</p>
            {ATTORNEY_SECTIONS.filter((link) => link.group === group).map(
              (link) => (
                <AppLink
                  key={link.href}
                  className={link.section === section ? "w-ni on" : "w-ni"}
                  href={link.href}
                  aria-current={link.section === section ? "page" : undefined}
                >
                  <SectionIcon section={link.section} />
                  <span className="grow">{link.label}</span>
                  {link.section === "requests" &&
                  waiting !== null &&
                  waiting > 0 ? (
                    <b className="w-ct" aria-label={`${waiting} waiting`}>
                      {waiting}
                    </b>
                  ) : null}
                  {/* DEV-001 pass 3 (A-WS-2): where the page has no count of
                      its own, the workspace presence draws the count of
                      Requests awaiting a decision from its own server read
                      (app/attorney/presence.tsx); empty in the server
                      render. */}
                  {link.section === "requests" && waiting === null ? (
                    <span className="aw-ct-slot" id="aw-requests-count"></span>
                  ) : null}
                </AppLink>
              ),
            )}
          </div>
        ))}
      </nav>
      <PhoneNav
        current={
          ATTORNEY_SECTIONS.find((link) => link.section === section)?.label ??
          null
        }
      >
        {GROUPS.map((group) => (
          <div className="aw-phonenav__group" key={group}>
            <p className="w-ng">{group}</p>
            {ATTORNEY_SECTIONS.filter((link) => link.group === group).map(
              (link) => (
                <AppLink
                  key={link.href}
                  className={link.section === section ? "w-ni on" : "w-ni"}
                  href={link.href}
                >
                  <SectionIcon section={link.section} />
                  <span className="grow">{link.label}</span>
                </AppLink>
              ),
            )}
          </div>
        ))}
      </PhoneNav>
      <span className="grow"></span>
      <div className="w-me">
        <AppLink className="w-out" href="/account/security">
          Account security
        </AppLink>
        <AppLink className="w-out" href="/help">
          Help
        </AppLink>
      </div>
    </aside>
  );
}

type AttorneyWorkspaceProps = {
  // The section of the navigation the page belongs to (none for the
  // workspace entry, which is not one of the sections).
  readonly section: AttorneySection | null;
  readonly titleId: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly width?: WorkspaceWidth;
  // Instant mode as the page read it; null when the page does not read it.
  readonly talk?: TalkState;
  // The Requests awaiting a decision, when the page has read them.
  readonly waiting?: number | null;
  // The page switch of a section that holds several pages.
  readonly pages?: {
    readonly label: string;
    readonly links: readonly AttorneyPageLink[];
    readonly current: string;
    // DEV-001 release 4 (pass 14b): what the design shows at the switch
    // row's end (the Availability & pricing time zone).
    readonly aside?: ReactNode;
  };
  // DEV-001 release 4 (pass 14b): the header's end (the design's clock).
  readonly aside?: ReactNode;
  // DEV-001 release 4: the page's own path in the applicant's navigation,
  // for an attorney who is not approved (null: the workspace's sections).
  readonly applicant?: string | null;
  readonly children: ReactNode;
};

// DEV-001 release 6 (pass 17a): the frame around the sidebar and the page
// column, drawn by a page on its own or by the attorney layout's shell.
export function WorkspaceFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="rzw W aw" data-rz="attorney.workspace">
      <div className="w-app">{children}</div>
    </div>
  );
}

// The workspace frame for an admitted attorney. The root layout already holds
// the document's main landmark, so the page column is a plain container.
// DEV-001 release 6 (pass 17a): inside the attorney layout's shell (a
// stepped-up attorney: the workspace's sidebar once approved, the
// applicant's before) the page draws only its column and the shell's
// sidebar stays in place; anywhere else it draws the whole frame as before
// (ShellFrame).
export function AttorneyWorkspace({
  section,
  titleId,
  title,
  description,
  width = "regular",
  talk = null,
  waiting = null,
  pages,
  applicant = null,
  aside,
  children,
}: AttorneyWorkspaceProps) {
  const column = (
    <div className={section === null ? "w-main" : `w-main w-tab-${section}`}>
      <header className="w-top" data-rz="attorney.top">
        <div className="col grow l-g0-minw0">
          <h1 className="w-h1" data-rz="attorney.title" id={titleId}>
            {title}
          </h1>
          {description === undefined ? null : (
            <p className="sm subtle">{description}</p>
          )}
        </div>
        {aside === undefined ? null : aside}
      </header>
      <div className="w-body">
        <div
          className="w-page"
          id={section === "dashboard" ? "w-ov" : undefined}
        >
          <div className={`${WRAP_CLASSES[width]} aw-page`}>
            {pages === undefined ? null : (
              <div className="w-ph">
                <PageSwitch
                  label={pages.label}
                  links={pages.links}
                  current={pages.current}
                />
                {pages.aside === undefined ? null : (
                  <>
                    <span className="grow"></span>
                    {pages.aside}
                  </>
                )}
              </div>
            )}
            {children}
          </div>
        </div>
      </div>
    </div>
  );
  return (
    <ShellFrame
      shell={applicant === null ? "attorney" : "applicant"}
      frame={
        <WorkspaceFrame>
          {applicant === null ? (
            <Sidebar section={section} talk={talk} waiting={waiting} />
          ) : (
            <ApplicantSidebar current={applicant} />
          )}
          {column}
        </WorkspaceFrame>
      }
    >
      {column}
    </ShellFrame>
  );
}

// The design's switch between the pages of one section, as links. DEV-001
// release 6 (pass 17a): a switch keeps the scroll position, as a tab does.
export function PageSwitch({
  label,
  links,
  current,
}: {
  readonly label: string;
  readonly links: readonly AttorneyPageLink[];
  readonly current: string;
}) {
  return (
    <nav className="seg w-segsm aw-switch" aria-label={label}>
      {links.map((link) => (
        <AppLink
          key={link.href}
          className={link.href === current ? "on" : undefined}
          href={link.href}
          aria-current={link.href === current ? "page" : undefined}
          scroll={false}
        >
          {link.label}
        </AppLink>
      ))}
    </nav>
  );
}

// The design's Settings frame: the category list beside the category's
// panel.
export function SettingsPanel({
  current,
  labelledBy,
  children,
}: {
  readonly current: string;
  readonly labelledBy: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="w-set">
      <nav className="w-setnav" aria-label="Settings categories">
        {SETTINGS_PAGES.map((link) => (
          <AppLink
            key={link.href}
            className={link.href === current ? "w-sc on" : "w-sc"}
            href={link.href}
            aria-current={link.href === current ? "page" : undefined}
            scroll={false}
          >
            {link.label}
          </AppLink>
        ))}
      </nav>
      <section className="w-setbody aw-setbody" aria-labelledby={labelledBy}>
        {children}
      </section>
    </div>
  );
}

// The frame for a visitor the page does not admit (signed out, another kind
// of account, or a page that could not be shown): the design's centred
// signed-out panel, without any workspace navigation.
export function AttorneyGate({
  titleId,
  title,
  children,
}: {
  readonly titleId: string;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="rzw W aw" data-rz="attorney.workspace">
      <div className="signedout">
        <div className="col l-aicenter-tacenter-mw420-g0 aw-gate">
          <span className="brand l-fs22">
            <span className="mark" aria-hidden="true"></span>rosuno
          </span>
          <span className="xs subtle">for attorneys</span>
          <h1 className="disp l-fs26-mt26" id={titleId}>
            {title}
          </h1>
          <div className="aw-gate__body">{children}</div>
        </div>
      </div>
    </div>
  );
}

// The design's card: a heading row (title, optional count, optional link)
// above the card's content.
export function Card({
  id,
  title,
  count,
  link,
  place,
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly count?: ReactNode;
  readonly link?: AttorneyPageLink;
  // A layout class of the design's grids (for example the Overview areas).
  readonly place?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      className={
        place === undefined ? "w-card aw-card" : `w-card aw-card ${place}`
      }
      data-rz="attorney.card"
      aria-labelledby={id}
    >
      <div className="w-ch">
        <h2 className="w-h2" id={id}>
          {title}
        </h2>
        {count === undefined ? null : <span className="w-count">{count}</span>}
        <span className="grow"></span>
        {link === undefined ? null : (
          <AppLink className="link sm" href={link.href}>
            {link.label}
          </AppLink>
        )}
      </div>
      {children}
    </section>
  );
}

// The design's calm state: nothing to act on.
export function Calm({
  title,
  note,
}: {
  readonly title: ReactNode;
  readonly note?: ReactNode;
}) {
  return (
    <div className="w-calm">
      <span className="col l-g1">
        <span className="sm b">{title}</span>
        {note === undefined ? null : <span className="xs muted">{note}</span>}
      </span>
    </div>
  );
}

// The design's facts row: a term and its value, side by side.
export function Facts({
  items,
}: {
  readonly items: readonly (readonly [ReactNode, ReactNode])[];
}) {
  return (
    <dl className="w-facts4">
      {items.map(([term, value], index) => (
        <div key={index}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// The design's status pill for each semantic family; the visible text always
// carries the meaning.
const PILL_CLASSES: Readonly<Record<Tone, string>> = {
  success: "pill ok",
  warning: "pill hold",
  error: "pill no",
  information: "pill info",
  neutral: "pill muted",
};

export function Pill({
  tone,
  children,
}: {
  readonly tone: Tone;
  readonly children: ReactNode;
}) {
  return (
    <span className={PILL_CLASSES[tone]}>
      <i />
      {children}
    </span>
  );
}

// The design's "Not available yet" state, with its reason and, where the
// design shows one, the policy placeholder.
export function NotAvailableYet({
  reason,
  placeholder,
}: {
  readonly reason: string;
  readonly placeholder?: string;
}) {
  return (
    <p className="w-note info aw-gated" role="note">
      {`Not available yet — ${reason}`}
      {placeholder === undefined ? null : (
        <>
          {" "}
          <span className="ph">{placeholder}</span>
        </>
      )}
    </p>
  );
}

// Server instants in the design's forms, always in UTC.
const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  hour: "numeric",
  minute: "2-digit",
});
const DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

export function clockText(timestamp: string): string {
  return `${CLOCK.format(new Date(timestamp))} UTC`;
}

export function dayText(timestamp: string): string {
  return DAY.format(new Date(timestamp));
}

// "Mon, Nov 16 · 10:30 AM UTC".
export function whenText(timestamp: string): string {
  return `${dayText(timestamp)} · ${clockText(timestamp)}`;
}

export const TIMES_IN_UTC = "Times in UTC";

// DEV-001 pass 10 (PASS3 T0-3): the design's date badge is LocalDateBadge
// (local-time.tsx), in the viewer's zone.

// The design's countdown ring, drawn in one of thirteen steps (twelfths of
// the response window still to run, as the server's clock read at render
// time answers it) and labelled by the caller.
export const RING_STEPS = 12;

export function ringStepOf(remaining: number, window: number): number {
  if (!Number.isFinite(remaining) || !Number.isFinite(window) || window <= 0) {
    return 0;
  }
  const share = Math.min(Math.max(remaining / window, 0), 1);
  return Math.round(share * RING_STEPS);
}

export function CountdownRing({
  step,
  children,
}: {
  readonly step: number;
  readonly children: ReactNode;
}) {
  const bounded = Math.min(Math.max(Math.round(step), 0), RING_STEPS);
  return (
    <span className="w-ring w-rq" data-step={bounded} aria-hidden="true">
      <b className="timer">{children}</b>
    </span>
  );
}

// The tile where the design shows a client's initials: nothing about the
// client is shown here, so the tile carries the consultation's glyph (video
// or audio, chosen from the modality code the server reports).
export function ModalityTile({
  modality,
  urgent = false,
  large = false,
}: {
  readonly modality: string;
  readonly urgent?: boolean;
  readonly large?: boolean;
}) {
  const audio = modality.includes("audio");
  const video = modality.includes("video");
  return (
    <span
      className={`ini${urgent ? " u" : ""}${large ? " w-ini-lg" : ""}`}
      aria-hidden="true"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {audio ? (
          <path d="M5.6 3.5h2.9l1.6 4.1-2.1 1.3a11.2 11.2 0 0 0 7.1 7.1l1.3-2.1 4.1 1.6v2.9a2 2 0 0 1-2.2 2A16.6 16.6 0 0 1 3.6 5.7a2 2 0 0 1 2-2.2z" />
        ) : video ? (
          <>
            <rect x="3" y="6" width="13" height="12" rx="2.5" />
            <path d="m16 10 5-3v10l-5-3" />
          </>
        ) : (
          <circle cx="12" cy="12" r="4" />
        )}
      </svg>
    </span>
  );
}

// The design's chevron on a row that opens its own page.
export function RowChevron() {
  return (
    <svg
      className="w-chev aw-go"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// DEV-001: the owner's UI/UX design's Overview performance panel
// ---------------------------------------------------------------------------

// The calendar month in UTC of a server clock reading: from its first instant
// to the first instant of the next month (the database counts [from, until)).
// None without a usable reading.
export function monthPeriodOf(
  now: number | null,
): { readonly from: string; readonly until: string } | null {
  if (now === null || !Number.isFinite(now)) {
    return null;
  }
  const at = new Date(now);
  if (Number.isNaN(at.getTime())) {
    return null;
  }
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth();
  return Object.freeze({
    from: new Date(Date.UTC(year, month, 1)).toISOString(),
    until: new Date(Date.UTC(year, month + 1, 1)).toISOString(),
  });
}

// DEV-001 pass 11 (PASS3 A-UP-3; Attorney.dc.html ov.pers): the
// performance panel's periods, each a whole UTC period of the dashboard's
// own clock reading (today, the Monday-to-Sunday week, the month, the year;
// at most 366 days, the activity read's own bound). The query value is read
// strictly: anything else is the month.
export const ACTIVITY_CHOICES = Object.freeze([
  "today",
  "week",
  "month",
  "year",
] as const);
export type ActivityChoice = (typeof ACTIVITY_CHOICES)[number];

export const ACTIVITY_CHOICE_LABELS: Readonly<Record<ActivityChoice, string>> =
  Object.freeze({
    today: "Today",
    week: "This week",
    month: "This month",
    year: "This year",
  });

export function activityChoiceOf(value: unknown): ActivityChoice {
  return typeof value === "string" &&
    (ACTIVITY_CHOICES as readonly string[]).includes(value)
    ? (value as ActivityChoice)
    : "month";
}

const DAY_MS = 86400000;
const DAYS_SINCE_MONDAY: readonly number[] = Object.freeze([
  6, 0, 1, 2, 3, 4, 5,
]);

export function activityPeriodOf(
  choice: ActivityChoice,
  now: number | null,
): { readonly from: string; readonly until: string } | null {
  if (choice === "month") {
    return monthPeriodOf(now);
  }
  if (now === null || !Number.isFinite(now)) {
    return null;
  }
  const at = new Date(now);
  if (Number.isNaN(at.getTime())) {
    return null;
  }
  const year = at.getUTCFullYear();
  const day = Date.UTC(year, at.getUTCMonth(), at.getUTCDate());
  // Days since Monday, by the UTC weekday (Sunday is 0).
  const monday = day - DAYS_SINCE_MONDAY[at.getUTCDay()] * DAY_MS;
  const [from, until] =
    choice === "today"
      ? [day, day + DAY_MS]
      : choice === "week"
        ? [monday, monday + 7 * DAY_MS]
        : [Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)];
  return Object.freeze({
    from: new Date(from).toISOString(),
    until: new Date(until).toISOString(),
  });
}

const DAY_LABEL = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
  year: "numeric",
});

// The panel's label and phrase for a period: "November 2026" and "in
// November 2026" for the month, as before.
export function activityLabelOf(
  choice: ActivityChoice,
  from: string,
): { readonly label: string; readonly phrase: string } {
  switch (choice) {
    case "today":
      return { label: DAY_LABEL.format(new Date(from)), phrase: "today" };
    case "week":
      return {
        label: `Week of ${DAY_LABEL.format(new Date(from))}`,
        phrase: "this week",
      };
    case "year":
      return {
        label: from.slice(0, 4),
        phrase: `in ${from.slice(0, 4)}`,
      };
    default:
      return {
        label: monthText(from),
        phrase: `in ${monthText(from)}`,
      };
  }
}

const MONTH = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});

// "November 2026" (the UTC month of the instant).
export function monthText(timestamp: string): string {
  return MONTH.format(new Date(timestamp));
}

// The outcomes in the database's own order, in the attorney workspace's
// words.
export const REQUEST_OUTCOME_TEXT: Readonly<Record<RequestOutcome, string>> =
  Object.freeze({
    accepted: "Accepted",
    declined: "Declined",
    expired: "Expired",
    withdrawn: "Withdrawn by the client",
    could_not_proceed: "Could not go ahead",
  });

export const CONSULTATION_OUTCOME_TEXT: Readonly<
  Record<ConsultationOutcome, string>
> = Object.freeze({
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "Did not take place",
  technical_failure: "Ended by a technical problem",
});

export const ACTIVITY_UNAVAILABLE =
  "These counts could not be shown right now.";
// DEV-001: before approval there is nothing to count yet.
export const ACTIVITY_AFTER_APPROVAL =
  "Your activity appears here once your profile is approved.";
export const ACTIVITY_NOTE =
  "A request counts in the period it was received, whenever it was answered. Counts only, as Rosuno recorded them.";

// One count of the design's KPI row.
function Kpi({
  term,
  value,
  note,
}: {
  readonly term: string;
  readonly value: number;
  readonly note: string;
}) {
  return (
    <div className="w-kpi">
      <span className="xs muted">{term}</span>
      <b className="num">{String(value)}</b>
      <span className="xs subtle">{note}</span>
    </div>
  );
}

// One outcome list (the design's paper box of label and count rows).
function OutcomeCounts<K extends string>({
  title,
  labels,
  counts,
}: {
  readonly title: string;
  readonly labels: Readonly<Record<K, string>>;
  readonly counts: Readonly<Record<K, number>>;
}) {
  return (
    <div className="w-otoday" role="group" aria-label={title}>
      <p className="lbl">{title}</p>
      {(Object.keys(labels) as K[]).map((key) => (
        <div className="row between sm" key={key}>
          <span>{labels[key]}</span>
          <b className="num">{String(counts[key])}</b>
        </div>
      ))}
    </div>
  );
}

// The panel's counts for the month: requests answered and consultations
// completed, then both outcome lists; zeros are shown as zeros. Without the
// counts, one line says they could not be shown.
export function ActivityPanel({
  month,
  phrase,
  activity,
  afterApproval = false,
}: {
  // The month's name ("November 2026"), or null without a clock reading.
  // DEV-001 pass 11: or the chosen period's label.
  readonly month: string | null;
  // DEV-001 pass 11: how the notes name the period ("in November 2026" when
  // not given).
  readonly phrase?: string;
  readonly activity: ActivityCounts | null;
  // DEV-001: the profile is not approved yet (the counts were not read).
  readonly afterApproval?: boolean;
}) {
  const period = month ?? "This month";
  const within = phrase ?? `in ${period}`;
  return (
    <div className="aw-perf">
      <p className="lbl">{`${period} · UTC`}</p>
      {afterApproval ? (
        <p className="sm muted">{ACTIVITY_AFTER_APPROVAL}</p>
      ) : activity === null ? (
        <p className="sm muted">{ACTIVITY_UNAVAILABLE}</p>
      ) : (
        <>
          <div className="w-kpis aw-kpis2">
            <Kpi
              term="Requests answered"
              value={activity.answered}
              note={`Accepted or declined, received ${within}`}
            />
            <Kpi
              term="Consultations completed"
              value={activity.consultations.completed}
              note={`Ended ${within}`}
            />
          </div>
          <div className="aw-perf-split">
            <OutcomeCounts
              title={`Requests received ${within}`}
              labels={REQUEST_OUTCOME_TEXT}
              counts={activity.requests}
            />
            <OutcomeCounts
              title={`Consultations ended ${within}`}
              labels={CONSULTATION_OUTCOME_TEXT}
              counts={activity.consultations}
            />
          </div>
          <p className="xs subtle">{ACTIVITY_NOTE}</p>
        </>
      )}
    </div>
  );
}

// The design's expandable group (the compliance list): a native disclosure,
// open by default, so it needs no script.
export function ExpandGroup({
  title,
  note,
  summary,
  children,
}: {
  readonly title: ReactNode;
  readonly note?: ReactNode;
  readonly summary: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <details className="w-cri aw-cri" open>
      <summary className="w-crih">
        <span className="col grow l-g0-minw0">
          <span className="sm b">{title}</span>
          {note === undefined ? null : <span className="xs muted">{note}</span>}
        </span>
        {summary}
        <svg
          className="w-chev"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9.5l6 6 6-6" />
        </svg>
      </summary>
      <div className="w-crib">{children}</div>
    </details>
  );
}
