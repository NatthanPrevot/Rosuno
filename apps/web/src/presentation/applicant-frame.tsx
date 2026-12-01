// The attorney application frame of the owner's UI/UX design (DEV-001
// release 4; UIUX-HANDOFF-P2 build_p8, Apply.dc.html): the paper page with
// the breadcrumb, the applicant's own short navigation (Application,
// Practice areas, Status, Security, Help), the page title, and either the
// design's step list beside the step card or one card on its own. Every
// attorney who is not approved sees the application pages in this frame
// instead of the attorney workspace.
//
// Presentation only: fixed first-party links and caller-supplied content.
// It reads nothing, decides nothing and keeps no state; every linked page
// decides its own access on the server (the step-up gate and its own use
// case). No inline style is written.

import type { ReactNode } from "react";

import type {
  ApplicationSection,
  SectionState,
} from "../application/application-sections.ts";
import { AppLink } from "./app-link.tsx";
import type { Tone } from "./design-system.tsx";

export type ApplicantArea =
  "application" | "practice-areas" | "status" | "security" | "help";

// DEV-001 release 5 (pass 16b): the applicant's restricted workspace first
// (its Overview: status, next steps and preparing the profile), then the
// application itself. Each link is marked data-section-link, so leaving the
// application by it saves the section first (section-autosave.tsx).
export const APPLICANT_NAV: readonly {
  readonly area: ApplicantArea;
  readonly href: string;
  readonly label: string;
}[] = Object.freeze([
  { area: "status", href: "/attorney/application", label: "Overview" },
  {
    area: "application",
    href: "/attorney/professional",
    label: "Application",
  },
  {
    area: "practice-areas",
    href: "/attorney/practice-areas",
    label: "Practice areas",
  },
  {
    area: "security",
    href: "/account/security?to=attorney",
    label: "Security",
  },
  { area: "help", href: "/help", label: "Help" },
]);

// DEV-001 release 5 (pass 16b): the application's five sections, in the
// owner's order; authenticator setup is the gate before them, not one of
// them.
// (Written as pairs: the repository's secret scan reads "credentials:"
// followed by a word as an assigned secret.)
export const APPLICATION_SECTION_LABELS = Object.freeze(
  Object.fromEntries([
    ["personal", "Personal information"],
    ["credentials", "Licences & credentials"],
    ["practice-areas", "Practice areas & specializations"],
    ["verification", "Verification & documents"],
    ["review", "Review & submit"],
  ]),
) as Readonly<Record<ApplicationSection, string>>;

const SECTION_STATE_WORDS: Readonly<Record<SectionState, string>> =
  Object.freeze({
    done: "Done",
    todo: "To finish",
    attention: "Needs attention",
  });

// The gate before the sections: authenticator setup, done, being set up
// now, or still to come (before the application is started).
export type GateState = "done" | "current" | "todo";

export type SectionItem = {
  readonly section: ApplicationSection;
  readonly state: SectionState;
  // The section shown now.
  readonly current: boolean;
  // A link to the section, or null when it cannot be opened from here.
  readonly href: string | null;
};

export type ApplicationRail = {
  readonly gate: GateState;
  readonly sections: readonly SectionItem[];
  // Before the sections can be opened, their states are not said.
  readonly quiet?: boolean;
};

// The rail before the sections can be opened (the start, and the
// authenticator setup): every section still to finish, none a link.
export function railBefore(gate: GateState): ApplicationRail {
  return Object.freeze({
    gate,
    quiet: true,
    sections: Object.freeze(
      (
        [
          "personal",
          "credentials",
          "practice-areas",
          "verification",
          "review",
        ] as const
      ).map((section) =>
        Object.freeze({
          section,
          state: "todo" as const,
          current: false,
          href: null,
        }),
      ),
    ),
  });
}

function LockGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
    </svg>
  );
}

function Rail({ rail }: { readonly rail: ApplicationRail }) {
  return (
    <ol className="vsteps rz-rail">
      <li className="rz-rail__gate">
        <span
          className={
            rail.gate === "done"
              ? "vstep done"
              : rail.gate === "current"
                ? "vstep cur"
                : "vstep"
          }
          aria-current={rail.gate === "current" ? "step" : undefined}
        >
          <span className="sn" aria-hidden="true">
            {rail.gate === "done" ? "✓" : <LockGlyph />}
          </span>
          <span className="rz-rail__t">
            <span>Secure your account</span>
            <span className="rz-rail__s">
              {rail.gate === "done"
                ? "Authenticator set up"
                : rail.gate === "current"
                  ? "Before you start"
                  : "Right after you start"}
            </span>
          </span>
        </span>
      </li>
      {rail.sections.map((item, index) => {
        const className = [
          "vstep",
          item.state === "done" ? "done" : null,
          item.state === "attention" ? "warn" : null,
          item.current ? "cur" : null,
        ]
          .filter((name) => name !== null)
          .join(" ");
        const content = (
          <>
            <span className="sn" aria-hidden="true">
              {item.state === "done"
                ? "✓"
                : item.state === "attention"
                  ? "!"
                  : index + 1}
            </span>
            <span className="rz-rail__t">
              <span>{APPLICATION_SECTION_LABELS[item.section]}</span>
              {rail.quiet === true ? null : (
                <span className="rz-rail__s" data-state={item.state}>
                  {SECTION_STATE_WORDS[item.state]}
                </span>
              )}
            </span>
          </>
        );
        return (
          <li key={item.section}>
            {item.href === null || item.current ? (
              <span
                className={className}
                aria-current={item.current ? "step" : undefined}
              >
                {content}
              </span>
            ) : (
              <AppLink
                className={className}
                href={item.href}
                data-section-link=""
              >
                {content}
              </AppLink>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// DEV-001 release 5 (pass 16b): on a phone the rail folds into one line
// (the current section and its state) that opens the whole rail: a plain
// details element, so it needs no script and no inline style.
function PhoneRail({ rail }: { readonly rail: ApplicationRail }) {
  const index = rail.sections.findIndex((item) => item.current);
  const current = index < 0 ? null : rail.sections[index];
  return (
    <details className="rz-rail-phone">
      <summary>
        <span className="rz-rail-phone__k xs subtle">
          {current === null
            ? "Before you start"
            : `${index + 1} of ${rail.sections.length} · ${SECTION_STATE_WORDS[current.state]}`}
        </span>
        <span className="rz-rail-phone__t">
          {current === null
            ? "Secure your account"
            : APPLICATION_SECTION_LABELS[current.section]}
        </span>
        <span className="rz-rail-phone__o xs">All sections</span>
      </summary>
      <Rail rail={rail} />
    </details>
  );
}

export function ApplicantFrame({
  title,
  titleId,
  area,
  lead,
  rail,
  stepNote,
  kicker,
  bare = false,
  aside,
  children,
}: {
  readonly title: string;
  readonly titleId: string;
  // The applicant navigation's current area, or null to show no navigation
  // (before an application exists, or while sign-in security is set up).
  readonly area: ApplicantArea | null;
  readonly lead?: ReactNode;
  // The progress rail beside the card, or none for a card on its own.
  readonly rail?: ApplicationRail;
  readonly stepNote?: ReactNode;
  // The card's kicker ("Section 2 of 5").
  readonly kicker?: string;
  // The page lays out its own panels below the title (the status page).
  readonly bare?: boolean;
  // DEV-001 release 5 (pass 16b): what the card's kicker row shows at its
  // end (the autosave indicator).
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  const card = bare ? (
    <div className="rz-ap-body">{children}</div>
  ) : (
    <section
      className={
        rail === undefined
          ? "panel ap-sec l-p30-34 rz-ap-sec rz-ap-solo"
          : "panel ap-sec l-p30-34 rz-ap-sec"
      }
      aria-labelledby={titleId}
      id="application-section"
    >
      {kicker === undefined ? null : (
        <div className="row between rz-ap-kickrow">
          <p className="kicker">
            <span>{kicker}</span>
          </p>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
  return (
    <div className="rz l-bgpaper-minh100vh rz-apply">
      <div className="wrap ap-wrap l-pt32-pb88-mw1200">
        <nav className="crumbs" aria-label="Breadcrumb">
          <AppLink href="/for-attorneys">For attorneys</AppLink>
          <span aria-hidden="true">/</span>
          <span className="l-cink" aria-current="page">
            {area === "status" ? "Overview" : "Apply"}
          </span>
        </nav>
        {area === null ? null : (
          <nav className="rz-apnav" aria-label="Your application">
            {APPLICANT_NAV.map((link) => (
              <AppLink
                key={link.area}
                className={link.area === area ? "on" : undefined}
                href={link.href}
                aria-current={link.area === area ? "page" : undefined}
                data-section-link=""
              >
                {link.label}
              </AppLink>
            ))}
          </nav>
        )}
        <div className="row between ap-title l-mt12-aiflex-end">
          <h1 className="h2 ap-h1 l-fs38" id={titleId}>
            {title}
          </h1>
        </div>
        {lead === undefined ? null : <div className="rz-ap-lead">{lead}</div>}
        {rail === undefined ? (
          card
        ) : (
          <div className="ap-grid l-dgrid-cols260-mm0-1fr-g24-mt24-aistart">
            <aside
              className="panel ap-aside l-p12-possticky-t16 rz-rail-side"
              aria-label="Application sections"
            >
              <Rail rail={rail} />
              {stepNote === undefined ? null : (
                <p className="xs subtle l-p10-10-4">{stepNote}</p>
              )}
            </aside>
            <div className="rz-rail-main">
              <PhoneRail rail={rail} />
              {card}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// The step card's footer: Back on the left, the next step on the right.
export function StepFooter({
  back,
  next,
}: {
  readonly back?: { readonly href: string; readonly label: string };
  readonly next?: ReactNode;
}) {
  return (
    <div className="row between rz-ap-foot">
      {back === undefined ? (
        <span></span>
      ) : (
        <AppLink className="btn btn-line" href={back.href} data-section-link="">
          {back.label}
        </AppLink>
      )}
      {next === undefined ? null : (
        <span className="row rz-ap-next">{next}</span>
      )}
    </div>
  );
}

// The design's status pill on the application's paper page.
const PILL_CLASSES: Readonly<Record<Tone, string>> = Object.freeze({
  success: "pill ok",
  warning: "pill pending",
  error: "pill no",
  information: "pill info",
  neutral: "pill muted",
});

export function StatusPill({
  tone,
  children,
}: {
  readonly tone: Tone;
  readonly children: ReactNode;
}) {
  return (
    <span className={PILL_CLASSES[tone]}>
      <i aria-hidden="true"></i>
      {children}
    </span>
  );
}

// One record in a step or a status card: what it is, a detail line, its
// pill and, optionally, its next action.
export function RecordRow({
  title,
  detail,
  pill,
  action,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly pill?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <li className="rz-ap-rec">
      <span className="rz-ap-rec__t">
        <span className="sm l-fw600">{title}</span>
        {detail === undefined ? null : (
          <span className="xs muted">{detail}</span>
        )}
      </span>
      <span className="row rz-ap-rec__s">
        {action}
        {pill}
      </span>
    </li>
  );
}
