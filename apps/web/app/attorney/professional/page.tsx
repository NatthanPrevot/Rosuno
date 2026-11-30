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
} from "../../../src/application/practice-areas.ts";
import {
  listingGapsOf,
  type JurisdictionReadiness,
} from "../../../src/application/listing-readiness.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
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
  const jurisdictions = [
    ...new Set(view.licenses.map((license) => license.jurisdiction)),
  ];
  const jurisdiction =
    listed?.jurisdiction ?? jurisdictions[0] ?? "your jurisdiction";
  const jurisdictionId =
    listed?.jurisdictionId ?? view.licenses[0]?.jurisdictionId ?? null;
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
}: {
  readonly view: ReadyView;
  readonly areas: Awaited<ReturnType<typeof resolvePracticeAreaOverview>>;
  readonly photo: Awaited<ReturnType<typeof resolveOwnPhoto>>;
  readonly history: Awaited<ReturnType<typeof resolveApplicationHistory>>;
  readonly requested: unknown;
}) {
  const submitted = view.stage !== "applicant";
  const areasReady = applicationAreasFrom(areas);
  const done: Readonly<Record<WizardStep, boolean>> = {
    licences: view.licenses.length > 0,
    "practice-areas":
      areasReady.status === "ready" ||
      view.authorisations.some((entry) => entry.status !== "withdrawn"),
    insurance: view.insurance.length > 0,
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
          ? "Submitted applications can't be changed while Rosuno reviews them."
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
          <Stack gap="tight">
            {view.informationRequests.map((request) => (
              <Text key={request.requestedAt}>
                <LocalTime at={request.requestedAt} style="date" />
                {`: ${request.message}`}
              </Text>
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
                    </>
                  }
                  pill={claimPill(license.verification, submitted)}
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
            ) : view.licenses.length === 0 ? (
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
                    Practice areas are requested in each jurisdiction where you
                    hold a licence.{" "}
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
          {areasReady.status === "incomplete" ? (
            <Alert tone="warning" title="Finish these practice areas">
              {areasReady.drafts
                .map((d) => `${d.practiceArea} (${d.jurisdiction})`)
                .join(", ")}{" "}
              still need a few details before you submit.
            </Alert>
          ) : null}
        </>
      ) : null}
      {current === "insurance" ? (
        <>
          {view.insurance.length === 0 ? null : (
            <ul className="rz-ap-recs">
              {view.insurance.map((record) => (
                <RecordRow
                  key={record.id}
                  title={record.carrierName}
                  detail={
                    record.coverageFrom || record.coverageUntil
                      ? `${record.jurisdiction} · ${
                          record.coverageFrom
                            ? calendarDateText(record.coverageFrom)
                            : "start not stated"
                        } to ${
                          record.coverageUntil
                            ? calendarDateText(record.coverageUntil)
                            : "end not stated"
                        }`
                      : `${record.jurisdiction} · dates not stated`
                  }
                  pill={claimPill(record.verification, submitted)}
                />
              ))}
            </ul>
          )}
          {view.insurance
            .filter((record) => record.editable)
            .map((record) => (
              <Disclosure
                key={record.id}
                summary={`Edit ${record.carrierName}`}
              >
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
                  record={record}
                />
              </Disclosure>
            ))}
          {view.editable && view.jurisdictions.length > 0 ? (
            view.insurance.length === 0 ? (
              <InsuranceForm
                jurisdictions={view.jurisdictions}
                currencies={currencyOptions()}
              />
            ) : (
              <StickyDisclosure summary="Add another policy">
                <InsuranceForm
                  jurisdictions={view.jurisdictions}
                  currencies={currencyOptions()}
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
              facts={previewFactsOf(view, areas, photo, null)}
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
            {(
              [
                [
                  "licences",
                  "Licences",
                  view.licenses.length === 0
                    ? "None added yet"
                    : view.licenses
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
                  view.insurance.length === 0
                    ? "None added yet"
                    : view.insurance
                        .map((r) => `${r.carrierName} (${r.jurisdiction})`)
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
              Your application is with Rosuno&apos;s review team. Your details
              can&apos;t be changed while it&apos;s under review; if anything
              more is needed, you&apos;ll see it here and by email.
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
              {areasReady.status === "incomplete" ? (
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
            <ButtonLink
              variant={done[current] ? "primary" : "secondary"}
              href={stepHref(next)}
            >
              {`Continue to ${STEP_TITLES[next].title.toLowerCase()}`}
            </ButtonLink>
          )
        }
      />
    </ApplicantFrame>
  );
}

// DEV-001 release 4: what keeps the profile unlisted in one jurisdiction,
// from the listing readiness read, each fact in plain words with its next
// action; nothing is guessed when the read could not answer.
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
  // DEV-001 release 4: before approval, the guided application.
  if (view.stage !== "approved") {
    return (
      <ApplicationWizard
        view={view}
        areas={areas}
        photo={photo}
        history={history}
        requested={(await searchParams).step}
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
      view.licenses.map((license) => [
        license.jurisdictionId,
        license.jurisdiction,
      ]),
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
  const checked = [...view.licenses, ...view.insurance];
  const evidenceSummary =
    checked.length === 0
      ? "No claims yet"
      : `${checked.filter((c) => c.verification === "source_checked").length} of ${checked.length} claims have a recorded source check`;
  return (
    <AttorneyWorkspace
      section="profile"
      titleId="professional-setup-title"
      title="Public profile"
      description="Your profile details, licences and insurance as Rosuno reviewed them"
      width="medium"
      pages={{
        label: "Public profile pages",
        links: PROFILE_PAGES,
        current: "/attorney/professional",
      }}
    >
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

      <Card id="professional-history-title" title="Application history">
        {history.status !== "ready" ? (
          <Text tone="muted">
            Your application history could not be shown right now.
          </Text>
        ) : history.events.length === 0 ? (
          <Text tone="muted">Nothing has been submitted yet.</Text>
        ) : (
          <>
            <ol className="aw-hist">
              {history.events.map((event, index) => (
                <li key={`${event.occurredAt}-${index}`}>
                  <span className="xs subtle">
                    <LocalTime at={event.occurredAt} />
                  </span>
                  <span className="sm">{historyText(event)}</span>
                </li>
              ))}
            </ol>
            {history.more ? (
              <p className="xs subtle">Only the newest 50 steps are shown.</p>
            ) : null}
          </>
        )}
      </Card>
      <Card
        id="professional-standing-title"
        title="Where your application stands"
      >
        <Table
          id="professional-readiness"
          caption="Where your application stands"
        >
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Current state</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Account access</th>
              <td>
                <Status tone="success">Active</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Application stage</th>
              <td>
                <Status tone="neutral">{STAGE_LABELS[view.stage]}</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Verification evidence</th>
              <td>
                <Status tone="neutral">{evidenceSummary}</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Current eligibility</th>
              <td>
                {view.eligibility.length === 0 ? (
                  <Status tone="warning">Not determined</Status>
                ) : (
                  <Stack gap="tight">
                    {view.eligibility.map((entry) => (
                      <Status
                        key={`${entry.jurisdiction}-${entry.context}`}
                        tone={ELIGIBILITY[entry.result].tone}
                      >
                        {`${entry.jurisdiction}, ${entry.context}: ${ELIGIBILITY[entry.result].label} on `}
                        <LocalTime at={entry.evaluatedAt} style="date" />
                      </Status>
                    ))}
                  </Stack>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Marketplace and scheduling</th>
              <td>
                <Status
                  tone={
                    listings.some((listing) => listing.listed)
                      ? "success"
                      : "warning"
                  }
                >
                  {listings.some((listing) => listing.listed)
                    ? `Listed in ${listings
                        .filter((listing) => listing.listed)
                        .map((listing) => listing.jurisdiction)
                        .join(", ")}`
                    : "Not listed yet"}
                </Status>
              </td>
            </tr>
          </tbody>
        </Table>
        <Alert tone="information" title="Each of these is a separate fact">
          An approved profile stage is not verification, a recorded source check
          is not eligibility, and eligibility does not make you bookable or
          visible to clients. Recorded eligibility is a dated staff
          determination, not a live status.
        </Alert>
        {view.editable ? null : (
          <Alert tone="information" title="Claims are with review staff">
            While your application is under review or after a decision, claims
            cannot be changed here. Review staff will ask if anything more is
            needed.
          </Alert>
        )}
      </Card>

      <Card id="professional-photo-title" title="Profile photo">
        <PhotoPanel view={view} photo={photo} />
      </Card>

      <Card id="professional-licenses-title" title="License claims">
        {view.licenses.length === 0 ? (
          <Text tone="muted">No license claims yet.</Text>
        ) : (
          <Table id="license-claims" caption="License claims">
            <thead>
              <tr>
                <th scope="col">Jurisdiction</th>
                <th scope="col">Number</th>
                <th scope="col">Verification</th>
                <th scope="col">Status reported by source</th>
              </tr>
            </thead>
            <tbody>
              {view.licenses.map((license) => (
                <tr key={license.id}>
                  <td>
                    {license.jurisdiction}
                    {license.waitlist ? (
                      <>
                        {" "}
                        <Status tone="neutral">Waitlist</Status>
                      </>
                    ) : null}
                  </td>
                  <td>{license.licenseNumber}</td>
                  <td>
                    <Status tone={VERIFICATION[license.verification].tone}>
                      {VERIFICATION[license.verification].label}
                    </Status>
                  </td>
                  <td>{license.observedStatus ?? "Not yet checked"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {view.licenses.some((license) => license.waitlist) ? (
          <Text size="small" tone="muted">
            Waitlist: this jurisdiction is not open yet. A licence there gives
            no marketplace visibility, referrals or consultations until it
            opens.
          </Text>
        ) : null}
        {view.licenses
          .filter((license) => license.editable)
          .map((license) => (
            <Disclosure
              key={license.id}
              summary={`Edit license ${license.licenseNumber}`}
            >
              <LicenseForm
                jurisdictions={view.jurisdictions}
                license={license}
              />
            </Disclosure>
          ))}
        {view.editable ? (
          view.jurisdictions.length === 0 ? (
            <Alert tone="warning" title="No jurisdictions are configured">
              License claims can be added once Rosuno configures licensing
              jurisdictions.
            </Alert>
          ) : (
            <StickyDisclosure
              summary="Add a license claim"
              open={view.licenses.length === 0}
            >
              <LicenseForm jurisdictions={view.jurisdictions} />
            </StickyDisclosure>
          )
        ) : null}
      </Card>

      <Card id="professional-insurance-title" title="Insurance claims">
        {view.insurance.length === 0 ? (
          <Text tone="muted">No insurance claims yet.</Text>
        ) : (
          <Table id="insurance-claims" caption="Insurance claims">
            <thead>
              <tr>
                <th scope="col">Jurisdiction</th>
                <th scope="col">Insurer</th>
                <th scope="col">Coverage</th>
                <th scope="col">Verification</th>
              </tr>
            </thead>
            <tbody>
              {view.insurance.map((record) => (
                <tr key={record.id}>
                  <td>{record.jurisdiction}</td>
                  <td>{record.carrierName}</td>
                  <td>
                    {record.coverageFrom || record.coverageUntil
                      ? `${record.coverageFrom ? calendarDateText(record.coverageFrom) : "?"} to ${record.coverageUntil ? calendarDateText(record.coverageUntil) : "?"}`
                      : "Dates not stated"}
                  </td>
                  <td>
                    <Status tone={VERIFICATION[record.verification].tone}>
                      {VERIFICATION[record.verification].label}
                    </Status>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {view.insurance
          .filter((record) => record.editable)
          .map((record) => (
            <Disclosure
              key={record.id}
              summary={`Edit insurance with ${record.carrierName}`}
            >
              <InsuranceForm
                jurisdictions={view.jurisdictions}
                currencies={currencyOptions()}
                record={record}
              />
            </Disclosure>
          ))}
        {view.editable && view.jurisdictions.length > 0 ? (
          <StickyDisclosure summary="Add an insurance claim">
            <InsuranceForm
              jurisdictions={view.jurisdictions}
              currencies={currencyOptions()}
            />
          </StickyDisclosure>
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
