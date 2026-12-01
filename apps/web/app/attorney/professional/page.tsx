// Attorney professional setup (P3-003).
//
// Rendered on the server for every request: the trusted session, a fresh
// read of the request's own Auth user, that account's active User, and its
// own Attorney Profile decide what is shown. The page reads no route
// parameter, query, header, or cookie of its own. It keeps five facts apart:
// account access, the application's profile stage, verification evidence
// for each claim, recorded Eligibility determinations, and marketplace and
// scheduling readiness, which this stage never activates. What the attorney
// enters are claims and requests for review; nothing here verifies,
// approves, authorises, or decides eligibility.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Public profile): the workspace frame around the design's cards
// (where the application stands, the profile details, the license and
// insurance claims, the practice-area requests and the submission), each
// holding the existing tables and forms, with the section's switch to the
// published reviews. A visitor the page does not admit sees the design's
// signed-out panel.
//
// DEV-001 (journey fixes A-APP-2, A-APP-3, A-PROF-1; hosted-test D5, D6):
// - before submission the page is "Your application" with the design's steps
//   (profile details, licences, practice areas, insurance, review and
//   submit), each marked from the claims already recorded and linking to its
//   card; under review it shows the design's status (submitted, under review,
//   decision) and that approval alone does not make the attorney visible;
// - after approval it shows, per licensed jurisdiction, whether the public
//   profile is listed (the public profile read, as a visitor sees it) with a
//   link to it, and a "To finish" list from the attorney's own fees, weekly
//   hours and Talk Now (the existing offer and schedule reads);
// - the read-only profile details show the biography too;
// - the forms that add a claim stay open after their own change, so their
//   "Saved" message stays in view.
//
// DEV-001 pass 5 (practice-area approval and expansion): the practice areas
// are managed on their own page (/attorney/practice-areas); this page shows
// a summary of the attorney's memberships and requests and links there. The
// application can be submitted once at least one practice-area request is
// drafted and every application draft is complete (or, for an application
// returned for more information, a practice area is already requested).
//
// DEV-001 pass 5 (Feature 4): a "Profile photo" card: the attorney's own
// photo (its private preview through the photo route) and its state, the
// upload with the configured acknowledgment when uploads are offered (a
// profile_photo configuration is in force), and its removal.
//
// DEV-001 pass 11 (PASS3 A-PROF-2): after approval, a preview of the
// attorney's own directory card (the shared AttorneyCard), built only from
// the public profile read the listing card already makes (in the first
// jurisdiction where the profile is listed) and the public photo read, so it
// shows exactly what a visitor's directory card shows; its booking links are
// left out.
//
// DEV-001 release 4 (Attorney.dc.html Public profile editor): the profile
// details are an interactive editor beside a live preview of the real
// directory card (the shared AttorneyCard) and of the profile page; besides
// what is being typed, the preview takes only the public reads' own facts
// (where the profile is listed) and the published photo, so it replaces the
// separate card preview. The guided application's "About you" step uses the
// same editor.
//
// DEV-001 pass 11 (PASS3 A-APP-5; Apply.dc.html "Application history"): the
// attorney's own application steps (submitted, more information requested,
// each stage decision) with their times in the viewer's zone, from the
// database's own read of the caller's application audit events
// (attorney_application_history: never an actor, a note or a message).
//
// DEV-001 release 4 (guided application, UX plan WP1): before approval the
// page is the application itself, step by step, in the design's
// application frame (Apply.dc.html) instead of the workspace: the step list
// (welcome, secure your account, licences, practice areas, insurance, about
// you, review and submit) beside one step at a time, chosen by the one
// query value read, step, read strictly against that fixed list (anything
// else opens the first step still to do, or the review once submitted).
// The same reads, forms, save actions and completion rules as before; the
// practice areas step links to the practice areas page, where they are
// chosen. Plain words, dates in the viewer's own calendar, and "How review
// works". After approval the page is the workspace's Public profile, as
// before.

// DEV-001 release 4 (pass 15c; the owner's directive on onboarding): before
// approval the page also reads the account's own name and email address
// (the centralized account standing, through the request's own session):
// "Name shown to clients" starts from the account's name when none is saved
// (still the applicant's to change), and the review step shows the account
// the application belongs to. Each step's Continue is guarded against
// unsaved changes (GuardedContinue), and About you offers "Save and
// continue". The practice areas step says plainly that a licence comes
// first, warns before submission about a draft in a jurisdiction that is not
// open yet (it cannot be sent with the application: the database refuses
// it) and counts a missing required document as unfinished.

// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A5, section 4.3 item 7): for
// an approved attorney the live editor and its preview come first; the
// application history, "Where your application stands", the licence and
// insurance claims and the notes about separate facts moved to Compliance &
// readiness, in plain words (claims cannot be changed once submitted, so no
// form moved). The practice-areas link stays.

// DEV-001 release 5 (the owner's directive of 2026-11-30): before approval
// the application is a restricted workspace: while it is under review the
// About you step keeps the editor (headline and biography; the name stays as
// submitted) and the photo; a licence or insurance claim review staff
// flagged says so on its step, with the request's message above, and can be
// corrected (a corrected claim replaces it) or withdrawn, the flagged claim
// staying on the application as withdrawn; insurance is added once for
// several licensed jurisdictions (one claim each) and the policies on file
// are shown grouped; a jurisdiction where Rosuno is paused (restricted or
// suspended) says so like the waitlist does (the listing gap from the
// readiness read's own paused fact). After approval a licence or policy
// Rosuno hasn't checked yet (one added after approval) can be corrected next
// to "Add a licence".

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveOwnPhoto,
  resolvePublicPhotoPaths,
  type PhotoState,
} from "../../../src/application/attorney-photo.ts";
import {
  resolveApplicationHistory,
  resolveListingReadiness,
  resolveProfessionalSetup,
  type ApplicationEvent,
  type ClaimVerification,
  type EligibilityView,
} from "../../../src/application/attorney-professional.ts";
import { resolveAttorneySchedule } from "../../../src/application/attorney-schedule.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import { resolveAttorneyProfile } from "../../../src/application/discovery.ts";
import {
  applicationAreasFrom,
  resolvePracticeAreaOverview,
  waitlistedDraftsOf,
} from "../../../src/application/practice-areas.ts";
import {
  listingGapsOf,
  type JurisdictionReadiness,
} from "../../../src/application/listing-readiness.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import { resolveAccountStanding } from "../../../src/application/workspace-routing.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { ACCOUNT_STANDING_SOURCES } from "../../../src/infrastructure/identity/account-standing-source.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  APPLICATION_STEPS,
  ApplicantFrame,
  RecordRow,
  StatusPill,
  StepFooter,
  type ApplicationStep,
  type StepItem,
} from "../../../src/presentation/applicant-frame.tsx";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  PROFILE_PAGES,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Disclosure,
  Stack,
  Status,
  Table,
  Text,
  type Tone,
} from "../../../src/presentation/design-system.tsx";
import { gapText } from "../../../src/presentation/listing-labels.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  MEMBERSHIP_LABELS,
  REQUEST_STATE_LABELS,
} from "../../../src/presentation/practice-area-labels.ts";
import { GuardedContinue } from "../../../src/presentation/step-continue.tsx";
import { StickyDisclosure } from "../../../src/presentation/sticky-disclosure.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { PracticeAreaCards } from "../practice-areas/cards.tsx";
import { CatalogPicker } from "../practice-areas/forms.tsx";
import {
  InsuranceForm,
  LicenseForm,
  PhotoRemoveForm,
  PhotoUploadForm,
  ProfileEditor,
  SubmitApplicationForm,
  WithdrawClaimForm,
  type PreviewFacts,
} from "./forms.tsx";

export const metadata: Metadata = {
  title: "Professional setup",
  robots: { index: false, follow: false },
};

const STAGE_LABELS: Readonly<Record<ProfileState, string>> = {
  applicant: "Applicant (not yet submitted)",
  under_review: "Under review",
  approved: "Approved (profile stage only)",
  suspended: "Suspended",
  removed: "Removed",
};

const VERIFICATION: Readonly<
  Record<ClaimVerification, { readonly tone: Tone; readonly label: string }>
> = {
  awaiting_review: { tone: "neutral", label: "Awaiting review" },
  source_checked: { tone: "success", label: "Source check recorded" },
  needs_attention: { tone: "warning", label: "Needs attention" },
};

const ELIGIBILITY: Readonly<
  Record<
    EligibilityView["result"],
    { readonly tone: Tone; readonly label: string }
  >
> = {
  eligible: { tone: "success", label: "Eligible (recorded determination)" },
  not_eligible: { tone: "error", label: "Not eligible" },
  undetermined: { tone: "warning", label: "Not determined" },
  other: { tone: "neutral", label: "Recorded" },
};

// DEV-001 pass 5: the summary of the attorney's practice-area memberships.
const AREA_SUMMARY: Readonly<Record<string, string>> = {
  authorised: "approved",
  requested: "pending review",
  refused: "not approved",
  withdrawn: "withdrawn",
  suspended: "suspended",
  revoked: "revoked",
  other: "recorded",
};

// DEV-001 pass 5 (Feature 4): the profile photo's states.
const PHOTO_STATES: Readonly<
  Record<PhotoState, { readonly tone: Tone; readonly label: string }>
> = {
  pending_review: { tone: "neutral", label: "Waiting for Rosuno review" },
  published: { tone: "success", label: "Published" },
  rejected: { tone: "warning", label: "Not approved" },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="professional-setup-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

// DEV-001 release 4: a calendar date (a licence's or a policy's own date,
// with no time of day) in words, the same in every time zone.
function calendarDateText(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(at.getTime())
    ? value
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(at);
}

// DEV-001 pass 11 (A-APP-5): one application step in plain words.
function historyText(event: ApplicationEvent): string {
  switch (event.kind) {
    case "submitted":
      return "Application submitted";
    case "information_requested":
      return "More information requested by Rosuno review staff";
    default:
      return event.stageAfter === "approved"
        ? event.stageBefore === "suspended"
          ? "Reinstated"
          : "Approved"
        : event.stageAfter === "suspended"
          ? "Suspended"
          : event.stageAfter === "removed"
            ? "Removed"
            : "Profile stage changed";
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 4: the guided application (every stage before approval)
// ---------------------------------------------------------------------------

// The steps this page shows, each opened by its own fixed query value.
const WIZARD_STEPS = Object.freeze([
  "licences",
  "practice-areas",
  "insurance",
  "about",
  "review",
] as const satisfies readonly ApplicationStep[]);
type WizardStep = (typeof WIZARD_STEPS)[number];

function wizardStepOf(value: unknown): WizardStep | null {
  return typeof value === "string" &&
    (WIZARD_STEPS as readonly string[]).includes(value)
    ? (value as WizardStep)
    : null;
}

const stepHref = (step: WizardStep) => `/attorney/professional?step=${step}`;

const STEP_TITLES: Readonly<
  Record<WizardStep, { readonly title: string; readonly lead: string }>
> = Object.freeze({
  licences: {
    title: "Your licences",
    lead: "Add each bar admission you hold. Rosuno checks every licence with the licensing authority before your profile can be listed.",
  },
  "practice-areas": {
    title: "Practice areas",
    lead: "The areas of law you'll offer consultations in, in each jurisdiction where you're licensed.",
  },
  insurance: {
    title: "Professional liability insurance",
    lead: "Add the policy that covers your practice. Only the insurer is needed now; add the rest if you have it to hand.",
  },
  about: {
    title: "About you",
    lead: "How clients will see you once you're approved and listed.",
  },
  review: {
    title: "Review and submit",
    lead: "Check what you've added, then send your application to Rosuno.",
  },
});

// A claim's state in plain words: added (before submission), waiting for
// review, checked, or needing attention.
function claimPill(verification: ClaimVerification, submitted: boolean) {
  switch (verification) {
    case "source_checked":
      return <StatusPill tone="success">Checked</StatusPill>;
    case "needs_attention":
      return <StatusPill tone="error">Needs attention</StatusPill>;
    default:
      return submitted ? (
        <StatusPill tone="warning">Waiting for review</StatusPill>
      ) : (
        <StatusPill tone="neutral">Added</StatusPill>
      );
  }
}

// The currencies a policy's limits can be stated in, each by its name.
function currencyOptions(): readonly { value: string; label: string }[] {
  try {
    const names = new Intl.DisplayNames(["en"], { type: "currency" });
    return Intl.supportedValuesOf("currency")
      .map((code) => ({
        value: code,
        label: `${names.of(code) ?? code} (${code})`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "en"));
  } catch {
    return [];
  }
}

type ReadyView = Extract<
  Awaited<ReturnType<typeof resolveProfessionalSetup>>,
  { readonly status: "ready" }
>;

type LicenceView = ReadyView["licenses"][number];
type PolicyView = ReadyView["insurance"][number];

// DEV-001 release 5: a claim withdrawn after a flag (it stays on file).
const isWithdrawn = (claim: LicenceView | PolicyView) =>
  claim.withdrawal !== undefined && claim.withdrawal !== null;

// DEV-001 release 5: a claim's pill: withdrawn or replaced first, then its
// review state.
function claimPillOf(claim: LicenceView | PolicyView, submitted: boolean) {
  if (claim.withdrawal !== undefined && claim.withdrawal !== null) {
    return (
      <StatusPill tone="neutral">
        {claim.withdrawal.replacementId === null ? "Withdrawn" : "Replaced"}
      </StatusPill>
    );
  }
  return claimPill(claim.verification, submitted);
}

// DEV-001 release 5: what a claim's own line adds: when it was withdrawn,
// or that it is the corrected claim.
function claimHistoryText(claim: LicenceView | PolicyView): ReactNode {
  if (claim.withdrawal !== undefined && claim.withdrawal !== null) {
    return (
      <>
        {" · Withdrawn "}
        <LocalTime at={claim.withdrawal.withdrawnAt} style="date" />
      </>
    );
  }
  return claim.replacesId === undefined || claim.replacesId === null
    ? null
    : " · Corrected";
}

// DEV-001 release 5: one policy on file, as the applicant entered it once
// for several jurisdictions: the claims with the same insurer, number, type,
// limits and dates, grouped (withdrawn claims are listed on their own).
function policyGroupsOf(records: readonly PolicyView[]) {
  const groups = new Map<string, PolicyView[]>();
  for (const record of records) {
    const key = [
      record.carrierName,
      record.policyReference,
      record.coverageType,
      record.perOccurrenceLimitMinor,
      record.aggregateLimitMinor,
      record.currencyCode,
      record.coverageFrom,
      record.coverageUntil,
    ].join("|");
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return [...groups.values()];
}

function policyDatesText(record: PolicyView): string {
  return record.coverageFrom || record.coverageUntil
    ? `${
        record.coverageFrom
          ? calendarDateText(record.coverageFrom)
          : "start not stated"
      } to ${
        record.coverageUntil
          ? calendarDateText(record.coverageUntil)
          : "end not stated"
      }`
    : "dates not stated";
}

// DEV-001 release 5: a claim review staff flagged, with what is safe to
// say about it (the review found it doesn't match its source; the staff
// request's own message is shown above), and its correction and withdrawal.
function FlaggedClaim({
  kind,
  title,
  children,
  withdraw,
}: {
  readonly kind: "license" | "insurance";
  readonly title: string;
  readonly children: ReactNode;
  readonly withdraw: ReactNode;
}) {
  return (
    <Alert tone="warning" title={`Needs your attention: ${title}`}>
      <Stack gap="tight">
        <p>
          {kind === "license"
            ? "Rosuno's review found that this licence doesn't match the licensing authority's record."
            : "Rosuno's review found that this policy doesn't match its documents."}{" "}
          Correct it (the corrected one replaces it) or withdraw it, then send
          your application again. It stays on your application as withdrawn,
          with Rosuno&apos;s check.{" "}
          <span className="ph">[correction wording — per review policy]</span>
        </p>
        <Disclosure
          summary={
            kind === "license" ? "Correct this licence" : "Correct this policy"
          }
        >
          {children}
        </Disclosure>
        {withdraw}
      </Stack>
    </Alert>
  );
}

function HowReviewWorks() {
  return (
    <Disclosure summary="How review works">
      <Text tone="muted">
        Rosuno&apos;s review team checks your licences and insurance against
        their sources and reviews your practice areas. If anything more is
        needed, you&apos;ll see the request here and by email, and your
        application comes back to you to update.
      </Text>
      <Text tone="muted">
        Each of these is a separate step: approval of your application
        isn&apos;t a verification, a checked licence isn&apos;t eligibility, and
        nothing makes you visible to clients on its own. After approval you set
        your fees and hours, and your profile is listed where your licence and
        eligibility allow. Review timing isn&apos;t promised.{" "}
        <span className="ph">[per review policy]</span>
      </Text>
    </Disclosure>
  );
}

// DEV-001 release 4: what the profile editor's preview shows besides the
// values being typed, from the page's own reads only: the jurisdiction the
// card names and the public profile read's own facts where the profile is
// listed (else the approved practice areas there, no availability and no
// offers), the published photo only, and the facts Rosuno manages.
type ListedPreview = {
  readonly jurisdiction: string;
  readonly jurisdictionId: string;
  readonly view: Extract<
    Awaited<ReturnType<typeof resolveAttorneyProfile>>,
    { readonly status: "ready" }
  >;
  readonly photoUrl: string | null;
};

function previewFactsOf(
  view: ReadyView,
  areas: Awaited<ReturnType<typeof resolvePracticeAreaOverview>>,
  photo: Awaited<ReturnType<typeof resolveOwnPhoto>>,
  listed: ListedPreview | null,
): PreviewFacts {
  // DEV-001 release 5: a withdrawn licence is no longer on file.
  const onFile = view.licenses.filter((license) => !isWithdrawn(license));
  const jurisdictions = [
    ...new Set(onFile.map((license) => license.jurisdiction)),
  ];
  const jurisdiction =
    listed?.jurisdiction ?? jurisdictions[0] ?? "your jurisdiction";
  const jurisdictionId =
    listed?.jurisdictionId ?? onFile[0]?.jurisdictionId ?? null;
  const approvedAreas =
    areas.status === "ready"
      ? areas.memberships.filter((m) => m.status === "authorised")
      : [];
  const published =
    photo.status === "ready" && photo.photo?.state === "published"
      ? photo.photo.path
      : null;
  return {
    attorneyId: view.attorneyId,
    jurisdiction,
    profileHref:
      listed === null
        ? null
        : `/attorneys/${view.attorneyId}?jurisdiction=${listed.jurisdictionId}`,
    practiceAreas:
      listed !== null
        ? listed.view.profile.practiceAreas
        : approvedAreas
            .filter((m) => m.jurisdictionId === jurisdictionId)
            .map((m) => m.practiceArea),
    availableNow: listed?.view.profile.availableNow ?? false,
    scheduledAvailability:
      listed !== null && listed.view.profile.windows.length > 0,
    details:
      listed === null
        ? null
        : {
            nextWindowStart: listed.view.profile.windows[0]?.startsAt ?? null,
            offers: listed.view.offers,
          },
    photoUrl: listed?.photoUrl ?? published,
    listed: listed !== null,
    // DEV-001 pass 15c: the full profile's Licensing and specializations, as
    // the public read answers them where the profile is listed (else the
    // licences on file and the plain area names).
    licensedIn:
      listed !== null
        ? listed.view.profile.jurisdictions.map((j) => j.name)
        : jurisdictions,
    areaDetails: listed?.view.areaDetails ?? [],
    managed: [
      [
        "Licensed in",
        jurisdictions.length === 0
          ? "No licence added yet"
          : jurisdictions.join(", "),
      ],
      ...(approvedAreas.length === 0
        ? []
        : ([
            [
              "Approved practice areas",
              [...new Set(approvedAreas.map((m) => m.practiceArea))].join(", "),
            ],
          ] as const)),
      ...(view.yearsEditable
        ? []
        : ([
            [
              "Years in practice",
              view.details.yearsExperience === ""
                ? "Not provided"
                : view.details.yearsExperience,
            ],
          ] as const)),
    ],
  };
}

function ApplicationWizard({
  view,
  areas,
  photo,
  history,
  requested,
  account,
}: {
  readonly view: ReadyView;
  readonly areas: Awaited<ReturnType<typeof resolvePracticeAreaOverview>>;
  readonly photo: Awaited<ReturnType<typeof resolveOwnPhoto>>;
  readonly history: Awaited<ReturnType<typeof resolveApplicationHistory>>;
  readonly requested: unknown;
  // DEV-001 pass 15c: the account's own name and email address, when read.
  readonly account: {
    readonly name: string | null;
    readonly email: string;
  } | null;
}) {
  const submitted = view.stage !== "applicant";
  const areasReady = applicationAreasFrom(areas);
  // DEV-001 pass 15c: application drafts in a jurisdiction that is not open
  // yet (the database refuses to send them with the application).
  const waitlisted = waitlistedDraftsOf(areas);
  // DEV-001 release 5: withdrawn claims stay listed but no longer count.
  const activeLicences = view.licenses.filter((l) => !isWithdrawn(l));
  const activePolicies = view.insurance.filter((r) => !isWithdrawn(r));
  // The licensed jurisdictions a new policy can name at once.
  const licensedOptions = [
    ...new Map(
      activeLicences.map((l) => [
        l.jurisdictionId,
        { value: l.jurisdictionId, label: l.jurisdiction },
      ]),
    ).values(),
  ];
  const done: Readonly<Record<WizardStep, boolean>> = {
    licences: activeLicences.length > 0,
    "practice-areas":
      areasReady.status === "ready" ||
      view.authorisations.some((entry) => entry.status !== "withdrawn"),
    insurance: activePolicies.length > 0,
    about:
      view.details.displayName.trim() !== "" &&
      view.details.headline.trim() !== "" &&
      view.details.bio.trim() !== "",
    review: submitted,
  };
  const current: WizardStep =
    wizardStepOf(requested) ??
    (submitted
      ? "review"
      : (WIZARD_STEPS.find((step) => step !== "review" && !done[step]) ??
        "review"));
  const steps: readonly StepItem[] = APPLICATION_STEPS.map((step) => {
    const wizard = wizardStepOf(step);
    return {
      step,
      state:
        wizard === current
          ? "current"
          : wizard === null || done[wizard]
            ? "done"
            : "todo",
      href: wizard === null ? null : stepHref(wizard),
    };
  });
  const position = WIZARD_STEPS.indexOf(current);
  const previous = position > 0 ? WIZARD_STEPS[position - 1] : null;
  const next =
    position < WIZARD_STEPS.length - 1 ? WIZARD_STEPS[position + 1] : null;
  const applicationDrafts =
    areas.status === "ready"
      ? areas.requests.filter((r) => r.origin === "application")
      : [];
  return (
    <ApplicantFrame
      title={submitted ? "Your submitted application" : "Your application"}
      titleId="professional-setup-title"
      area="application"
      steps={steps}
      stepNote={
        submitted
          ? // DEV-001 release 5: the headline, biography and photo stay open.
            "While Rosuno reviews your application you can still update your headline, about you and photo; nothing is shown to clients until you're approved and listed."
          : "What you add is kept. Nothing is sent to Rosuno until you submit."
      }
      kicker={`Step ${APPLICATION_STEPS.indexOf(current) + 1} of ${APPLICATION_STEPS.length}`}
    >
      <h2 className="h3">{STEP_TITLES[current].title}</h2>
      <p className="sm muted">{STEP_TITLES[current].lead}</p>
      {view.informationRequests.length > 0 ? (
        <Alert
          tone="warning"
          title="Rosuno asked for more information"
          role="status"
        >
          {/* DEV-001 release 5: the message as review staff wrote it (its
              line breaks kept, e.g. one requested correction per line). */}
          <Stack gap="tight">
            {view.informationRequests.map((request) => (
              <p key={request.requestedAt} className="rz-ap-ask">
                <LocalTime at={request.requestedAt} style="date" />
                {`: ${request.message}`}
              </p>
            ))}
          </Stack>
        </Alert>
      ) : null}
      {current === "licences" ? (
        <>
          {view.licenses.length === 0 ? null : (
            <ul className="rz-ap-recs">
              {view.licenses.map((license) => (
                <RecordRow
                  key={license.id}
                  title={`${license.jurisdiction} · ${license.licenseNumber}`}
                  detail={
                    <>
                      {license.effectiveFrom === ""
                        ? "Date admitted not stated"
                        : `Admitted ${calendarDateText(license.effectiveFrom)}`}
                      {license.observedStatus === null
                        ? null
                        : ` · Licensing authority status: ${license.observedStatus}`}
                      {license.waitlist ? (
                        <>
                          {" · "}
                          <Status tone="neutral">Waitlist</Status>
                        </>
                      ) : null}
                      {license.paused === true ? (
                        <>
                          {" · "}
                          <Status tone="neutral">Paused</Status>
                        </>
                      ) : null}
                      {claimHistoryText(license)}
                    </>
                  }
                  pill={claimPillOf(license, submitted)}
                />
              ))}
            </ul>
          )}
          {view.licenses.some((license) => license.waitlist) ? (
            <Text size="small" tone="muted">
              Waitlist: this jurisdiction isn&apos;t open on Rosuno yet. A
              licence there doesn&apos;t make you visible or bring requests
              until it opens.
            </Text>
          ) : null}
          {view.licenses.some((license) => license.paused === true) ? (
            <Text size="small" tone="muted">
              Paused: Rosuno isn&apos;t taking requests in this jurisdiction
              right now. A licence there doesn&apos;t make you visible or bring
              requests while it&apos;s paused.
            </Text>
          ) : null}
          {view.licenses
            .filter((license) => license.correctable === true)
            .map((license) => (
              <FlaggedClaim
                key={license.id}
                kind="license"
                title={`${license.jurisdiction} · ${license.licenseNumber}`}
                withdraw={
                  <WithdrawClaimForm
                    kind="license"
                    record={license.id}
                    title={`${license.jurisdiction} · ${license.licenseNumber}`}
                  />
                }
              >
                <LicenseForm
                  jurisdictions={view.jurisdictions}
                  replacing={license}
                />
              </FlaggedClaim>
            ))}
          {view.licenses
            .filter((license) => license.editable)
            .map((license) => (
              <Disclosure
                key={license.id}
                summary={`Edit ${license.jurisdiction} · ${license.licenseNumber}`}
              >
                <LicenseForm
                  jurisdictions={view.jurisdictions}
                  license={license}
                />
              </Disclosure>
            ))}
          {view.editable ? (
            view.jurisdictions.length === 0 ? (
              <Alert tone="warning" title="Licences can't be added yet">
                Rosuno hasn&apos;t opened any jurisdictions for licences yet.
                Please come back later.
              </Alert>
            ) : activeLicences.length === 0 ? (
              <LicenseForm jurisdictions={view.jurisdictions} />
            ) : (
              <StickyDisclosure summary="Add another licence">
                <LicenseForm jurisdictions={view.jurisdictions} />
              </StickyDisclosure>
            )
          ) : null}
        </>
      ) : null}
      {current === "practice-areas" ? (
        <>
          <Text tone="muted">
            Rosuno approves each practice area separately in each jurisdiction.
            An approval lets you offer that area on Rosuno; it isn&apos;t a
            licence or a specialist certification.
          </Text>
          {areas.status !== "ready" ? (
            <Text tone="muted">
              Your practice areas can&apos;t be shown right now.{" "}
              <a className="link" href="/attorney/practice-areas">
                Open your practice areas
              </a>
            </Text>
          ) : (
            <>
              {/* DEV-001 release 4 (UX plan WP2): the catalog picker right
                  in the step, then one card per area and jurisdiction. */}
              {view.editable && areas.canRequest ? (
                areas.jurisdictions.length === 0 ? (
                  <Alert tone="information" title="Add a licence first">
                    You choose practice areas in each jurisdiction where you
                    hold a licence, so add your licence first. Then every
                    practice area Rosuno offers there is yours to choose.{" "}
                    <a className="link" href={stepHref("licences")}>
                      Add a licence
                    </a>
                  </Alert>
                ) : areas.practiceAreas.length === 0 ? (
                  <Alert tone="information" title="Not available yet">
                    Rosuno hasn&apos;t configured practice areas yet. Please
                    come back later.
                  </Alert>
                ) : (
                  <CatalogPicker
                    jurisdictions={areas.jurisdictions.map((j) => ({
                      value: j.id,
                      label: j.name,
                    }))}
                    practiceAreas={areas.practiceAreas}
                    subcategories={areas.subcategories}
                    blocked={areas.startBlocked}
                    applicant
                    waitlisted={areas.jurisdictions
                      .filter((j) => j.waitlist)
                      .map((j) => j.id)}
                  />
                )
              ) : null}
              <h3 className="h4">Your practice areas</h3>
              <PracticeAreaCards
                view={areas}
                applicant={view.stage === "applicant"}
                readOnly={!view.editable}
              />
            </>
          )}
          {waitlisted.length === 0 ? null : (
            <WaitlistWarning drafts={waitlisted} />
          )}
          {areasReady.status === "incomplete" ? (
            <Alert tone="warning" title="Finish these practice areas">
              {areasReady.drafts
                .map((d) => `${d.practiceArea} (${d.jurisdiction})`)
                .join(", ")}{" "}
              still need a few details before you submit: the answers,
              acknowledgments or supporting documents Rosuno asks for.
            </Alert>
          ) : null}
        </>
      ) : null}
      {current === "insurance" ? (
        <>
          {/* DEV-001 release 5: each policy once, with the jurisdictions it
              covers (one claim each); withdrawn claims on their own lines. */}
          {view.insurance.length === 0 ? null : (
            <ul className="rz-ap-recs">
              {policyGroupsOf(activePolicies).map((group) => {
                const first = group[0];
                const verifications = group.map((r) => r.verification);
                return (
                  <RecordRow
                    key={group.map((r) => r.id).join("-")}
                    title={
                      first.policyReference === ""
                        ? first.carrierName
                        : `${first.carrierName} · ${first.policyReference}`
                    }
                    detail={
                      <>
                        {`Covers ${group.map((r) => r.jurisdiction).join(", ")} · ${policyDatesText(first)}`}
                        {group.some((r) => r.replacesId != null)
                          ? " · Corrected"
                          : null}
                      </>
                    }
                    pill={claimPill(
                      verifications.includes("needs_attention")
                        ? "needs_attention"
                        : verifications.every((v) => v === "source_checked")
                          ? "source_checked"
                          : "awaiting_review",
                      submitted,
                    )}
                  />
                );
              })}
              {view.insurance.filter(isWithdrawn).map((record) => (
                <RecordRow
                  key={record.id}
                  title={record.carrierName}
                  detail={
                    <>
                      {`${record.jurisdiction} · ${policyDatesText(record)}`}
                      {claimHistoryText(record)}
                    </>
                  }
                  pill={claimPillOf(record, submitted)}
                />
              ))}
            </ul>
          )}
          {view.insurance
            .filter((record) => record.correctable === true)
            .map((record) => (
              <FlaggedClaim
                key={record.id}
                kind="insurance"
                title={`${record.carrierName} · ${record.jurisdiction}`}
                withdraw={
                  <WithdrawClaimForm
                    kind="insurance"
                    record={record.id}
                    title={`${record.carrierName} · ${record.jurisdiction}`}
                  />
                }
              >
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
                  replacing={record}
                />
              </FlaggedClaim>
            ))}
          {view.insurance
            .filter((record) => record.editable)
            .map((record) => (
              <Disclosure
                key={record.id}
                summary={`Edit ${record.carrierName} · ${record.jurisdiction}`}
              >
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
                  record={record}
                />
              </Disclosure>
            ))}
          {view.editable && view.jurisdictions.length > 0 ? (
            activePolicies.length === 0 ? (
              <InsuranceForm
                jurisdictions={view.jurisdictions}
                currencies={currencyOptions()}
                several={licensedOptions}
              />
            ) : (
              <StickyDisclosure summary="Add another policy">
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
                  several={licensedOptions}
                />
              </StickyDisclosure>
            )
          ) : null}
        </>
      ) : null}
      {current === "about" ? (
        <>
          {view.detailsEditable ? (
            <ProfileEditor
              host
              displayName={view.details.displayName}
              headline={view.details.headline}
              bio={view.details.bio}
              yearsExperience={view.details.yearsExperience}
              yearsEditable={view.yearsEditable}
              nameEditable={view.nameEditable !== false}
              facts={previewFactsOf(view, areas, photo, null)}
              suggestedName={account?.name ?? null}
              continueHref={stepHref("review")}
            />
          ) : (
            <ul className="rz-ap-recs">
              <RecordRow
                title="Name shown to clients"
                detail={view.details.displayName || "Not added"}
              />
              <RecordRow
                title="Professional headline"
                detail={view.details.headline || "Not added"}
              />
              <RecordRow
                title="Years in practice"
                detail={view.details.yearsExperience || "Not added"}
              />
              <RecordRow
                title="About you"
                detail={view.details.bio || "Not added"}
              />
            </ul>
          )}
          <h3 className="h4">Profile photo</h3>
          <PhotoPanel view={view} photo={photo} />
        </>
      ) : null}
      {current === "review" ? (
        <>
          <ul className="rz-ap-summary">
            {account === null ? null : (
              <li>
                <span className="rz-ap-summary__t">
                  <span className="sm l-fw600">Your account</span>
                  <span className="sm muted">
                    {account.name === null
                      ? account.email
                      : `${account.name} · ${account.email}`}
                  </span>
                </span>
                <a className="link sm" href="/account">
                  View
                </a>
              </li>
            )}
            {(
              [
                [
                  "licences",
                  "Licences",
                  activeLicences.length === 0
                    ? "None added yet"
                    : activeLicences
                        .map((l) => `${l.jurisdiction} · ${l.licenseNumber}`)
                        .join("; "),
                ],
                [
                  "practice-areas",
                  "Practice areas",
                  areas.status !== "ready"
                    ? "Can't be shown right now"
                    : areas.memberships.length + applicationDrafts.length === 0
                      ? "None chosen yet"
                      : [
                          ...areas.memberships.map(
                            (m) => `${m.practiceArea} (${m.jurisdiction})`,
                          ),
                          ...applicationDrafts
                            .filter((r) => r.state === "draft")
                            .map(
                              (r) => `${r.practiceArea} (${r.jurisdiction})`,
                            ),
                        ].join("; "),
                ],
                [
                  "insurance",
                  "Insurance",
                  activePolicies.length === 0
                    ? "None added yet"
                    : policyGroupsOf(activePolicies)
                        .map(
                          (group) =>
                            `${group[0].carrierName} (${group.map((r) => r.jurisdiction).join(", ")})`,
                        )
                        .join("; "),
                ],
                [
                  "about",
                  "About you",
                  [
                    view.details.displayName || "Name not added",
                    view.details.headline || "headline not added",
                    view.details.yearsExperience === ""
                      ? "years in practice not added"
                      : `${view.details.yearsExperience} years in practice`,
                  ].join(" · "),
                ],
              ] as const
            ).map(([step, label, value]) => (
              <li key={step}>
                <span className="rz-ap-summary__t">
                  <span className="sm l-fw600">{label}</span>
                  <span className="sm muted">{value}</span>
                </span>
                <a className="link sm" href={stepHref(step)}>
                  {view.editable ? "Edit" : "View"}
                </a>
              </li>
            ))}
          </ul>
          <HowReviewWorks />
          {submitted ? (
            <Alert tone="information" title="Submitted" role="status">
              Your application is with Rosuno&apos;s review team. Your licences,
              insurance and practice areas can&apos;t be changed while it&apos;s
              under review; your headline, about you, photo, fees and weekly
              hours can. If anything more is needed, you&apos;ll see it here and
              by email.
            </Alert>
          ) : null}
          {view.editable && view.canSubmit ? (
            <>
              {view.hasLicenseClaim ? null : (
                <Alert tone="warning" title="No licence added yet">
                  Rosuno checks every licence with the licensing authority.
                  Without one, your application will most likely come back to
                  you for more information.
                </Alert>
              )}
              {waitlisted.length > 0 ? (
                <WaitlistWarning drafts={waitlisted} review />
              ) : areasReady.status === "incomplete" ? (
                <Alert tone="warning" title="Finish your practice areas first">
                  Complete these before you submit:{" "}
                  {areasReady.drafts
                    .map((d) => `${d.practiceArea} (${d.jurisdiction})`)
                    .join(", ")}
                  .{" "}
                  <a className="link" href={stepHref("practice-areas")}>
                    Finish them
                  </a>
                </Alert>
              ) : areasReady.status === "ready" ||
                areasReady.status === "unavailable" ? (
                // When the practice areas cannot be read here, submission
                // stays possible: the database checks every draft again.
                <SubmitApplicationForm
                  returned={view.informationRequests.length > 0}
                />
              ) : (
                <Alert tone="information" title="Choose a practice area first">
                  Your application needs at least one practice area.{" "}
                  <a className="link" href={stepHref("practice-areas")}>
                    Choose your practice areas
                  </a>
                  .
                </Alert>
              )}
            </>
          ) : null}
          {history.status === "ready" && history.events.length > 0 ? (
            <Disclosure summary="Application history">
              <ol className="rz-ap-hist">
                {history.events.map((event, index) => (
                  <li key={`${event.occurredAt}-${index}`}>
                    <span className="xs subtle">
                      <LocalTime at={event.occurredAt} />
                    </span>
                    <span className="sm">{historyText(event)}</span>
                  </li>
                ))}
              </ol>
            </Disclosure>
          ) : null}
        </>
      ) : null}
      <StepFooter
        back={
          previous === null
            ? undefined
            : { href: stepHref(previous), label: "Back" }
        }
        next={
          next === null ? undefined : (
            // DEV-001 pass 15c: guarded against unsaved changes on the step.
            <GuardedContinue
              done={done[current]}
              href={stepHref(next)}
              label={`Continue to ${STEP_TITLES[next].title.toLowerCase()}`}
            />
          )
        }
      />
    </ApplicantFrame>
  );
}

// DEV-001 pass 15c: application drafts in a jurisdiction Rosuno has not
// opened yet can't be sent with the application (the database refuses the
// whole submission), so the steps say so before submission, plainly, with
// what to do: open the draft and withdraw it, then request it again once
// the jurisdiction opens.
function WaitlistWarning({
  drafts,
  review = false,
}: {
  readonly drafts: readonly {
    readonly id: string;
    readonly practiceArea: string;
    readonly jurisdiction: string;
  }[];
  readonly review?: boolean;
}) {
  return (
    <Alert
      tone="warning"
      title={
        review ? "Your application can't be sent yet" : "Not open on Rosuno yet"
      }
    >
      <p>
        Rosuno isn&apos;t open in{" "}
        {[...new Set(drafts.map((d) => d.jurisdiction))].join(", ")} yet, so
        these practice areas can&apos;t be sent with your application. Open each
        one and withdraw it to submit now; you can request it again once Rosuno
        opens there.
      </p>
      <ul className="rz-ap-waitlist">
        {drafts.map((draft) => (
          <li key={draft.id}>
            <a
              className="link sm"
              href={`/attorney/practice-areas/requests/${draft.id}`}
            >
              {`${draft.practiceArea} (${draft.jurisdiction})`}
            </a>
          </li>
        ))}
      </ul>
    </Alert>
  );
}

// DEV-001 release 4: what keeps the profile unlisted in one jurisdiction,
// from the listing readiness read, each fact in plain words with its next
// action; nothing is guessed when the read could not answer.
// DEV-001 release 5: a paused jurisdiction (restricted or suspended) is the
// read's own paused fact.
function ListingGaps({
  readiness,
  jurisdiction,
  licenseNumber,
}: {
  readonly readiness: JurisdictionReadiness | null;
  readonly jurisdiction: string;
  readonly licenseNumber: (id: string) => string | null;
}) {
  if (readiness === null) {
    return (
      <span className="xs muted">
        What’s missing could not be checked right now.
      </span>
    );
  }
  return (
    <ul className="aw-gaps">
      {listingGapsOf(readiness).map((gap, index) => {
        const text = gapText(gap, {
          jurisdiction,
          approved: true,
          licenseNumber,
        });
        return (
          <li key={index}>
            <span className="xs">{text.title}</span>
            <span className="xs muted">
              {` ${text.detail}`}
              {text.href === null || text.action === null ? null : (
                <>
                  {" "}
                  <a className="link" href={text.href}>
                    {text.action}
                  </a>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// The profile photo: the attorney's own photo and its state, the upload
// with the configured acknowledgment when uploads are offered, and removal.
function PhotoPanel({
  view,
  photo,
}: {
  readonly view: ReadyView;
  readonly photo: Awaited<ReturnType<typeof resolveOwnPhoto>>;
}) {
  if (photo.status !== "ready") {
    return (
      <Text tone="muted">
        {photo.status === "unavailable"
          ? "Your profile photo could not be read right now."
          : "Profile photos are not available for this account."}
      </Text>
    );
  }
  return (
    <>
      <div className="row l-g14-mt12-fwrwrap">
        <div className="rz-photo-preview">
          <AttorneyPortrait
            name={view.details.displayName}
            photoUrl={photo.photo?.path ?? null}
          />
        </div>
        <Stack gap="tight">
          {photo.photo === null ? (
            <Text tone="muted">No profile photo yet.</Text>
          ) : (
            <Status tone={PHOTO_STATES[photo.photo.state].tone}>
              {PHOTO_STATES[photo.photo.state].label}
            </Status>
          )}
          {photo.photo?.state === "published" ? (
            <Text size="small" tone="muted">
              Shown on your public profile and directory card wherever your
              profile is listed.
            </Text>
          ) : photo.photo?.state === "pending_review" ? (
            <Text size="small" tone="muted">
              Only you and Rosuno review staff can see it until it is approved.
            </Text>
          ) : photo.photo?.state === "rejected" ? (
            <Text size="small" tone="muted">
              It is not shown to anyone else. You can upload another photo.
            </Text>
          ) : null}
        </Stack>
      </div>
      {photo.configuration.outcome !== "selected" ? (
        <Text tone="muted">
          Profile photos are not available on Rosuno yet. Your profile shows
          your initials.
        </Text>
      ) : (
        <>
          {photo.configuration.reviewRequired ? (
            <Text size="small" tone="muted">
              Rosuno review staff check each photo before it is shown to anyone
              else.
            </Text>
          ) : null}
          <PhotoUploadForm
            acknowledgment={photo.configuration.acknowledgmentText}
            replacing={photo.photo !== null}
          />
        </>
      )}
      {photo.photo === null ? null : <PhotoRemoveForm />}
    </>
  );
}

export default async function ProfessionalSetupPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly step?: string | string[] }>;
}) {
  // Setup belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/professional");
  const view = await resolveProfessionalSetup(ATTORNEY_PROFESSIONAL_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Professional setup is available only to a signed-in account with an
          attorney application.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fprofessional"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "no-application") {
    return (
      <GateFrame title="Start an application first">
        <Text tone="muted">
          This account has no attorney application yet. Start one, then return
          here to add your professional details.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href="/attorney/apply">
            Attorney application
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Professional setup not available">
        <Alert tone="warning" title="Not available" role="status">
          Professional setup is not available for this account. Any other access
          the account has is unchanged.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status === "unavailable") {
    return (
      <GateFrame title="Professional setup unavailable">
        <Alert tone="error" title="Setup could not be opened" role="alert">
          Professional setup could not be opened right now, and nothing can be
          changed until it can. Please try again later.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/attorney/dashboard">
            Attorney workspace
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  // DEV-001 pass 5: the practice areas (summary and application rule) and
  // the profile photo. DEV-001 pass 11: and the application history.
  const [areas, photo, history] = await Promise.all([
    resolvePracticeAreaOverview(PRACTICE_AREA_SOURCES),
    resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, view.attorneyId),
    resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  // DEV-001 release 4: before approval, the guided application. DEV-001
  // pass 15c: with the account's own name and email address (the
  // centralized account standing, read through the request's own session).
  if (view.stage !== "approved") {
    const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES);
    return (
      <ApplicationWizard
        view={view}
        areas={areas}
        photo={photo}
        history={history}
        requested={(await searchParams).step}
        account={
          standing.status === "ready"
            ? { name: standing.displayName, email: standing.email }
            : null
        }
      />
    );
  }
  const applicationDrafts =
    areas.status === "ready"
      ? areas.requests.filter(
          (r) => r.state === "draft" && r.origin === "application",
        )
      : [];
  // After approval: whether the public profile is listed in each licensed
  // jurisdiction (the public read a visitor's page makes), and what remains.
  const licensed = [
    ...new Map(
      view.licenses
        .filter((license) => !isWithdrawn(license))
        .map((license) => [license.jurisdictionId, license.jurisdiction]),
    ),
  ];
  const listings = await Promise.all(
    licensed.map(async ([jurisdictionId, jurisdiction]) => {
      const profile = await resolveAttorneyProfile(
        DISCOVERY_SOURCES,
        view.attorneyId,
        jurisdictionId,
      );
      return {
        jurisdictionId,
        jurisdiction,
        listed: profile.status === "ready",
        profile,
      };
    }),
  );
  // DEV-001 pass 11 (A-PROF-2): the card as the directory shows it, from
  // the first jurisdiction where the profile is listed.
  const shown = listings.find((listing) => listing.listed) ?? null;
  const preview =
    shown !== null && shown.profile.status === "ready"
      ? {
          jurisdiction: shown.jurisdiction,
          jurisdictionId: shown.jurisdictionId,
          view: shown.profile,
          photoUrl:
            (
              await resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [
                view.attorneyId,
              ])
            ).get(view.attorneyId) ?? null,
        }
      : null;
  // DEV-001 release 4: and the listing readiness (what keeps each
  // jurisdiction unlisted, by the directory's own rule).
  const [offers, schedule, readiness] = await Promise.all([
    resolveAttorneyOffers(OFFER_SOURCES),
    resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),
    resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  const readinessOf = (jurisdictionId: string) =>
    readiness.status === "ready"
      ? (readiness.rows.find((row) => row.jurisdictionId === jurisdictionId) ??
        null)
      : null;
  const licenseNumber = (id: string) =>
    view.licenses.find((license) => license.id === id)?.licenseNumber ?? null;
  const toFinish = [
    {
      label: "Set your fees",
      href: "/attorney/offers",
      done: offers.status === "ready" && offers.current.length > 0,
      known: offers.status === "ready",
    },
    {
      label: "Add weekly hours",
      href: "/attorney/schedule",
      done: schedule.status === "ready" && schedule.rules.length > 0,
      known: schedule.status === "ready",
    },
    {
      label: "Turn on Talk Now (optional)",
      href: "/attorney/schedule",
      done: schedule.status === "ready" && schedule.instant?.on === true,
      known: schedule.status === "ready",
    },
  ];
  return (
    <AttorneyWorkspace
      section="profile"
      titleId="professional-setup-title"
      title="Public profile"
      description="What clients see on Rosuno"
      width="medium"
      pages={{
        label: "Public profile pages",
        links: PROFILE_PAGES,
        current: "/attorney/professional",
      }}
    >
      <Card id="professional-details-title" title="Profile details">
        {view.detailsEditable ? (
          <>
            {view.yearsEditable ? null : (
              <Text tone="muted">
                {`Your display name, headline, and biography can be updated. Years of experience (${view.details.yearsExperience || "not provided"}) was reviewed and stays as recorded.`}
              </Text>
            )}
            <ProfileEditor
              displayName={view.details.displayName}
              headline={view.details.headline}
              bio={view.details.bio}
              yearsExperience={view.details.yearsExperience}
              yearsEditable={view.yearsEditable}
              facts={previewFactsOf(view, areas, photo, preview)}
            />
          </>
        ) : (
          <Table id="profile-details" caption="Profile details">
            <tbody>
              <tr>
                <th scope="row">Display name</th>
                <td>{view.details.displayName || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Headline</th>
                <td>{view.details.headline || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Years of experience</th>
                <td>{view.details.yearsExperience || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Biography</th>
                <td>{view.details.bio || "Not provided"}</td>
              </tr>
            </tbody>
          </Table>
        )}
      </Card>

      <Card id="professional-listing-title" title="Listing and what to finish">
        {listings.length === 0 ? (
          <Text tone="muted">
            No licence is recorded, so the profile is not listed anywhere.
          </Text>
        ) : (
          <ul className="w-feed">
            {listings.map((listing) => (
              <li key={listing.jurisdictionId}>
                <span
                  className={listing.listed ? "w-fd ok" : "w-fd hold"}
                  aria-hidden="true"
                ></span>
                <span className="col grow l-g0-minw0">
                  <span className="sm">
                    {listing.listed
                      ? `Listed in ${listing.jurisdiction}`
                      : `Not listed yet in ${listing.jurisdiction}`}
                  </span>
                  {listing.listed ? null : (
                    <ListingGaps
                      readiness={readinessOf(listing.jurisdictionId)}
                      jurisdiction={listing.jurisdiction}
                      licenseNumber={licenseNumber}
                    />
                  )}
                </span>
                {listing.listed ? (
                  <a
                    className="link xs"
                    href={`/attorneys/${view.attorneyId}?jurisdiction=${listing.jurisdictionId}`}
                  >
                    View your public profile
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="lbl aw-perf-ledger">To finish</p>
        <ul className="w-feed">
          {toFinish.map((item) => (
            <li key={item.label}>
              <span
                className={item.done ? "w-fd ok" : "w-fd hold"}
                aria-hidden="true"
              ></span>
              <span className="col grow l-g0-minw0">
                <span className="sm">{item.label}</span>
                <span className="xs muted">
                  {!item.known
                    ? "Could not be checked right now"
                    : item.done
                      ? "Done"
                      : "Not done yet"}
                </span>
              </span>
              <a className="link xs" href={item.href}>
                {item.done ? "Review" : "Open"}
              </a>
            </li>
          ))}
        </ul>
      </Card>
      <Card id="professional-photo-title" title="Profile photo">
        <PhotoPanel view={view} photo={photo} />
      </Card>

      {/* DEV-001 release 4 (pass 14b): the application history, where the
          application stands and the licence and insurance claims are on
          Compliance & readiness, in plain words. */}
      <Card
        id="professional-records-title"
        title="Licences, insurance and your application"
        link={{ href: "/attorney/compliance", label: "Open" }}
      >
        <Text tone="muted">
          Your licences, insurance, review history and where you&rsquo;re listed
          are on Compliance &amp; readiness.
        </Text>
        {/* DEV-001 release 5 (the owner's directive): an approved attorney
            declares another licensed jurisdiction here, and insurance for
            it; each is a claim for Rosuno to verify and changes no existing
            listing. */}
        {view.canAddClaims === true ? (
          <div id="add-claims">
            <Stack gap="tight">
              <Text size="small" tone="muted">
                A new licence goes to Rosuno for verification. Where you&apos;re
                listed now doesn&apos;t change; you appear in the new
                jurisdiction once the licence is verified, a practice area is
                approved there and Rosuno is open there.{" "}
                <span className="ph">[per verification policy]</span>
              </Text>
              {/* DEV-001 release 5: a licence or policy Rosuno hasn't
                  checked yet can still be corrected (a typo in a claim added
                  after approval); once checked it stays as recorded. */}
              {view.licenses.some((license) => license.editable) ||
              view.insurance.some((record) => record.editable) ? (
                <Text size="small" tone="muted">
                  Until Rosuno has checked a licence or policy, you can correct
                  it here.
                </Text>
              ) : null}
              {view.licenses
                .filter((license) => license.editable)
                .map((license) => (
                  <Disclosure
                    key={license.id}
                    summary={`Edit ${license.jurisdiction} · ${license.licenseNumber}`}
                  >
                    <LicenseForm
                      jurisdictions={view.jurisdictions}
                      license={license}
                    />
                  </Disclosure>
                ))}
              {view.insurance
                .filter((record) => record.editable)
                .map((record) => (
                  <Disclosure
                    key={record.id}
                    summary={`Edit ${record.carrierName} · ${record.jurisdiction}`}
                  >
                    <InsuranceForm
                      jurisdictions={view.jurisdictions}
                      currencies={currencyOptions()}
                      record={record}
                    />
                  </Disclosure>
                ))}
              <StickyDisclosure summary="Add a licence">
                <LicenseForm jurisdictions={view.jurisdictions} />
              </StickyDisclosure>
              <StickyDisclosure summary="Add insurance">
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
                  several={[
                    ...new Map(
                      view.licenses
                        .filter((license) => !isWithdrawn(license))
                        .map((license) => [
                          license.jurisdictionId,
                          {
                            value: license.jurisdictionId,
                            label: license.jurisdiction,
                          },
                        ]),
                    ).values(),
                  ]}
                />
              </StickyDisclosure>
            </Stack>
          </div>
        ) : null}
      </Card>

      <Card
        id="professional-areas-title"
        title="Practice areas"
        link={{ href: "/attorney/practice-areas", label: "Manage" }}
      >
        <Text tone="muted">
          Rosuno approval lets you offer a practice area on Rosuno in one
          jurisdiction. It is not a licence and not a specialist certification.
        </Text>
        {areas.status !== "ready" ? (
          <Text tone="muted">Practice areas could not be read right now.</Text>
        ) : areas.memberships.length === 0 && applicationDrafts.length === 0 ? (
          <Text tone="muted">No practice areas requested yet.</Text>
        ) : (
          <Text tone="muted">
            {[
              ...Object.entries(
                areas.memberships.reduce<Record<string, number>>(
                  (counts, m) => ({
                    ...counts,
                    [m.status]: (counts[m.status] ?? 0) + 1,
                  }),
                  {},
                ),
              ).map(
                ([status, n]) =>
                  `${n} ${AREA_SUMMARY[status] ?? AREA_SUMMARY.other}`,
              ),
              ...(applicationDrafts.length === 0
                ? []
                : [
                    `${applicationDrafts.length} draft (sent with the application)`,
                  ]),
            ].join(" · ")}
          </Text>
        )}
        <Cluster>
          <ButtonLink variant="secondary" href="/attorney/practice-areas">
            Open Practice Areas &amp; Specializations
          </ButtonLink>
        </Cluster>
      </Card>

      <Cluster>
        <ButtonLink variant="tertiary" href="/attorney/dashboard">
          Back to Overview
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
