// The attorney application status (DEV-001).
//
// Rendered on the server for every request and never indexed. The attorney
// step-up gate runs first, as on every attorney page. Then the centralized
// account standing (src/application/workspace-routing.ts) reads, through the
// request's own session, the account's own Attorney Profile lifecycle stage
// and, in the applicant stage, the staff requests for more information (the
// existing P3-003 exact-key read), and the page shows the one fixed state
// that results, in the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8,
// Apply.dc.html, application status): the application in progress, more
// information needed (each request as written for the applicant), under
// review, or approved; a suspended or removed profile sees the frame's own
// panel without workspace navigation. The page only reads: it changes
// nothing, reads no route parameter, query, header or cookie of its own, and
// each linked page decides its own access. Every stage is a record stage
// only: approval of the application is not verification, eligibility or
// bookability, which are tracked separately.
//
// DEV-001 release 4 (UX plan WP1 1.1 and 1.8): the applicant hub, in the
// design's application frame with the applicant's own navigation (the
// attorney workspace's Overview sends every attorney who is not approved
// here): the design's progress line, then its status cards, each with its
// pill and next action, from existing reads only: the application (the
// standing above and the application history), verification (each licence
// and insurance policy with its recorded check, from the professional
// setup read), practice areas (each area and jurisdiction, from the
// practice-area overview), setup (the attorney's own weekly hours, which
// an applicant may already set, and fees, which open once approved) and
// Talk Now (its state once approved). A card whose read is unavailable says
// so; nothing is claimed.
//
// DEV-001 release 4 (pass 15c; the owner's directive): the setup card no
// longer shows "Locked" to an applicant: weekly hours and time off can be
// set now (the schedule read is made at every stage), and fees say plainly
// that they open after approval.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30): a declined
// application (a removed profile whose removal was the review's decline)
// shows that it wasn't approved, the date and the message review staff
// wrote, and that applying again goes through Rosuno support; fees can be
// prepared before approval (shown to nobody until the profile is listed),
// so the setup card offers them at every stage, and Talk Now still waits
// for approval and listing.
//
// DEV-001 release 5, pass 16b (the owner's directive: a restricted
// applicant workspace with status and next steps, where the applicant
// prepares the profile): before approval the page is the applicant's
// Overview, the landing of a sent application: the status cards, then
// "Prepare your profile" (id prepare): the headline and biography in the
// profile editor with its live preview of the real directory card and
// public profile page (the name and years in practice are the
// application's, shown, not edited here), the photo, fees and weekly hours,
// each offered exactly as its own read answers (an item the server doesn't
// allow at this stage is shown locked, with why), and nothing in it says or
// suggests the profile is public: the editor marks it "Not shown to
// clients yet" and the section says clients see none of it until approval
// and listing. The setup card is shown once approved, as before.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveOwnPhoto } from "../../../src/application/attorney-photo.ts";
import {
  resolveApplicationHistory,
  resolveListingReadiness,
  resolveProfessionalSetup,
  type ClaimVerification,
} from "../../../src/application/attorney-professional.ts";
import {
  hasWeeklyHours,
  resolveAttorneySchedule,
} from "../../../src/application/attorney-schedule.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import type { ReadinessRecord } from "../../../src/application/listing-readiness.ts";
import { resolvePracticeAreaOverview } from "../../../src/application/practice-areas.ts";
import {
  ATTORNEY_STANDING_LABELS,
  resolveAccountStanding,
  signInPathTo,
  type AttorneyStanding,
} from "../../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_WITH_REQUESTS } from "../../../src/infrastructure/identity/account-standing-source.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  ApplicantFrame,
  RecordRow,
  StatusPill,
} from "../../../src/presentation/applicant-frame.tsx";
import { AttorneyGate } from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
  type Tone,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  areaShownText,
  MEMBERSHIP_LABELS,
} from "../../../src/presentation/practice-area-labels.ts";
import { previewFactsOf } from "../../../src/presentation/preview-facts.ts";
import { attorneyTwoStepState, requireSteppedUp } from "../../account/gate.ts";
import { PhotoPanel, ProfileEditor } from "../professional/forms.tsx";

export const metadata: Metadata = {
  title: "Attorney application status",
  robots: { index: false, follow: false },
};

type Stage = "in-progress" | "more-information" | "under-review" | "approved";

type LifeState = "done" | "cur" | "warn" | "next";

// The design's six steps for each stage the hub admits: the application,
// its review and outcome, then verification, setup and readiness, which
// approval never completes on its own.
function stepsOf(
  stage: Stage,
  setupDone: boolean,
): readonly {
  readonly title: string;
  readonly detail: string;
  readonly state: LifeState;
}[] {
  const prepared = stage === "under-review" || stage === "approved";
  return [
    {
      title: "Application started",
      detail: "Your attorney profile is on record",
      state: "done",
    },
    stage === "more-information"
      ? {
          title: "Information required",
          detail: "Waiting on you",
          state: "warn",
        }
      : {
          title: prepared ? "Submitted" : "Add and submit",
          detail: prepared
            ? "Your details are with Rosuno"
            : "The five sections of your application",
          state: prepared ? "done" : "cur",
        },
    {
      title: "Under review",
      detail: "Rosuno reviews your application",
      state:
        stage === "under-review"
          ? "cur"
          : stage === "approved"
            ? "done"
            : "next",
    },
    {
      title: "Outcome",
      detail: stage === "approved" ? "Approved" : "After review",
      state: stage === "approved" ? "done" : "next",
    },
    {
      title: "Setup",
      detail: "Fees and weekly hours",
      state:
        stage === "approved" ? (setupDone ? "done" : "cur") : ("next" as const),
    },
    {
      title: "Readiness",
      detail: "Nothing goes live automatically",
      state: "next",
    },
  ];
}

const MARKS: Readonly<Record<LifeState, string | null>> = Object.freeze({
  done: "✓",
  cur: null,
  warn: "!",
  next: null,
});

const SUBTITLES: Readonly<Record<Stage, string>> = Object.freeze({
  "in-progress":
    "Finish the five sections of your application, then submit. Nothing is sent to Rosuno until you do.",
  "more-information":
    "Rosuno's review team asked for more information. Your review continues once you update and resubmit your application.",
  "under-review":
    "Your application is with Rosuno's review team. We'll email you at each step.",
  approved:
    "Next: set your fees and weekly hours so clients can book you. You appear to clients once you're verified and eligible in a jurisdiction.",
});

const SEPARATE_TRACKS =
  "Application, verification, eligibility, setup and Talk Now readiness are tracked separately — approval of the application alone doesn’t make you visible to clients. Timelines aren’t promised.";

function Gate({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-application-status-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

function ReturnHome() {
  return (
    <ButtonLink variant="tertiary" href="/">
      Return to the home page
    </ButtonLink>
  );
}

// One of the design's status cards.
function Track({
  index,
  name,
  title,
  pill,
  wide = false,
  note,
  children,
}: {
  readonly index: number;
  readonly name: string;
  readonly title: string;
  readonly pill: ReactNode;
  readonly wide?: boolean;
  readonly note: ReactNode;
  readonly children: ReactNode;
}) {
  const id = `status-track-${index}`;
  return (
    <section
      className={
        wide ? "panel rz-ap-track rz-ap-track--wide" : "panel rz-ap-track"
      }
      aria-labelledby={id}
    >
      <div className="row between rz-ap-track__head">
        <span className="rz-ap-track__name">
          <span className="xs subtle">{`${index} · ${name}`}</span>
          <h2 className="h4" id={id}>
            {title}
          </h2>
        </span>
        {pill}
      </div>
      <ul className="rz-ap-recs">{children}</ul>
      <p className="xs subtle">{note}</p>
    </section>
  );
}

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the two-step sign-in
// setup, returning here once it is done.
type TwoStepState = "on" | "off" | "unknown";
const TWO_STEP_SETUP = "/account/security?to=%2Fattorney%2Fapplication";

function Action({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}) {
  return (
    <AppLink className="btn btn-line btn-sm" href={href}>
      {children}
    </AppLink>
  );
}

function checkPill(verification: ClaimVerification, submitted: boolean) {
  switch (verification) {
    case "source_checked":
      return <StatusPill tone="success">Checked</StatusPill>;
    case "needs_attention":
      return <StatusPill tone="error">Needs attention</StatusPill>;
    default:
      return submitted ? (
        <StatusPill tone="warning">Waiting for review</StatusPill>
      ) : (
        <StatusPill tone="neutral">Not checked yet</StatusPill>
      );
  }
}

type StatusReads = {
  readonly setup: Awaited<ReturnType<typeof resolveProfessionalSetup>>;
  readonly areas: Awaited<ReturnType<typeof resolvePracticeAreaOverview>>;
  readonly history: Awaited<ReturnType<typeof resolveApplicationHistory>>;
  readonly offers: Awaited<ReturnType<typeof resolveAttorneyOffers>> | null;
  readonly schedule: Awaited<ReturnType<typeof resolveAttorneySchedule>> | null;
  // DEV-001 release 4: the listing readiness (each licence's own live
  // verification state).
  readonly readiness: Awaited<ReturnType<typeof resolveListingReadiness>>;
  // DEV-001 pass 16b: the attorney's own photo (Prepare your profile), or
  // null when the professional setup could not be read.
  readonly photo: Awaited<ReturnType<typeof resolveOwnPhoto>> | null;
};

// The status cards' own reads, each deciding access again: the
// professional setup, the practice areas and the application history, and
// once approved the attorney's own offers and schedule. DEV-001 release 4:
// and the listing readiness.
async function statusReadsOf(stage: Stage): Promise<StatusReads> {
  const [setup, areas, history, readiness] = await Promise.all([
    resolveProfessionalSetup(ATTORNEY_PROFESSIONAL_SOURCES),
    resolvePracticeAreaOverview(PRACTICE_AREA_SOURCES),
    resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),
    resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  // DEV-001 pass 15c: the schedule at every stage (an applicant may set
  // weekly hours and time off). DEV-001 release 5: and the offers.
  const [offers, schedule, photo] = await Promise.all([
    resolveAttorneyOffers(OFFER_SOURCES),
    resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),
    // DEV-001 pass 16b: the photo, for Prepare your profile.
    setup.status === "ready" && stage !== "approved"
      ? resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, setup.attorneyId)
      : Promise.resolve(null),
  ]);
  return { setup, areas, history, offers, schedule, readiness, photo };
}

// DEV-001 release 4: a licence's own live verification state (the listing
// readiness read's record outcome for it), in plain words.
function licenceStateOf(record: ReadinessRecord | null): {
  readonly text: string | null;
  readonly verified: boolean;
} {
  if (record === null) {
    return { text: null, verified: false };
  }
  if (record.outcome === "pass") {
    return { text: "Verified with the licensing authority", verified: true };
  }
  switch (record.reason) {
    case "no_evidence":
    case "evidence_after_assessment":
      return {
        text: "Not checked with the licensing authority yet",
        verified: false,
      };
    case "evidence_stale":
      return { text: "Needs a fresh check by Rosuno", verified: false };
    case "evidence_discrepancy_unresolved":
      return {
        text: "Doesn’t match the licensing authority’s record",
        verified: false,
      };
    case "no_source_observation":
      return {
        text: "Checked; the licensing authority’s status isn’t recorded yet",
        verified: false,
      };
    case "reported_status_not_qualifying":
      return {
        text: "The licensing authority’s status doesn’t allow listing",
        verified: false,
      };
    case "license_expired":
      return { text: "Past its end date", verified: false };
    case "license_not_yet_effective":
      return { text: "Not in effect yet", verified: false };
    default:
      return { text: "Not confirmed yet", verified: false };
  }
}

// DEV-001 pass 16b: "Prepare your profile": what clients will see once
// the applicant is approved and listed, prepared now: the headline and
// biography (the profile editor and its live preview of the real directory
// card and profile page), the photo, fees and weekly hours. Each is offered
// as its own read answers; one the server doesn't allow now is shown
// locked, with why. Nothing here is shown to clients before approval and
// listing, and the section says so.
function PrepareProfile({
  stage,
  reads,
  twoStep,
}: {
  readonly stage: Exclude<Stage, "approved">;
  readonly reads: StatusReads;
  // DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the account's two-step
  // sign-in as this request's step-up gate answered it.
  readonly twoStep: TwoStepState;
}) {
  const { setup, areas, offers, schedule, photo } = reads;
  const ready = setup.status === "ready" ? setup : null;
  const feesDone =
    offers !== null && offers.status === "ready" && offers.current.length > 0;
  // DEV-001 release 5 (pass 16e; hosted E2E D5): weekly hours, not a
  // date's extra hours.
  const hoursDone =
    schedule !== null &&
    schedule.status === "ready" &&
    hasWeeklyHours(schedule.rules);
  return (
    <section
      className="panel rz-prep"
      id="prepare"
      aria-labelledby="prepare-title"
    >
      <div className="row between rz-ap-track__head">
        <span className="rz-ap-track__name">
          <span className="xs subtle">Prepare your profile</span>
          <h2 className="h4" id="prepare-title">
            What clients will see once you&apos;re listed
          </h2>
        </span>
        <StatusPill tone="neutral">Not shown to clients yet</StatusPill>
      </div>
      <p className="sm muted">
        This isn&apos;t part of Rosuno&apos;s review, and nothing here is
        public: clients see your profile only once Rosuno approves your
        application and your profile is listed. Prepare it whenever you like.
      </p>
      <h3 className="h4 rz-prep__h">Headline and biography</h3>
      {ready === null ? (
        <p className="sm muted">Your profile can&apos;t be shown right now.</p>
      ) : ready.detailsEditable ? (
        <ProfileEditor
          host
          prepare
          displayName={ready.details.displayName}
          headline={ready.details.headline}
          bio={ready.details.bio}
          yearsExperience={ready.details.yearsExperience}
          yearsEditable={ready.yearsEditable}
          nameEditable={ready.nameEditable !== false}
          facts={previewFactsOf(
            ready,
            areas,
            photo ?? { status: "unavailable" },
            null,
          )}
        />
      ) : (
        <ul className="rz-ap-recs">
          <RecordRow
            title="Headline and biography"
            detail="They can't be changed at your application's current stage."
            pill={<StatusPill tone="neutral">Locked</StatusPill>}
          />
        </ul>
      )}
      <h3 className="h4 rz-prep__h">Photo</h3>
      {ready === null || photo === null ? (
        <p className="sm muted">Your photo can&apos;t be shown right now.</p>
      ) : (
        <PhotoPanel name={ready.details.displayName} photo={photo} />
      )}
      <h3 className="h4 rz-prep__h">Fees, availability and sign-in</h3>
      <ul className="rz-ap-recs">
        {/* DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): two-step
            sign-in is an account-preparation task, needed before the profile
            can be listed or a consultation taken. */}
        <RecordRow
          title="Two-step sign-in"
          detail={
            twoStep === "on"
              ? "On: each sign-in is confirmed with a code from your authenticator app."
              : "Needed before you can be listed or take consultations."
          }
          action={
            twoStep === "on" ? undefined : (
              <Action href={TWO_STEP_SETUP}>Set up two-step sign-in</Action>
            )
          }
          pill={
            twoStep === "on" ? (
              <StatusPill tone="success">Done</StatusPill>
            ) : (
              <StatusPill tone="neutral">Not set up yet</StatusPill>
            )
          }
        />
        <RecordRow
          title="Lengths and fees"
          detail={
            offers === null || offers.status !== "ready"
              ? "Can't be checked right now."
              : offers.options === null
                ? "Rosuno doesn't offer fees at your application's stage yet."
                : "Saved for you and shown to clients only once you're approved and listed."
          }
          action={
            // Offered unless the offer read itself refuses fees at this
            // stage (the fees page decides again).
            offers !== null &&
            offers.status === "ready" &&
            offers.options === null ? undefined : (
              <Action href="/attorney/offers">
                {feesDone ? "Review" : "Set fees"}
              </Action>
            )
          }
          pill={
            offers === null || offers.status !== "ready" ? (
              <StatusPill tone="neutral">Can&apos;t be checked</StatusPill>
            ) : offers.options === null ? (
              <StatusPill tone="neutral">Locked</StatusPill>
            ) : feesDone ? (
              <StatusPill tone="success">Done</StatusPill>
            ) : (
              <StatusPill tone="neutral">Not set yet</StatusPill>
            )
          }
        />
        <RecordRow
          title="Weekly hours and time off"
          detail={
            schedule === null || schedule.status !== "ready"
              ? "Can't be checked right now."
              : "When clients can request you once you're listed."
          }
          action={
            <Action href="/attorney/schedule">
              {hoursDone ? "Review" : "Add hours"}
            </Action>
          }
          pill={
            schedule === null || schedule.status !== "ready" ? (
              <StatusPill tone="neutral">Can&apos;t be checked</StatusPill>
            ) : hoursDone ? (
              <StatusPill tone="success">Done</StatusPill>
            ) : (
              <StatusPill tone="neutral">Not set yet</StatusPill>
            )
          }
        />
      </ul>
      <p className="xs subtle">
        {stage === "under-review"
          ? "Talk Now opens once you're approved and listed."
          : "Your application continues in its own sections; this doesn't change it."}
      </p>
    </section>
  );
}

function StatusPage({
  stage,
  requests,
  reads,
  twoStep,
}: {
  readonly twoStep: TwoStepState;
  readonly stage: Stage;
  readonly requests: readonly {
    readonly requestedAt: string;
    readonly message: string;
  }[];
  readonly reads: StatusReads;
}) {
  const approved = stage === "approved";
  const submitted = stage === "under-review" || approved;
  const { setup, areas, history, offers, schedule, readiness } = reads;
  const licenceRecord = (licenseId: string, jurisdictionId: string) =>
    readiness.status !== "ready"
      ? null
      : (readiness.rows
          .find((row) => row.jurisdictionId === jurisdictionId)
          ?.factors.find((factor) => factor.factor === "license")
          ?.records.find((record) => record.id === licenseId) ?? null);
  const feesDone =
    offers !== null && offers.status === "ready" && offers.current.length > 0;
  // DEV-001 release 5 (pass 16e; hosted E2E D5): weekly hours, not a
  // date's extra hours.
  const hoursDone =
    schedule !== null &&
    schedule.status === "ready" &&
    hasWeeklyHours(schedule.rules);
  const submittedAt =
    history.status === "ready"
      ? (history.events.find((event) => event.kind === "submitted")
          ?.occurredAt ?? null)
      : null;
  const ready = setup.status === "ready" ? setup : null;
  const claims = ready === null ? [] : [...ready.licenses, ...ready.insurance];
  // DEV-001 release 4: a licence whose live record is not met is not
  // "Checked", whatever evidence it has.
  const licenceUnmet =
    ready !== null &&
    ready.licenses.some((license) => {
      const record = licenceRecord(license.id, license.jurisdictionId);
      return record !== null && record.outcome !== "pass";
    });
  const verificationTone: Tone =
    claims.length === 0
      ? "neutral"
      : claims.some((c) => c.verification === "needs_attention")
        ? "error"
        : claims.every((c) => c.verification === "source_checked") &&
            !licenceUnmet
          ? "success"
          : submitted
            ? "warning"
            : "neutral";
  const memberships = areas.status === "ready" ? areas.memberships : [];
  const drafts =
    areas.status === "ready"
      ? areas.requests.filter(
          (r) => r.origin === "application" && r.state === "draft",
        )
      : [];
  return (
    <ApplicantFrame
      title={ATTORNEY_STANDING_LABELS[stage]}
      titleId="attorney-application-status-title"
      area={approved ? null : "status"}
      nav={!approved}
      lead={<p className="body muted">{SUBTITLES[stage]}</p>}
      bare
    >
      <ol className="life rz-ap-life" aria-label="Application progress">
        {stepsOf(stage, feesDone && hoursDone).map((step, index) => (
          <li
            key={step.title}
            className={step.state === "next" ? undefined : step.state}
            aria-current={step.state === "cur" ? "step" : undefined}
          >
            <span className="ln" aria-hidden="true"></span>
            <span className="sn" aria-hidden="true">
              {MARKS[step.state] ?? index + 1}
            </span>
            <span className="stack">
              <span className="sm l-fw600">{step.title}</span>
              <span className="xs subtle">{step.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      {stage === "more-information" ? (
        <section
          className="panel rz-ap-info"
          aria-labelledby="status-info-title"
        >
          <h2 className="sm l-fw600" id="status-info-title">
            We need more information
          </h2>
          <p className="xs subtle">
            Rosuno&apos;s review team asked for the following.{" "}
            <span className="ph">[request wording — per review policy]</span>
          </p>
          <ul className="rz-ap-recs">
            {requests.map((request) => (
              <RecordRow
                key={`${request.requestedAt}-${request.message}`}
                title={request.message}
                detail={<LocalTime at={request.requestedAt} />}
              />
            ))}
          </ul>
          <Cluster>
            <ButtonLink variant="primary" href="/attorney/professional">
              Update your application
            </ButtonLink>
          </Cluster>
        </section>
      ) : null}
      <div className="rz-ap-tracks">
        <Track
          index={1}
          name="Application"
          title="Rosuno review"
          pill={
            <StatusPill
              tone={
                approved
                  ? "success"
                  : stage === "in-progress"
                    ? "neutral"
                    : "warning"
              }
            >
              {approved
                ? "Approved"
                : stage === "in-progress"
                  ? "Not submitted"
                  : stage === "more-information"
                    ? "Info needed"
                    : "Under review"}
            </StatusPill>
          }
          note={
            <>
              Rosuno reviews every application. Review timing isn&apos;t
              promised. <span className="ph">[per review policy]</span>
            </>
          }
        >
          <RecordRow
            title="Your application"
            detail={
              submittedAt === null ? undefined : (
                <>
                  Submitted <LocalTime at={submittedAt} style="date" />
                </>
              )
            }
            action={
              stage === "in-progress" ? (
                <Action href="/attorney/professional">Continue</Action>
              ) : stage === "more-information" ? (
                <Action href="/attorney/professional">Update</Action>
              ) : (
                <Action href="/attorney/professional?section=review">
                  View
                </Action>
              )
            }
            pill={
              submitted ? (
                <StatusPill tone="success">Sent</StatusPill>
              ) : stage === "more-information" ? (
                <StatusPill tone="warning">Waiting on you</StatusPill>
              ) : (
                <StatusPill tone="neutral">Not sent yet</StatusPill>
              )
            }
          />
          <RecordRow
            title="Review"
            pill={
              approved ? (
                <StatusPill tone="success">Complete</StatusPill>
              ) : stage === "under-review" ? (
                <StatusPill tone="warning">In progress</StatusPill>
              ) : stage === "more-information" ? (
                <StatusPill tone="warning">Paused</StatusPill>
              ) : (
                <StatusPill tone="neutral">After you submit</StatusPill>
              )
            }
          />
        </Track>
        <Track
          index={2}
          name="Verification"
          title="Licences and insurance"
          pill={
            <StatusPill tone={verificationTone}>
              {ready === null
                ? "Can't be checked"
                : claims.length === 0
                  ? "Not started"
                  : verificationTone === "success"
                    ? "Checked"
                    : verificationTone === "error"
                      ? "Needs attention"
                      : "In progress"}
            </StatusPill>
          }
          note={
            <>
              Checked by Rosuno against official records and documents, never
              self-reported.{" "}
              <span className="ph">[per verification policy]</span>
            </>
          }
        >
          {ready === null ? (
            <RecordRow title="Your licences and insurance can't be shown right now." />
          ) : (
            <>
              {ready.licenses.map((license) => {
                // DEV-001 release 4: the licence's own live state.
                const state = licenceStateOf(
                  licenceRecord(license.id, license.jurisdictionId),
                );
                return (
                  <RecordRow
                    key={license.id}
                    title={`Licence · ${license.jurisdiction}`}
                    detail={
                      state.text === null
                        ? license.licenseNumber
                        : `${license.licenseNumber} · ${state.text}`
                    }
                    pill={
                      state.verified ? (
                        <StatusPill tone="success">Verified</StatusPill>
                      ) : state.text !== null &&
                        license.verification === "source_checked" ? (
                        <StatusPill tone="warning">Not verified yet</StatusPill>
                      ) : (
                        checkPill(license.verification, submitted)
                      )
                    }
                  />
                );
              })}
              {ready.insurance.map((record) => (
                <RecordRow
                  key={record.id}
                  title={`Insurance · ${record.carrierName}`}
                  detail={record.jurisdiction}
                  pill={checkPill(record.verification, submitted)}
                />
              ))}
              {ready.licenses.length === 0 ? (
                <RecordRow
                  title="No licence added yet"
                  action={
                    ready.editable ? (
                      <Action href="/attorney/professional?section=credentials">
                        Add
                      </Action>
                    ) : undefined
                  }
                  pill={<StatusPill tone="neutral">To do</StatusPill>}
                />
              ) : null}
              {ready.insurance.length === 0 ? (
                <RecordRow
                  title="No insurance added yet"
                  action={
                    ready.editable ? (
                      <Action href="/attorney/professional?section=credentials">
                        Add
                      </Action>
                    ) : undefined
                  }
                  pill={<StatusPill tone="neutral">To do</StatusPill>}
                />
              ) : null}
            </>
          )}
        </Track>
        <Track
          index={3}
          name="Practice areas"
          title="What you may offer, and where"
          pill={
            <StatusPill
              tone={
                memberships.some((m) => m.status === "authorised")
                  ? "success"
                  : memberships.some((m) => m.status === "requested")
                    ? "warning"
                    : "neutral"
              }
            >
              {areas.status !== "ready"
                ? "Can't be checked"
                : memberships.some((m) => m.status === "authorised")
                  ? "Approved"
                  : memberships.some((m) => m.status === "requested")
                    ? "Pending review"
                    : drafts.length > 0
                      ? "Draft"
                      : "Not started"}
            </StatusPill>
          }
          note="Rosuno approves each practice area in each jurisdiction. An approval isn’t a licence or a specialist certification."
        >
          {areas.status !== "ready" ? (
            <RecordRow title="Your practice areas can't be shown right now." />
          ) : memberships.length + drafts.length === 0 ? (
            <RecordRow
              title="No practice area chosen yet"
              action={
                <Action href="/attorney/professional?section=practice-areas">
                  Choose
                </Action>
              }
              pill={<StatusPill tone="neutral">To do</StatusPill>}
            />
          ) : (
            <>
              {memberships.map((membership) => (
                <RecordRow
                  key={membership.id}
                  title={membership.practiceArea}
                  detail={
                    // DEV-001 release 4: each area's own outcome.
                    membership.status === "authorised"
                      ? `${membership.jurisdiction} · ${areaShownText(membership)}`
                      : membership.status === "requested"
                        ? `${membership.jurisdiction} · Rosuno reviews this area on its own`
                        : membership.jurisdiction
                  }
                  pill={
                    <StatusPill
                      tone={MEMBERSHIP_LABELS[membership.status].tone}
                    >
                      {MEMBERSHIP_LABELS[membership.status].label}
                    </StatusPill>
                  }
                />
              ))}
              {drafts.map((request) => (
                <RecordRow
                  key={request.id}
                  title={request.practiceArea}
                  detail={request.jurisdiction}
                  action={
                    request.complete && !request.waitlist ? undefined : (
                      <Action href="/attorney/professional?section=practice-areas">
                        {request.waitlist ? "Review" : "Finish"}
                      </Action>
                    )
                  }
                  pill={
                    // DEV-001 pass 15c: a draft where Rosuno is not open yet
                    // can't be sent with the application.
                    request.waitlist ? (
                      <StatusPill tone="warning">Not open yet</StatusPill>
                    ) : (
                      <StatusPill
                        tone={request.complete ? "neutral" : "warning"}
                      >
                        {request.complete
                          ? "Sent with your application"
                          : "To finish"}
                      </StatusPill>
                    )
                  }
                />
              ))}
            </>
          )}
        </Track>
        {/* DEV-001 pass 16b: before approval fees and hours are prepared
            in "Prepare your profile" below. */}
        {approved ? (
          <Track
            index={4}
            name="Setup"
            title="Fees and weekly hours"
            pill={
              feesDone && hoursDone ? (
                <StatusPill tone="success">Complete</StatusPill>
              ) : (
                <StatusPill tone={approved ? "warning" : "neutral"}>
                  {approved ? "To do" : "Can be prepared now"}
                </StatusPill>
              )
            }
            note={
              approved
                ? "Clients can book once your fees are set; scheduled requests also need weekly hours."
                : "You can set your fees, weekly hours and time off now. Clients see none of it until your application is approved and your profile is listed."
            }
          >
            <RecordRow
              title="Lengths and fees"
              detail={
                approved
                  ? undefined
                  : "Available now: shown to clients only once you're approved and listed."
              }
              action={
                !feesDone ? (
                  <Action href="/attorney/offers">Set fees</Action>
                ) : undefined
              }
              pill={
                offers === null || offers.status !== "ready" ? (
                  <StatusPill tone="neutral">Can&apos;t be checked</StatusPill>
                ) : feesDone ? (
                  <StatusPill tone="success">Done</StatusPill>
                ) : (
                  <StatusPill tone={approved ? "warning" : "neutral"}>
                    {approved ? "To do" : "Not set yet"}
                  </StatusPill>
                )
              }
            />
            <RecordRow
              title="Weekly hours"
              detail={
                approved
                  ? undefined
                  : "Available now: set your weekly hours and time off."
              }
              action={
                !hoursDone ? (
                  <Action href="/attorney/schedule">Add hours</Action>
                ) : undefined
              }
              pill={
                schedule === null || schedule.status !== "ready" ? (
                  <StatusPill tone="neutral">Can&apos;t be checked</StatusPill>
                ) : hoursDone ? (
                  <StatusPill tone="success">Done</StatusPill>
                ) : (
                  <StatusPill tone={approved ? "warning" : "neutral"}>
                    {approved ? "To do" : "Not set yet"}
                  </StatusPill>
                )
              }
            />
          </Track>
        ) : null}
        <Track
          index={approved ? 5 : 4}
          name="Talk Now"
          title="Taking requests right now"
          wide={approved}
          pill={
            approved &&
            schedule !== null &&
            schedule.status === "ready" &&
            schedule.instant?.on === true ? (
              <StatusPill tone="success">On</StatusPill>
            ) : (
              <StatusPill tone="neutral">
                {approved ? "Off" : "Not available yet"}
              </StatusPill>
            )
          }
          note="Talk Now is optional and turns off when you sign out."
        >
          <RecordRow
            title={
              approved
                ? "Turn Talk Now on from your availability when you're ready to take requests."
                : "Needs an approved application, verification, eligibility and setup."
            }
            action={
              approved ? (
                <Action href="/attorney/schedule">Open availability</Action>
              ) : undefined
            }
            pill={
              approved ? undefined : (
                <StatusPill tone="neutral">Waiting</StatusPill>
              )
            }
          />
        </Track>
      </div>
      {approved ? null : (
        <PrepareProfile stage={stage} reads={reads} twoStep={twoStep} />
      )}
      <div className="row between rz-ap-statusfoot">
        <p className="xs subtle">{SEPARATE_TRACKS}</p>
        {approved ? (
          <Cluster>
            <ButtonLink variant="primary" href="/attorney/dashboard">
              Open attorney workspace
            </ButtonLink>
          </Cluster>
        ) : null}
      </div>
    </ApplicantFrame>
  );
}

const ADMITTED: readonly AttorneyStanding[] = Object.freeze([
  "in-progress",
  "more-information",
  "under-review",
  "approved",
]);

function isAdmitted(standing: AttorneyStanding): standing is Stage {
  return ADMITTED.includes(standing);
}

export default async function AttorneyApplicationStatusPage() {
  // The standing belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/application");
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_WITH_REQUESTS);
  if (standing.status === "sign-in-required") {
    return (
      <Gate title="Sign in to continue">
        <Text tone="muted">
          Your attorney application is available only to its signed-in account.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href={signInPathTo("/attorney/application")}
          >
            Sign in
          </ButtonLink>
          <ReturnHome />
        </Cluster>
      </Gate>
    );
  }
  if (standing.status !== "ready" || standing.accountState !== "active") {
    return (
      <Gate title="Application status unavailable">
        <Alert tone="error" title="The status could not be shown" role="alert">
          Your application status could not be shown right now. Please try again
          later.
        </Alert>
        <Cluster>
          <ReturnHome />
        </Cluster>
      </Gate>
    );
  }
  if (standing.attorney === null) {
    return (
      <Gate title="No attorney application yet">
        <Text tone="muted">
          This account has not started an attorney application. You can start
          one with this account; starting it grants nothing by itself.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href="/attorney/apply">
            Start an attorney application
          </ButtonLink>
          {standing.client ? (
            <ButtonLink variant="secondary" href="/client">
              Client workspace
            </ButtonLink>
          ) : null}
        </Cluster>
      </Gate>
    );
  }
  if (isAdmitted(standing.attorney)) {
    return (
      <StatusPage
        stage={standing.attorney}
        requests={standing.informationRequests}
        reads={await statusReadsOf(standing.attorney)}
        twoStep={await attorneyTwoStepState()}
      />
    );
  }
  // DEV-001 release 5: a declined application (the review's decline).
  if (
    standing.attorney === "removed" &&
    standing.decline !== undefined &&
    standing.decline !== null
  ) {
    return (
      <Gate title="Application not approved">
        <Alert
          tone="warning"
          title="Your application wasn't approved"
          role="status"
        >
          <p>
            {"Rosuno's review team decided on "}
            <LocalTime at={standing.decline.decidedAt} style="date" />
            {". Their message:"}
          </p>
          <p className="rz-ap-decline">{standing.decline.message}</p>
          <p>
            The attorney workspace is no longer available to this account. Any
            other access the account has is unchanged. For questions about this
            decision, contact Rosuno support.{" "}
            <span className="ph">[reapplication — per review policy]</span>
          </p>
        </Alert>
        <Cluster>
          <ButtonLink variant="primary" href="/contact">
            Contact support
          </ButtonLink>
          <ButtonLink variant="secondary" href="/help">
            Help
          </ButtonLink>
          {standing.client ? (
            <ButtonLink variant="secondary" href="/client">
              Client workspace
            </ButtonLink>
          ) : null}
          <ReturnHome />
        </Cluster>
      </Gate>
    );
  }
  return (
    <Gate title={ATTORNEY_STANDING_LABELS[standing.attorney]}>
      <Alert
        tone="warning"
        title={
          standing.attorney === "suspended"
            ? "Your attorney profile is suspended"
            : "Your attorney profile has been removed"
        }
        role="status"
      >
        {standing.attorney === "suspended"
          ? "While it is suspended you can't use the attorney workspace or take requests. "
          : "The attorney workspace is no longer available to this account. "}
        Any other access the account has is unchanged.{" "}
        <span className="ph">
          [reasons and any reconsideration — per review policy]
        </span>
      </Alert>
      <Cluster>
        <ButtonLink variant="secondary" href="/help">
          Help
        </ButtonLink>
        {standing.client ? (
          <ButtonLink variant="secondary" href="/client">
            Client workspace
          </ButtonLink>
        ) : null}
        <ReturnHome />
      </Cluster>
    </Gate>
  );
}
