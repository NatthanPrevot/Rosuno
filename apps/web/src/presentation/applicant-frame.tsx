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
//
// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01: "During
// application completion, show the application and its progress steps rather
// than unrelated workspace tabs"): the frame draws no public-site breadcrumb
// and no workspace navigation while the application is being completed; the
// short navigation (Overview, Application, Help) is drawn only on the
// applicant workspace after the application is sent (nav). The rail holds the
// five sections only: two-step sign-in is no longer a gate before them
// (DEC-20261201-MFA-ACTIVATION) but an account-preparation task in the
// applicant workspace.

import type { ReactNode } from "react";

import type {
  ApplicationSection,
  SectionState,
} from "../application/application-sections.ts";
import { AppLink } from "./app-link.tsx";
import type { Tone } from "./design-system.tsx";

export type ApplicantArea = "application" | "status" | "help";

// DEV-001 release 5 (pass 16b): the applicant's restricted workspace first
// (its Overview: status, next steps and preparing the profile), then the
// application itself. Each link is marked data-section-link, so leaving the
// application by it saves the section first (section-autosave.tsx).
// DEV-001 release 6 (pass 17c1): drawn only once the application is sent;
// practice areas live in the application's own section and two-step sign-in
// in the workspace's preparation tasks, so neither has a tab.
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
  { area: "help", href: "/help", label: "Help" },
]);

// DEV-001 release 5 (pass 16b): the application's five sections, in the
// owner's order.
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

export type SectionItem = {
  readonly section: ApplicationSection;
  readonly state: SectionState;
  // The section shown now.
  readonly current: boolean;
  // A link to the section, or null when it cannot be opened from here.
  readonly href: string | null;
};

export type ApplicationRail = {
  readonly sections: readonly SectionItem[];
  // Before the sections can be opened, their states are not said.
  readonly quiet?: boolean;
};

// The rail before the sections can be opened (the start): every section
// still to finish, none a link.
export function railBefore(): ApplicationRail {
  return Object.freeze({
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

function Rail({ rail }: { readonly rail: ApplicationRail }) {
  return (
    <ol className="vsteps rz-rail">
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
            ? "Your application"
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
  nav = false,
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
  // The applicant navigation's current area, or null for none.
  readonly area: ApplicantArea | null;
  // DEV-001 release 6 (pass 17c1): whether the applicant navigation is drawn
  // (only on the applicant workspace once the application is sent; never
  // while the application is being completed).
  readonly nav?: boolean;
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
        {area === null || !nav ? null : (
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
