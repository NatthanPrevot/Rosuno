// One attorney's application record (P3-003), as the review queue's record
// panel and as the record's own page.
//
// Rendered on the server. It draws a review the page already resolved with
// resolveStaffReview for the request (a fresh Staff identity and the
// database's own verification scope predicate decided access, and every
// record shown was read through the reviewer's own session under the row
// policies); it reads only the profile photo through its own use case and
// whether the profile is listed now through the public profile read, as a
// visitor's page does. Current assessments are computed for display and
// never persisted; a determination is recorded only when a reviewer
// explicitly asks for one. MVP-001 S3: a finding whose source is an
// uploaded document offers its download, which the server authorizes again
// for each request.
//
// DEV-001 (journey fixes, S-APP-2) and release 4: "What remains before
// listing", per jurisdiction of the records in scope, follows the
// directory's own rule from what this page already computed: the licence
// line is met only when the current assessment's licence factor is (with
// each licence's own reason and a link to that licence's claim), the policy,
// insurance and discipline lines likewise, the practice-area line says it
// matters for practice-area filters only, and a "Listed now" line gives the
// public profile read exactly as a visitor's page makes it. Listing never
// uses a recorded determination, and the note says so. A "Recorded" notice
// stays in view after any change on the page (hosted-test D5).
//
// DEV-001 pass 5 (Feature 4): a "Profile photo" block (with the profile in
// scope): the attorney's photo, previewed privately through the photo route,
// its state, and Approve and Reject while it waits for review.
//
// DEV-001 release 4 (pass 15a; the owner's design, the Applications &
// verification record; HOSTED-UX-AUDIT 4.2 and S1): top to bottom, the
// status block (each status separate, in plain words), what remains before
// listing, the application record with its history as a compact timeline
// in the viewer's time, the submitted professional details, one row per
// claim with its state and evidence, ONE "Record verification evidence"
// form for every claim, the practice-area authorisations linking to their
// requests, the eligibility factors (Met / Not met) with the determination,
// "Prepare an information request", "Technical details" (collapsed: ids,
// digests, raw source values and exact UTC instants) and the decision bar
// at the panel's foot (Approve, Request more information, Not approved,
// Determine eligibility, Suspend once approved), each not available with
// its reason when the existing rules do not allow it.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30): "Decline
// application" replaces the disabled "Not approved" and confirms with a
// required message to the applicant; the application record names the
// account the application belongs to ("Account: name · email", from the
// global verifier's own read); and a licence or insurance claim the
// applicant withdrew or replaced after a flag stays on the record with
// that fact (and the claim that replaced it), takes no further evidence,
// and is never offered in the evidence form.
//
// DEV-001 release 5, pass 16b (the owner's directive: ONE complete review
// package): the applicant's practice-area requests are decided right in the
// record: each area shows its dossier (specializations, statement, answers,
// acknowledgments), its supporting documents as tiles and the decisions its
// state offers (the practice-area review's own actions, reviewActionsOf,
// through the same server action, step-up and permissions; the full review
// page stays, linked both ways); a "Documents" block gathers every
// supporting document and staff source document, each a tile with its type
// and size and its own Open (no document is framed or embedded: the policy
// allows images from this site only, and these are served from storage);
// and each licence, insurance and practice-area item offers "Flag / ask for
// a correction", which adds a line to "Prepare an information request".
//
// DEV-001 release 5, pass 16c: an image among the supporting documents is
// previewed in its tile from this site (the staff preview route, which
// decides access again in the database and serves only a PNG, JPEG or WebP
// image whose bytes are what was recorded); a PDF stays a tile with its own
// Open. And (the owner's directive: the record is too long to work with) the
// record opens with one line of what waits on staff and an index of its
// sections, kept in view while it scrolls on a wide screen; "Record
// verification evidence" and "Add a discipline record" are each behind a
// disclosure, closed until opened. Nothing is removed from the record.

import {
  resolveIdentityPackage,
  type StaffIdentityItem,
} from "../../../src/application/staff-identity.ts";
import { STAFF_IDENTITY_SOURCES } from "../../../src/infrastructure/staff/staff-identity-adapter.ts";
import { IdentityReviewForm, IdentityFileButton } from "./identity-forms.tsx";
import type { ReactNode } from "react";

import {
  resolveStaffPhoto,
  type PhotoState,
} from "../../../src/application/attorney-photo.ts";
import { resolveAttorneyProfile } from "../../../src/application/discovery.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import {
  resolveStaffPracticeAreaReview,
  reviewActionsOf,
} from "../../../src/application/staff-practice-areas.ts";
import {
  resolveStaffListingState,
  type StaffReviewView,
} from "../../../src/application/staff-verification.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../src/infrastructure/staff/staff-verification-adapter.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { STAFF_PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/staff/staff-practice-area-adapter.ts";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import {
  Alert,
  AppLink,
  Disclosure,
  Status,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { DocumentTile } from "../../../src/presentation/document-tile.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { REQUEST_STATE_LABELS } from "../../../src/presentation/practice-area-labels.ts";
import {
  FACTOR_LABELS,
  OUTCOME_LABELS,
  RESULT_LABELS,
  reasonLabel,
} from "../../../src/presentation/professional-labels.ts";
import { RecordReference } from "../../../src/presentation/record-reference.tsx";
import { previewSrcOf } from "../../../src/presentation/staff-document-preview.ts";
import {
  DecisionBar,
  ItemList,
  ItemRow,
  RecordIndex,
  RecordSide,
  TechnicalDetails,
  WaitingOnStaff,
  type DecisionAction,
} from "../../../src/presentation/staff-record.tsx";
import {
  areaNameOf,
  claimStateOf,
  claimTitleOf,
  datesInWords,
  decisionsOf,
  flagSuggestionOf,
  informationAsksOf,
  nothingWaitingOf,
  queueStatusOf,
  recordSectionsOf,
  REVIEWER_WORDS,
  waitingOnStaffOf,
  waitingText,
} from "../../../src/presentation/staff-review-labels.ts";
import {
  Block,
  KeyValues,
  NotAvailableYet,
  Note,
  RecordPanel,
  Timeline,
} from "../../../src/presentation/staff-workspace.tsx";
import {
  ArtifactDownload,
  DeclineDecision,
  DeterminationForm,
  DisciplineForm,
  EvidenceForm,
  FlagForCorrection,
  InformationRequestForm,
  PhotoReviewForm,
  RecordedNotice,
  StageDecision,
} from "./forms.tsx";
import { ReviewForm, StaffDocumentOpenForm } from "./practice-areas/forms.tsx";

type ReadyReview = Extract<StaffReviewView, { readonly status: "ready" }>;

// DEV-001 pass 5 (Feature 4): the profile photo's states.
const PHOTO_STATES: Readonly<Record<PhotoState, string>> = {
  pending_review: "Waiting for review",
  published: "Published",
  rejected: "Rejected",
};

type Factor = {
  readonly factor: string;
  readonly outcome: string;
  readonly reason: string;
  readonly records?: readonly {
    readonly id: string;
    readonly outcome: string;
    readonly reason: string;
  }[];
};

// DEV-001 release 6 pass 18f (RECONCILE 16-1): an assessment in one line:
// the factors its policy requires that are met, and those not determined
// yet (a factor the policy doesn't require, or that doesn't apply, is not
// counted).
function factorSummaryOf(
  factors: readonly { readonly outcome: string }[],
): string {
  const counted = factors.filter(
    (factor) =>
      factor.outcome !== "not_required" && factor.outcome !== "not_applicable",
  );
  const met = counted.filter((factor) => factor.outcome === "pass").length;
  const open = counted.filter(
    (factor) => factor.outcome === "undetermined",
  ).length;
  return `${met} of ${counted.length} required ${
    counted.length === 1 ? "factor" : "factors"
  } met${open === 0 ? "" : ` · ${open} not determined`}`;
}

// DEV-001 release 4 (pass 15a): each factor as a row: its name, Met / Not
// met, and its reason (with each record's own outcome and reason).
function FactorRows({
  factors,
  titleOf,
}: {
  readonly factors: readonly Factor[];
  readonly titleOf: (recordId: string) => string;
}) {
  return (
    <ul className="st-factors">
      {factors.map((factor) => {
        const outcome = OUTCOME_LABELS[factor.outcome] ?? {
          tone: "neutral",
          label: "Recorded",
        };
        const records = factor.records ?? [];
        return (
          <li key={factor.factor}>
            <span className="st-factorn">
              {FACTOR_LABELS[factor.factor] ?? "Recorded factor"}
            </span>{" "}
            <Status tone={outcome.tone}>{outcome.label}</Status>{" "}
            <span className="st-factorr">{reasonLabel(factor.reason)}</span>
            {records.length === 0 ? null : (
              <ul className="st-recreasons">
                {records.map((record) => (
                  <li key={record.id}>
                    {`${titleOf(record.id)}: ${
                      OUTCOME_LABELS[record.outcome]?.label ?? "Recorded"
                    }. ${reasonLabel(record.reason)}`}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const STAGE_WORDS: Readonly<Record<ProfileState, string>> = {
  applicant: "With the applicant",
  under_review: "Under review",
  approved: "Approved (the application's stage only)",
  suspended: "Suspended",
  removed: "Removed",
};

// What the record shows beyond the review itself, read before it is drawn:
// the profile photo (its own use case) and whether the profile is listed in
// each assessed jurisdiction now, as the public profile read answers a
// visitor (DEV-001 release 4).
export type ApplicationRecordData = {
  readonly photo: Awaited<ReturnType<typeof resolveStaffPhoto>> | null;
  readonly listedNow: ReadonlyMap<string, string>;
  // DEV-001 pass 16b: each practice-area membership's own review (the
  // practice-area review's read, which decides its scope again), or null
  // when it could not be read here.
  readonly areaReviews?: ReadonlyMap<string, AreaReview | null>;
  // DEV-001 release 6 (pass 18a): the attorney's own Go live state, or null
  // when it could not be read (a global verifier reads it).
  readonly listingState?: "not_live" | "live" | "paused" | null;
  // DEV-001: the applicant's identity items in the reviewer's scope, or null
  // when they could not be read.
  readonly identity?: readonly StaffIdentityItem[] | null;
};

type AreaReview = Extract<
  Awaited<ReturnType<typeof resolveStaffPracticeAreaReview>>,
  { readonly status: "ready" }
>;

// DEV-001 pass 16b: the most practice areas one record reads in place (the
// rest open on their own review page).
const AREAS_IN_PLACE = 12;

export async function applicationRecordData(
  view: ReadyReview,
): Promise<ApplicationRecordData> {
  const photo =
    view.profile === null
      ? null
      : await resolveStaffPhoto(ATTORNEY_PHOTO_SOURCES, view.attorneyId);
  const listedNow = new Map(
    await Promise.all(
      view.assessments.map(
        async (entry) =>
          [
            entry.jurisdictionId,
            (
              await resolveAttorneyProfile(
                DISCOVERY_SOURCES,
                view.attorneyId,
                entry.jurisdictionId,
              )
            ).status as string,
          ] as const,
      ),
    ),
  );
  // DEV-001 pass 16b: the practice-area reviews, decided in place.
  const areaReviews = new Map(
    await Promise.all(
      view.records
        .filter((record) => record.kind === "practice_area_authorisation")
        .slice(0, AREAS_IN_PLACE)
        .map(async (record) => {
          const review = await resolveStaffPracticeAreaReview(
            STAFF_PRACTICE_AREA_SOURCES,
            record.id,
          );
          return [
            record.id,
            review.status === "ready" ? review : null,
          ] as const;
        }),
    ),
  );
  const listingState =
    view.profile === null
      ? null
      : await resolveStaffListingState(
          STAFF_VERIFICATION_SOURCES,
          view.attorneyId,
        );
  const identity = await resolveIdentityPackage(
    STAFF_IDENTITY_SOURCES,
    view.attorneyId,
  );
  return {
    photo,
    listedNow,
    areaReviews,
    listingState,
    identity: identity.status === "ready" ? identity.items : null,
  };
}

// DEV-001 pass 16b: one practice area's request as submitted, compactly.
function AreaDossier({ review }: { readonly review: AreaReview }) {
  const request =
    review.openRequest ??
    review.requests.find((r) => r.state !== "draft") ??
    null;
  if (request === null) {
    return (
      <p className="st-itemd">
        Requested without supporting information (before requests carried a
        dossier).
      </p>
    );
  }
  const names = new Map(review.subcategories.map((sub) => [sub.id, sub.name]));
  const questions = request.requirements?.questions ?? [];
  const acks = request.requirements?.acknowledgments ?? [];
  return (
    <dl className="st-kv st-areakv">
      <div>
        <dt>Request</dt>
        <dd>{REQUEST_STATE_LABELS[request.state].label}</dd>
      </div>
      <div>
        <dt>Specializations</dt>
        <dd>
          {request.subcategoryIds.length === 0
            ? "None chosen"
            : request.subcategoryIds
                .map((id) => names.get(id) ?? "Unknown")
                .join(", ")}
        </dd>
      </div>
      <div>
        <dt>Statement</dt>
        <dd>{request.statement ?? "None given"}</dd>
      </div>
      {questions.map((question) => (
        <div key={question.key}>
          <dt>{question.label}</dt>
          <dd>{request.answers[question.key] ?? "No answer"}</dd>
        </div>
      ))}
      {acks.length === 0 ? null : (
        <div>
          <dt>Acknowledgments</dt>
          <dd>{`${acks.filter((a) => request.acknowledgedKeys.includes(a.key)).length} of ${acks.length} acknowledged`}</dd>
        </div>
      )}
    </dl>
  );
}

// DEV-001 pass 16b: one practice area's supporting documents, as tiles.
function AreaDocuments({ review }: { readonly review: AreaReview }) {
  const request =
    review.openRequest ??
    review.requests.find((r) => r.state !== "draft") ??
    null;
  const documents =
    request === null || review.documents === null
      ? null
      : (review.documents[request.id] ?? []);
  if (documents === null) {
    return request === null ? null : (
      <p className="st-itemd">
        The supporting documents couldn&apos;t be shown here.
      </p>
    );
  }
  if (documents.length === 0) {
    return <p className="st-itemd">No supporting documents.</p>;
  }
  return (
    <ul className="rz-docs">
      {documents.map((document, index) => (
        <li key={document.resourceId}>
          <DocumentTile
            name={`Supporting document ${index + 1}`}
            mimeType={document.mimeType ?? null}
            byteSize={document.byteSize ?? null}
            detail={
              <>
                {"Added "}
                <LocalTime at={document.createdAt} style="day-time" />
              </>
            }
            sameOriginSrc={previewSrcOf(document)}
            action={<StaffDocumentOpenForm resource={document.resourceId} />}
          />
        </li>
      ))}
    </ul>
  );
}

export function ApplicationRecord({
  view,
  data,
  frame,
  closeHref,
}: {
  readonly view: ReadyReview;
  readonly data: ApplicationRecordData;
  // "side": the record panel beside the queue; "page": the record's own
  // page.
  readonly frame: "side" | "page";
  // The queue's own address without this record.
  readonly closeHref: string;
}) {
  const profile = view.profile;
  const { photo, listedNow } = data;
  const listingState = data.listingState ?? null;
  // DEV-001 release 6 (pass 18a; LIFECYCLE 1.7): approving never lists an
  // attorney on its own; while no licence is verified, say so beside
  // Approve, linked to the licence's finding form.
  const licenceVerified = view.assessments.some(
    (entry) =>
      entry.assessment.factors.find((f) => f.factor === "license")?.outcome ===
      "pass",
  );
  const unverifiedLicence =
    view.records.find(
      (record) =>
        record.kind === "license" &&
        record.canRecordFinding &&
        (record.evidence.length === 0 || record.status === null),
    ) ?? null;
  const approvalNotice =
    profile !== null &&
    profile.transitions.includes("approve") &&
    !licenceVerified ? (
      <>
        {"Approving doesn't list the attorney: "}
        <AppLink
          className="st-link"
          href={
            unverifiedLicence === null
              ? "#staff-review-evidence"
              : `#finding-${unverifiedLicence.id}`
          }
        >
          record the licence check
        </AppLink>
        {" with a qualifying resulting status."}
      </>
    ) : null;
  // DEV-001 pass 16b: the practice-area reviews read in place, and whether
  // an item can be flagged into an information request (only while the
  // application can be returned for more information).
  const areaReviews = data.areaReviews ?? new Map<string, AreaReview | null>();
  const flaggable =
    profile !== null && profile.transitions.includes("request_information");
  // DEV-001 release 5: a withdrawn claim says so wherever it is named.
  const titleOf = (recordId: string) => {
    const record = view.records.find((entry) => entry.id === recordId);
    if (record === undefined) {
      return "A record";
    }
    return record.withdrawal === undefined || record.withdrawal === null
      ? record.title
      : `${record.title} (withdrawn)`;
  };
  const withdrawn = (record: (typeof view.records)[number]) =>
    record.withdrawal !== undefined && record.withdrawal !== null;
  // DEV-001 release 5, pass 16d: a claim named by another claim's row links
  // to its own row in this list (when it is in the caller's scope).
  const claimLink = (
    recordId: string | null | undefined,
    unseen: string,
  ): ReactNode => {
    const record =
      recordId === null || recordId === undefined
        ? undefined
        : view.records.find((entry) => entry.id === recordId);
    return record === undefined ? (
      unseen
    ) : (
      <a className="st-link" href={`#finding-${record.id}`}>
        {claimTitleOf(record)}
      </a>
    );
  };
  const account = view.account ?? null;
  const assessmentOf = (jurisdictionId: string | null) =>
    view.assessments.find((entry) => entry.jurisdictionId === jurisdictionId);
  const claims = view.records.filter(
    (record) => record.kind !== "practice_area_authorisation",
  );
  const areas = view.records.filter(
    (record) => record.kind === "practice_area_authorisation",
  );
  const findingsOpen = view.records.some((record) => record.canRecordFinding);
  // DEV-001 release 5: a withdrawn claim is never offered in the evidence
  // form (the database refuses evidence on it).
  const verifiable = claims.filter(
    (record) => record.withdrawal === undefined || record.withdrawal === null,
  );
  // DEV-001 release 6 pass 18f (RECONCILE 15-2): one record as the evidence
  // form beside it takes it, with the statuses its jurisdiction's policy
  // offers.
  const evidenceClaimOf = (record: (typeof claims)[number]) => ({
    kind: record.kind,
    id: record.id,
    label: claimTitleOf(record),
    licenceStatuses:
      record.kind === "license"
        ? (assessmentOf(record.jurisdictionId)?.licenceStatuses ?? null)
        : null,
    disciplineStatuses:
      record.kind === "discipline"
        ? (assessmentOf(record.jurisdictionId)?.disciplineStatuses ?? null)
        : null,
  });
  const status =
    profile === null
      ? null
      : queueStatusOf(
          profile.stage,
          view.submission?.returned === true,
          view.submission?.submittedAt ?? null,
        );
  // DEV-001 release 5: the counts are of the claims still on file; the
  // withdrawn ones are counted apart.
  const withEvidence = verifiable.filter(
    (record) => record.evidence.length > 0,
  );
  const withdrawnCount = claims.length - verifiable.length;
  const discrepancies = verifiable.filter(
    (record) => record.evidence[0]?.discrepancy === true,
  );
  const authorised = areas.filter((record) => record.status === "authorised");
  // DEV-001 pass 16c: what is waiting on staff, in one line: the records
  // still on file that can take evidence and have none yet, the practice
  // areas with a request open for a decision (submitted or under review, the
  // states in which the review's own rule still offers to ask for more
  // information; one whose information was requested waits on the
  // attorney), and the application's own decision while it is under review.
  // DEV-001 release 6 (pass 18a; LIFECYCLE 1.4 item 1): a licence whose
  // evidence records no accepted status still waits on staff.
  const toVerify = verifiable.filter(
    (record) =>
      record.canRecordFinding &&
      (record.evidence.length === 0 ||
        (record.kind === "license" && record.status === null)),
  );
  const toDecide = areas.filter((record) => {
    const review = areaReviews.get(record.id) ?? null;
    return review === null
      ? record.status === "requested"
      : reviewActionsOf(review.header, review.openRequest).includes(
          "request_information",
        );
  });
  const waitingOnStaff = waitingOnStaffOf({
    toVerify: toVerify.length,
    toDecide: toDecide.length,
    applicationDecision:
      profile !== null &&
      profile.stage === "under_review" &&
      profile.transitions.includes("approve"),
  });
  const nothingWaiting = nothingWaitingOf(profile?.stage ?? null);
  // DEV-001 pass 16c: the record's sections, for its index.
  const sectionIndex = recordSectionsOf(profile !== null);
  // DEV-001 pass 16b: the documents gathered in the Documents block.
  const documentCount =
    areas.reduce((count, record) => {
      const review = areaReviews.get(record.id) ?? null;
      const request =
        review === null
          ? null
          : (review.openRequest ??
            review.requests.find((r) => r.state !== "draft") ??
            null);
      return (
        count +
        (review === null || request === null || review.documents === null
          ? 0
          : (review.documents[request.id] ?? []).length)
      );
    }, 0) +
    claims.reduce(
      (count, record) =>
        count +
        record.evidence.filter((evidence) => evidence.artifactId !== null)
          .length,
      0,
    );
  const submittedAt = view.submission?.submittedAt ?? null;
  const waiting =
    profile?.stage === "under_review" && submittedAt !== null
      ? waitingText(submittedAt, view.asOf)
      : null;

  const decisions = decisionsOf({
    stage: profile?.stage ?? null,
    transitions: profile?.transitions ?? [],
    assessments: view.assessments.length,
    recordable: view.assessments.some((entry) => entry.canRecord),
  });
  // DEV-001 release 6 pass 18f (RECONCILE 16-2, 16-4): the bar holds the
  // decisions it performs (approve, decline, suspend); requesting more
  // information and recording an eligibility determination are done in
  // their own sections ("Prepare an information request", "Eligibility"),
  // so the bar no longer repeats them as buttons that only jump there.
  const barDecisions = decisions.filter(
    (decision) =>
      decision.key !== "request_information" && decision.key !== "determine",
  );
  const actions: DecisionAction[] = barDecisions.map((decision) => ({
    key: decision.key,
    label: decision.label,
    reason: decision.reason,
    offered: !decision.available ? null : decision.key === "approve" ? (
      <StageDecision attorney={view.attorneyId} intent="approve" />
    ) : decision.key === "suspend" ? (
      <StageDecision attorney={view.attorneyId} intent="suspend" />
    ) : decision.key === "decline" ? (
      <DeclineDecision attorney={view.attorneyId} />
    ) : null,
  }));

  const blocks: ReactNode = (
    <>
      <WaitingOnStaff items={waitingOnStaff} none={nothingWaiting} />
      <RecordIndex label="Sections of this record" entries={sectionIndex} />
      {/* DEV-001 release 6 pass 18f (RECONCILE 13-4, 14-1, 16-1): the
          record's explanations once, collapsed. */}
      <Disclosure summary="How this record works">
        <Text tone="muted">
          Each status is separate. An application&apos;s stage doesn&apos;t
          verify credentials, authorize a practice area or make an attorney
          eligible, and being eligible isn&apos;t being listed.
        </Text>
        <Text tone="muted">
          Listing follows the current assessment, never a recorded
          determination: the attorney is listed in a jurisdiction once its
          assessment is eligible, the jurisdiction isn&apos;t on the waitlist,
          restricted or suspended, their public name can be shown, their
          two-step sign-in is recorded and they have gone live. Recording a
          determination keeps a dated record only. Offers and hours are set by
          the attorney: they are needed to go live and decide what clients can
          book.
        </Text>
        <Text tone="muted">
          Eligibility is worked out now from the current records, evidence and
          the approved policy, and never stored by viewing it. Eligibility
          isn&apos;t bookability or marketplace activation.
        </Text>
      </Disclosure>
      <RecordedNotice />
      <Block title="Status" id="staff-review-status">
        <KeyValues
          items={[
            [
              "Application",
              status === null
                ? "Needs verification access for all jurisdictions to see"
                : status.label,
            ],
            [
              "Verification",
              claims.length === 0
                ? "No records to verify in your scope"
                : `Evidence recorded for ${withEvidence.length} of ${verifiable.length} ${
                    verifiable.length === 1 ? "record" : "records"
                  }${
                    discrepancies.length === 0
                      ? ""
                      : ` · ${discrepancies.length} with a discrepancy`
                  }${
                    withdrawnCount === 0
                      ? ""
                      : ` · ${withdrawnCount} withdrawn by the applicant`
                  }`,
            ],
            [
              "Practice-area authorisation",
              areas.length === 0
                ? "No practice area requested"
                : `${authorised.length} of ${areas.length} authorised`,
            ],
            ...view.assessments.map(
              (entry) =>
                [
                  `Marketplace eligibility · ${entry.jurisdiction}`,
                  `${RESULT_LABELS[entry.assessment.result].label}${
                    listedNow.get(entry.jurisdictionId) === "ready"
                      ? " · listed now"
                      : listedNow.get(entry.jurisdictionId) === "not-found"
                        ? " · not listed"
                        : ""
                  }`,
                ] as const,
            ),
          ]}
        />
      </Block>
      <Block title="What remains before listing" id="staff-review-listing">
        {view.assessments.length === 0 ? (
          <p className="st-emd">
            No jurisdiction in your scope has records to assess yet.
          </p>
        ) : (
          view.assessments.map((entry) => {
            const areaAuthorised = areas.some(
              (record) =>
                record.jurisdictionId === entry.jurisdictionId &&
                record.status === "authorised",
            );
            const result = RESULT_LABELS[entry.assessment.result];
            const factor = (name: string) =>
              entry.assessment.factors.find((f) => f.factor === name);
            // A factor's line: met when the current assessment's factor is
            // met, else each record's own reason (or the factor's).
            const line = (name: string) => {
              const found = factor(name);
              const unmet = (found?.records ?? []).filter(
                (record) => record.outcome !== "pass",
              );
              return {
                done:
                  found === undefined
                    ? false
                    : found.outcome === "pass" ||
                      found.outcome === "not_required",
                note:
                  found === undefined || found.outcome === "pass"
                    ? null
                    : unmet.length === 0
                      ? reasonLabel(found.reason)
                      : unmet
                          .map(
                            (record) =>
                              `${titleOf(record.id)}: ${reasonLabel(record.reason)}`,
                          )
                          .join(" "),
                first: unmet[0]?.id ?? null,
              };
            };
            const policy = line("policy");
            const licence = line("license");
            const insurance = line("insurance");
            const discipline = line("discipline");
            const listed = listedNow.get(entry.jurisdictionId);
            const steps: readonly {
              readonly label: string;
              readonly done: boolean | null;
              readonly href: string;
              readonly note: string | null;
            }[] = [
              {
                label: "Application approved",
                done: profile === null ? null : profile.stage === "approved",
                href: "#staff-review-application",
                note: null,
              },
              {
                label: "Eligibility policy in force",
                done: policy.done,
                href: "#staff-review-assessment",
                note: policy.note,
              },
              {
                label: "Licence verified with a qualifying reported status",
                done: licence.done,
                href:
                  licence.first === null
                    ? "#staff-review-records"
                    : `#finding-${licence.first}`,
                note: licence.note,
              },
              ...(factor("insurance")?.outcome === "not_required"
                ? []
                : [
                    {
                      label: "Insurance verified",
                      done: insurance.done,
                      href:
                        insurance.first === null
                          ? "#staff-review-records"
                          : `#finding-${insurance.first}`,
                      note: insurance.note,
                    },
                  ]),
              {
                label: "No disqualifying or unclassified discipline record",
                done: discipline.done,
                href: "#staff-review-records",
                note: discipline.note,
              },
              // DEV-001 release 6 (pass 18a; decision register row 38): the
              // attorney's own Go live, once every requirement is met.
              {
                label: "Attorney has gone live (their own choice)",
                done: listingState === null ? null : listingState === "live",
                href: "#staff-review-listing",
                note:
                  listingState === "paused"
                    ? "Paused by the attorney."
                    : listingState === "not_live"
                      ? "Not yet: the attorney goes live from their Overview once every requirement is met."
                      : null,
              },
              {
                label:
                  "Practice area authorised (needed for practice-area filters only)",
                done: areaAuthorised,
                href: "#staff-review-areas",
                note: null,
              },
            ];
            return (
              <div key={entry.jurisdictionId} className="st-subcard">
                <div className="st-ptop">
                  <h3 className="st-h2s">{entry.jurisdiction}</h3>
                  <span className="grow"></span>
                  <Status tone={result.tone}>{result.label}</Status>
                </div>
                <ul className="st-checks">
                  {/* DEV-001 release 6 pass 18f (RECONCILE 13-5): a plain
                      checklist: the step in words, Done or Not yet, its note,
                      and a link to act only where it is not done. */}
                  {steps.map((step) => (
                    <li key={step.label} data-done={String(step.done)}>
                      <span className="st-checklabel">{step.label}</span>{" "}
                      <Status
                        tone={
                          step.done === null
                            ? "neutral"
                            : step.done
                              ? "success"
                              : "warning"
                        }
                      >
                        {step.done === null
                          ? "Needs jurisdiction-free access to see"
                          : step.done
                            ? "Done"
                            : "Not yet"}
                      </Status>
                      {step.done === false && step.note !== null ? (
                        <span className="st-checknote">{step.note}</span>
                      ) : null}
                      {step.done === false ? (
                        <AppLink
                          className="st-link st-checkgo"
                          href={step.href}
                        >
                          Go to it
                        </AppLink>
                      ) : null}
                    </li>
                  ))}
                  <li>
                    <b>Listed now</b>
                    {": "}
                    {listed === "ready" ? (
                      <>
                        {"yes. "}
                        <AppLink
                          className="st-link"
                          href={`/attorneys/${view.attorneyId}?jurisdiction=${entry.jurisdictionId}`}
                        >
                          Open the public profile
                        </AppLink>
                      </>
                    ) : listed === "not-found" ? (
                      "no"
                    ) : (
                      "could not be checked right now"
                    )}
                  </li>
                </ul>
              </div>
            );
          })
        )}
      </Block>
      {profile === null ? (
        <Block>
          <Alert tone="information" title="Profile not in your scope">
            Profile details and application decisions need jurisdiction-free
            access. The records below are those in your jurisdictions.
          </Alert>
        </Block>
      ) : (
        <Block title="Application record" id="staff-review-application">
          <KeyValues
            items={[
              // DEV-001 release 5: the account the application belongs to.
              [
                "Account",
                account === null || account.status !== "ready"
                  ? "The account couldn't be read right now"
                  : account.name === null
                    ? account.email
                    : `${account.name} · ${account.email}`,
              ],
              [
                "Submitted",
                submittedAt === null ? (
                  "No submission recorded"
                ) : (
                  <LocalTime key="submitted" at={submittedAt} />
                ),
              ],
              ...(waiting === null
                ? []
                : ([["Time waiting", waiting]] as const)),
            ]}
          />
          <Timeline
            items={view.history.map((entry, index) => ({
              key: `${entry.occurredAt}-${index}`,
              at: <LocalTime at={entry.occurredAt} style="day-time" />,
              text:
                entry.detail === ""
                  ? entry.action
                  : `${entry.action}: ${entry.detail}`,
            }))}
            none="No recorded history."
          />
        </Block>
      )}
      <Block title="Submitted professional details" id="staff-review-details">
        <KeyValues
          items={[
            ...(profile === null
              ? []
              : ([
                  ["Name", profile.name],
                  ["Headline", profile.headline || "Not provided"],
                  ["Years of experience", profile.yearsExperience],
                ] as const)),
            [
              "Practice areas",
              areas.length === 0
                ? "None requested"
                : areas
                    .map(
                      (record) =>
                        `${areaNameOf(record.title)} · ${record.jurisdiction}`,
                    )
                    .join("; "),
            ],
          ]}
        />
        {claims.length === 0 ? null : (
          <ItemList label="Claims as submitted">
            {claims.map((record) => (
              <ItemRow
                key={record.id}
                title={
                  withdrawn(record)
                    ? `${claimTitleOf(record)} (withdrawn)`
                    : claimTitleOf(record)
                }
                detail={
                  datesInWords(
                    record.details
                      .filter(([, value]) => value !== "Not stated")
                      .map(([label, value]) => `${label}: ${value}`)
                      .join(" · "),
                  ) || "Nothing more was entered"
                }
              />
            ))}
          </ItemList>
        )}
        <Note>
          As the applicant entered them; Rosuno hasn&apos;t checked them yet.
        </Note>
      </Block>
      {photo === null ? null : (
        <Block title="Profile photo" id="staff-review-photo">
          {photo.status !== "ready" ? (
            <p className="st-emd">
              The profile photo could not be read right now.
            </p>
          ) : photo.photo === null ? (
            <p className="st-emd">No profile photo.</p>
          ) : (
            <>
              <div className="rz-photo-preview">
                <AttorneyPortrait
                  name={profile?.name ?? ""}
                  photoUrl={photo.photo.path}
                />
              </div>
              <KeyValues
                items={[
                  [
                    "State",
                    <Status
                      key="photo-state"
                      tone={
                        photo.photo.state === "published"
                          ? "success"
                          : photo.photo.state === "rejected"
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {PHOTO_STATES[photo.photo.state]}
                    </Status>,
                  ],
                ]}
              />
              {photo.photo.state === "pending_review" ? (
                <>
                  <Text tone="muted">
                    Approval lets the photo show on the attorney&apos;s public
                    profile wherever the profile is listed.
                  </Text>
                  <PhotoReviewForm
                    attorney={view.attorneyId}
                    photo={photo.photo.sha256}
                  />
                </>
              ) : null}
            </>
          )}
        </Block>
      )}
      {data.identity === undefined ||
      data.identity === null ||
      data.identity.length === 0 ? null : (
        <Block title="Identity documents" id="staff-review-identity">
          <ItemList label="Identity documents">
            {data.identity.map((item) => (
              <ItemRow
                key={item.id}
                id={`identity-${item.id}`}
                title={`${item.jurisdictionName}: ${item.idTypeLabel}`}
                status={
                  item.state === "accepted"
                    ? { tone: "success", label: "Accepted" }
                    : item.state === "information_requested"
                      ? { tone: "warning", label: "Correction asked" }
                      : { tone: "neutral", label: "To review" }
                }
              >
                {item.dateOfBirth === null ? null : (
                  <p className="st-itemd">{`Date of birth ${item.dateOfBirth}`}</p>
                )}
                {item.staffNote === null ? null : (
                  <p className="st-itemd">{`Your note: ${item.staffNote}`}</p>
                )}
                <div className="st-links">
                  {item.documents.map((d) => (
                    <IdentityFileButton
                      key={d.resourceId}
                      resource={d.resourceId}
                      label={d.side === "front" ? "Front" : "Back"}
                    />
                  ))}
                </div>
                {item.state === "submitted" ? (
                  <IdentityReviewForm item={item.id} />
                ) : null}
              </ItemRow>
            ))}
          </ItemList>
          <Note>
            Files are private. Opening one is recorded. Don&apos;t copy them
            elsewhere.
          </Note>
        </Block>
      )}
      <Block title="Verification records" id="staff-review-records">
        {claims.length === 0 ? (
          <p className="st-emd">No professional records in your scope.</p>
        ) : (
          <ItemList label="Verification records">
            {claims.map((record) => {
              const state = claimStateOf(record);
              return (
                <ItemRow
                  key={record.id}
                  id={`finding-${record.id}`}
                  title={claimTitleOf(record)}
                  status={state}
                >
                  {/* DEV-001 release 5: a withdrawn or replaced claim, and
                      the corrected claim that replaced one. */}
                  {record.withdrawal === undefined ||
                  record.withdrawal === null ? null : (
                    <p className="st-itemd">
                      {"Withdrawn by the applicant "}
                      <LocalTime
                        at={record.withdrawal.withdrawnAt}
                        style="day-time"
                      />
                      {record.withdrawal.replacementId === null ? (
                        ". Kept on the record with its evidence; it takes no further evidence."
                      ) : (
                        <>
                          {". Replaced by "}
                          {claimLink(
                            record.withdrawal.replacementId,
                            "another claim",
                          )}
                          {"; kept on the record with its evidence."}
                        </>
                      )}
                    </p>
                  )}
                  {/* DEV-001 release 5, pass 16d: the corrected claim names
                      the withdrawn claim it corrects, linked to its row (which
                      stays listed as withdrawn with its evidence), and says
                      when it keeps the same licence number. */}
                  {record.replacesId === undefined ||
                  record.replacesId === null ? null : (
                    <p className="st-itemd">
                      {/* The link names the claim ("License SYN-1 · State",
                          "Insurance with Carrier"), as "Replaced by" does. */}
                      {"Corrects the withdrawn "}
                      {claimLink(record.replacesId, "claim")}
                      {record.replacesSameNumber === true
                        ? " (same number). Check it again like any new claim."
                        : ". Check it like any new claim."}
                    </p>
                  )}
                  {/* DEV-001 release 5, pass 16e: a licence added as a plain
                      new claim with the number of one of the attorney's own
                      withdrawn licences names it too, linked to its row. */}
                  {record.sameNumberAsId === undefined ||
                  record.sameNumberAsId === null ? null : (
                    <p className="st-itemd">
                      {"Same number as a withdrawn licence: "}
                      {claimLink(record.sameNumberAsId, "a withdrawn claim")}
                      {". Check it again like any new claim."}
                    </p>
                  )}
                  {record.evidence.length === 0 ? (
                    <p className="st-itemd">
                      No verification evidence recorded
                    </p>
                  ) : (
                    <ol className="st-evlist">
                      {record.evidence.map((evidence) => (
                        <li key={evidence.id}>
                          <span className="st-evat">
                            <LocalTime
                              at={evidence.retrievedAt}
                              style="day-time"
                            />
                          </span>
                          <span className="st-evt">
                            <Status
                              tone={
                                evidence.discrepancy ? "warning" : "success"
                              }
                            >
                              {evidence.discrepancy
                                ? "Discrepancy"
                                : "Matches claim"}
                            </Status>{" "}
                            {evidence.artifactId === null
                              ? `${evidence.sourceType}: ${evidence.sourceReference}`
                              : "Uploaded source document"}
                            {` · ${evidence.method} · ${REVIEWER_WORDS[evidence.reviewer] ?? "reviewer not recorded"}`}
                            {evidence.summary === "" ? null : (
                              <span className="st-evs">{evidence.summary}</span>
                            )}
                          </span>
                          {evidence.artifactId === null ? null : (
                            <ArtifactDownload artifact={evidence.artifactId} />
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {/* DEV-001 release 6 pass 18f (RECONCILE 15-2): the
                      evidence action beside the record it verifies. */}
                  {findingsOpen && !withdrawn(record) ? (
                    <EvidenceForm
                      idPrefix={`evidence-${record.id}`}
                      disclosure={{
                        summary: "Record verification evidence",
                        hint:
                          record.evidence.length === 0
                            ? "No evidence yet"
                            : "Add another check",
                      }}
                      claims={[evidenceClaimOf(record)]}
                    />
                  ) : null}
                  {/* DEV-001 pass 16b: a targeted flag on a claim still on
                      file. */}
                  {flaggable &&
                  !withdrawn(record) &&
                  (record.kind === "license" || record.kind === "insurance") ? (
                    <div className="st-itemacts">
                      <FlagForCorrection
                        id={`flag-${record.id}`}
                        subject={claimTitleOf(record)}
                        suggestion={flagSuggestionOf(record)}
                      />
                    </div>
                  ) : null}
                </ItemRow>
              );
            })}
          </ItemList>
        )}
      </Block>
      {/* DEV-001 pass 16c: the discipline form behind a disclosure, closed
          until the reviewer opens it (and opened by itself after anything but
          success). DEV-001 release 6 pass 18f: the evidence form sits beside
          each verification record above. */}
      <Block title="Other checks" id="staff-review-evidence">
        {claims.length === 0 ? (
          <p className="st-emd">There is no record in your scope to verify.</p>
        ) : findingsOpen ? (
          <p className="st-emd">
            {toVerify.length === 0
              ? "Every record on file has evidence. Record more beside each record above."
              : `${toVerify.length} ${toVerify.length === 1 ? "record" : "records"} to verify: record the evidence beside each record above.`}
          </p>
        ) : (
          <p className="st-emd">
            Evidence can be recorded once the application is under review.
          </p>
        )}
        <NotAvailableYet
          what={["Run an automated check", "Use AI assistance"]}
          reason="automated and AI-assisted checks aren't connected; evidence is recorded by hand."
        />
        {view.disciplineJurisdictions.length > 0 && findingsOpen ? (
          <DisciplineForm
            disclosure={{
              summary: "Add a discipline record found at a source",
              hint: "A record the application doesn't claim, with its evidence",
            }}
            attorney={view.attorneyId}
            jurisdictions={view.disciplineJurisdictions}
            statuses={
              view.assessments.find(
                (entry) => entry.disciplineStatuses !== null,
              )?.disciplineStatuses ?? null
            }
          />
        ) : null}
      </Block>
      {/* DEV-001 pass 16b: each practice area decided in place, with its
          dossier, documents and the decisions its state offers. */}
      <Block title="Practice areas" id="staff-review-areas">
        {areas.length === 0 ? (
          <p className="st-emd">No practice area requested in your scope.</p>
        ) : (
          <ItemList label="Practice areas">
            {areas.map((record) => {
              const review = areaReviews.get(record.id) ?? null;
              const approvable =
                review === null
                  ? []
                  : (review.openRequest?.subcategoryIds ?? [])
                      .map((id) =>
                        review.subcategories.find((sub) => sub.id === id),
                      )
                      .filter(
                        (sub) => sub !== undefined && sub.approvalRequired,
                      )
                      .map((sub) => ({ id: sub!.id, name: sub!.name }));
              const decisions =
                review === null
                  ? []
                  : reviewActionsOf(review.header, review.openRequest);
              return (
                <ItemRow
                  key={record.id}
                  id={`finding-${record.id}`}
                  title={claimTitleOf(record)}
                  status={claimStateOf(record)}
                >
                  {review === null ? (
                    <p className="st-itemd">
                      This practice area&apos;s request can&apos;t be shown here
                      right now.
                    </p>
                  ) : (
                    <>
                      <AreaDossier review={review} />
                      <AreaDocuments review={review} />
                      {decisions.length === 0 ? (
                        <p className="st-itemd">
                          No decision is open on this practice area right now.
                        </p>
                      ) : (
                        <div
                          className="st-decbtns st-actrow st-areaacts"
                          role="group"
                          aria-label={`Decisions on ${areaNameOf(record.title)} · ${record.jurisdiction}`}
                        >
                          {decisions.map((action) => (
                            <ReviewForm
                              key={action}
                              membership={review.header.authorisationId}
                              request={
                                action === "suspend" ||
                                action === "reinstate" ||
                                action === "revoke"
                                  ? null
                                  : (review.openRequest?.id ?? null)
                              }
                              action={action}
                              subcategories={
                                action === "approve" ? approvable : undefined
                              }
                            />
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  <div className="st-itemacts">
                    {flaggable ? (
                      <FlagForCorrection
                        id={`flag-${record.id}`}
                        subject={`Practice area · ${areaNameOf(record.title)} · ${record.jurisdiction}`}
                        suggestion={flagSuggestionOf(record)}
                        hint="The applicant reads this line with the request. To let them update this practice area's own details, also use its Request more information."
                      />
                    ) : null}
                    <AppLink
                      className="st-link"
                      href={`/staff/verification/practice-areas/${record.id}`}
                    >
                      Open the full practice-area review
                    </AppLink>
                  </div>
                </ItemRow>
              );
            })}
          </ItemList>
        )}
        {areas.length > AREAS_IN_PLACE ? (
          <p className="st-emd">
            {`The first ${AREAS_IN_PLACE} practice areas are decided here; open the others on their own review.`}
          </p>
        ) : null}
      </Block>
      {/* DEV-001 pass 16b: every document of the application in one place:
          the practice areas' supporting documents and the staff source
          documents recorded as evidence. */}
      <Block title="Documents" id="staff-review-documents">
        {documentCount === 0 ? (
          <p className="st-emd">
            No documents on this application. Licences and insurance carry no
            applicant uploads; practice areas take supporting documents only
            where configuration asks for them.
          </p>
        ) : (
          <ul className="rz-docs">
            {areas.flatMap((record) => {
              const review = areaReviews.get(record.id) ?? null;
              const request =
                review === null
                  ? null
                  : (review.openRequest ??
                    review.requests.find((r) => r.state !== "draft") ??
                    null);
              const documents =
                review === null || request === null || review.documents === null
                  ? []
                  : (review.documents[request.id] ?? []);
              return documents.map((document, index) => (
                <li key={document.resourceId}>
                  <DocumentTile
                    name={`${areaNameOf(record.title)} · ${record.jurisdiction} · document ${index + 1}`}
                    mimeType={document.mimeType ?? null}
                    byteSize={document.byteSize ?? null}
                    detail="Supporting document, from the applicant"
                    sameOriginSrc={previewSrcOf(document)}
                    action={
                      <StaffDocumentOpenForm resource={document.resourceId} />
                    }
                  />
                </li>
              ));
            })}
            {claims.flatMap((record) =>
              record.evidence
                .filter((evidence) => evidence.artifactId !== null)
                .map((evidence) => (
                  <li key={evidence.id}>
                    <DocumentTile
                      name={`${claimTitleOf(record)} · source document`}
                      mimeType={null}
                      byteSize={null}
                      detail={
                        <>
                          {"Recorded by review staff "}
                          <LocalTime
                            at={evidence.retrievedAt}
                            style="day-time"
                          />
                        </>
                      }
                      action={
                        // Its one download form stays on its record's row.
                        <a className="st-link" href={`#finding-${record.id}`}>
                          Open with its record
                        </a>
                      }
                    />
                  </li>
                )),
            )}
          </ul>
        )}
      </Block>
      <Block title="Eligibility" id="staff-review-assessment">
        {view.assessments.length === 0 ? (
          <p className="st-emd">
            No jurisdiction in your scope has records to assess.
          </p>
        ) : (
          view.assessments.map((entry) => {
            const result = RESULT_LABELS[entry.assessment.result];
            return (
              <div key={entry.jurisdictionId} className="st-subcard">
                <div className="st-ptop">
                  <h3 className="st-h2s">{entry.jurisdiction}</h3>
                  <span className="grow"></span>
                  <Status tone={result.tone} emphasis="strong">
                    {result.label}
                  </Status>
                </div>
                {/* DEV-001 release 6 pass 18f (RECONCILE 16-1): the result
                    and a count, with each factor's Met / Not met under
                    details. */}
                <p className="st-emd">
                  {`${factorSummaryOf(entry.assessment.factors)} · as of `}
                  <LocalTime at={entry.assessment.asOf} />
                </p>
                <Disclosure summary="Each factor, met or not met">
                  <FactorRows
                    factors={entry.assessment.factors}
                    titleOf={titleOf}
                  />
                </Disclosure>
                {entry.canRecord ? (
                  <DeterminationForm
                    attorney={view.attorneyId}
                    jurisdiction={entry.jurisdictionId}
                    practiceAreas={view.practiceAreas}
                  />
                ) : null}
              </div>
            );
          })
        )}
        {view.evaluations.length === 0 ? null : (
          <Disclosure
            summary={`Recorded determinations (${view.evaluations.length})`}
          >
            <ItemList label="Recorded determinations">
              {view.evaluations.map((evaluation) => {
                const result = RESULT_LABELS[evaluation.result] ?? {
                  tone: "neutral" as const,
                  label: "Recorded",
                };
                return (
                  <ItemRow
                    key={evaluation.id}
                    title={`${evaluation.jurisdiction} · ${evaluation.context}`}
                    status={result}
                  >
                    <p className="st-itemd">
                      <LocalTime at={evaluation.evaluatedAt} />
                    </p>
                    <FactorRows
                      factors={evaluation.factors}
                      titleOf={titleOf}
                    />
                  </ItemRow>
                );
              })}
            </ItemList>
          </Disclosure>
        )}
      </Block>
      {profile === null ? null : (
        <Block
          title="Prepare an information request"
          id="staff-review-information"
        >
          {profile.transitions.includes("request_information") ? (
            <InformationRequestForm
              attorney={view.attorneyId}
              asks={informationAsksOf(view.records)}
            />
          ) : (
            <p className="st-emd">
              Only an application under review can be returned for more
              information.
            </p>
          )}
        </Block>
      )}
      <Block>
        <TechnicalDetails
          items={[
            ["Attorney profile", view.attorneyId],
            ...(profile === null
              ? []
              : ([["Stage", STAGE_WORDS[profile.stage]]] as const)),
            ...view.records.map(
              (record) => [claimTitleOf(record), record.id] as const,
            ),
            ...view.records.flatMap((record) =>
              record.status === null
                ? []
                : ([
                    [`${record.title} · recorded status`, record.status],
                  ] as const),
            ),
            ...view.records.flatMap((record) =>
              record.evidence.map(
                (evidence) =>
                  [
                    `Evidence ${evidence.id.slice(0, 8)}`,
                    `retrieved ${evidence.retrievedAt}${
                      evidence.sourceUri === ""
                        ? ""
                        : ` · ${evidence.sourceUri}`
                    }`,
                  ] as const,
              ),
            ),
          ]}
        />
      </Block>
    </>
  );

  const footer = (
    <DecisionBar
      id="staff-review-decisions"
      label="Decisions on this application"
      actions={actions}
      notice={approvalNotice}
    />
  );
  const title =
    profile === null ? "Attorney records in your scope" : profile.name;
  const sub = "Applicant · submitted through the attorney application";
  if (frame === "side") {
    return (
      <RecordSide
        titleId="staff-review-title"
        title={title}
        sub={sub}
        pills={status === null ? [] : [status]}
        reference={<RecordReference id={view.attorneyId} />}
        closeHref={closeHref}
        closeLabel="Back to the queue"
        fullHref={`/staff/verification/${view.attorneyId}`}
        footer={footer}
      >
        {blocks}
      </RecordSide>
    );
  }
  return (
    <RecordPanel
      titleId="staff-review-title"
      title={title}
      sub={sub}
      pill={status === null ? undefined : status}
      reference={<RecordReference id={view.attorneyId} />}
      back={{ href: closeHref, label: "Back to the queue" }}
    >
      {blocks}
      {footer}
    </RecordPanel>
  );
}
