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

import type { Tone } from "./design-system.tsx";

export type ApplicantArea =
  "application" | "practice-areas" | "status" | "security" | "help";

export const APPLICANT_NAV: readonly {
  readonly area: ApplicantArea;
  readonly href: string;
  readonly label: string;
}[] = Object.freeze([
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
  { area: "status", href: "/attorney/application", label: "Status" },
  {
    area: "security",
    href: "/account/security?to=attorney",
    label: "Security",
  },
  { area: "help", href: "/help", label: "Help" },
]);

// The application's steps, in the design's order.
export const APPLICATION_STEPS = Object.freeze([
  "welcome",
  "security",
  "licences",
  "practice-areas",
  "insurance",
  "about",
  "review",
] as const);
export type ApplicationStep = (typeof APPLICATION_STEPS)[number];

export const APPLICATION_STEP_LABELS: Readonly<
  Record<ApplicationStep, string>
> = Object.freeze({
  welcome: "Welcome",
  security: "Secure your account",
  licences: "Licences",
  "practice-areas": "Practice areas",
  insurance: "Insurance",
  about: "About you",
  review: "Review & submit",
});

export type StepItem = {
  readonly step: ApplicationStep;
  readonly state: "done" | "current" | "todo";
  // A link to the step, or null when it cannot be opened from here.
  readonly href: string | null;
};

function StepList({ items }: { readonly items: readonly StepItem[] }) {
  return (
    <ol className="vsteps">
      {items.map((item, index) => {
        const content = (
          <>
            <span className="sn" aria-hidden="true">
              {item.state === "done" ? "✓" : index + 1}
            </span>
            <span>{APPLICATION_STEP_LABELS[item.step]}</span>
            {item.state === "done" ? (
              <span className="sr-only">(done)</span>
            ) : null}
          </>
        );
        const className =
          item.state === "done"
            ? "vstep done"
            : item.state === "current"
              ? "vstep cur"
              : "vstep";
        return (
          <li key={item.step}>
            {item.href === null || item.state === "current" ? (
              <span
                className={className}
                aria-current={item.state === "current" ? "step" : undefined}
              >
                {content}
              </span>
            ) : (
              <a className={className} href={item.href}>
                {content}
              </a>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function ApplicantFrame({
  title,
  titleId,
  area,
  lead,
  steps,
  stepNote,
  kicker,
  bare = false,
  children,
}: {
  readonly title: string;
  readonly titleId: string;
  // The applicant navigation's current area, or null to show no navigation
  // (before an application exists, or while sign-in security is set up).
  readonly area: ApplicantArea | null;
  readonly lead?: ReactNode;
  // The step list beside the card, or none for a card on its own.
  readonly steps?: readonly StepItem[];
  readonly stepNote?: ReactNode;
  // The card's kicker ("Step 3 of 7").
  readonly kicker?: string;
  // The page lays out its own panels below the title (the status page).
  readonly bare?: boolean;
  readonly children: ReactNode;
}) {
  const card = bare ? (
    <div className="rz-ap-body">{children}</div>
  ) : (
    <section
      className={
        steps === undefined
          ? "panel ap-sec l-p30-34 rz-ap-sec rz-ap-solo"
          : "panel ap-sec l-p30-34 rz-ap-sec"
      }
      aria-labelledby={titleId}
    >
      {kicker === undefined ? null : (
        <p className="kicker">
          <span>{kicker}</span>
        </p>
      )}
      {children}
    </section>
  );
  return (
    <div className="rz l-bgpaper-minh100vh rz-apply">
      <div className="wrap ap-wrap l-pt32-pb88-mw1200">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href="/for-attorneys">For attorneys</a>
          <span aria-hidden="true">/</span>
          <span className="l-cink" aria-current="page">
            {area === "status" ? "Application status" : "Apply"}
          </span>
        </nav>
        {area === null ? null : (
          <nav className="rz-apnav" aria-label="Your application">
            {APPLICANT_NAV.map((link) => (
              <a
                key={link.area}
                className={link.area === area ? "on" : undefined}
                href={link.href}
                aria-current={link.area === area ? "page" : undefined}
              >
                {link.label}
              </a>
            ))}
          </nav>
        )}
        <div className="row between ap-title l-mt12-aiflex-end">
          <h1 className="h2 ap-h1 l-fs38" id={titleId}>
            {title}
          </h1>
        </div>
        {lead === undefined ? null : <div className="rz-ap-lead">{lead}</div>}
        {steps === undefined ? (
          card
        ) : (
          <div className="ap-grid l-dgrid-cols260-mm0-1fr-g24-mt24-aistart">
            <aside
              className="panel ap-aside l-p12-possticky-t16"
              aria-label="Application steps"
            >
              <StepList items={steps} />
              {stepNote === undefined ? null : (
                <p className="xs subtle l-p10-10-4">{stepNote}</p>
              )}
            </aside>
            {card}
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
        <a className="btn btn-line" href={back.href}>
          {back.label}
        </a>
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
