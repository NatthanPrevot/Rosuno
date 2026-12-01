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

import type { ReactNode } from "react";

import {
  resolveStaffPhoto,
  type PhotoState,
} from "../../../src/application/attorney-photo.ts";
import { resolveAttorneyProfile } from "../../../src/application/discovery.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import type { StaffReviewView } from "../../../src/application/staff-verification.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import {
  Alert,
  Disclosure,
  Status,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  FACTOR_LABELS,
  OUTCOME_LABELS,
  RESULT_LABELS,
  reasonLabel,
} from "../../../src/presentation/professional-labels.ts";
import { RecordReference } from "../../../src/presentation/record-reference.tsx";
import {
  DecisionBar,
  ItemList,
  ItemRow,
  RecordSide,
  TechnicalDetails,
  type DecisionAction,
} from "../../../src/presentation/staff-record.tsx";
import {
  areaNameOf,
  claimStateOf,
  claimTitleOf,
  datesInWords,
  decisionsOf,
  informationAsksOf,
  queueStatusOf,
  REVIEWER_WORDS,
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
  InformationRequestForm,
  PhotoReviewForm,
  RecordedNotice,
  StageDecision,
} from "./forms.tsx";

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
};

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
  return { photo, listedNow };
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
  const claimNamed = (recordId: string | null | undefined) => {
    const record =
      recordId === null || recordId === undefined
        ? undefined
        : view.records.find((entry) => entry.id === recordId);
    return record === undefined ? "another claim" : claimTitleOf(record);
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
  const actions: DecisionAction[] = decisions.map((decision) => ({
    key: decision.key,
    label: decision.label,
    reason: decision.reason,
    offered: !decision.available ? null : decision.key === "approve" ? (
      <StageDecision attorney={view.attorneyId} intent="approve" />
    ) : decision.key === "suspend" ? (
      <StageDecision attorney={view.attorneyId} intent="suspend" />
    ) : decision.key === "decline" ? (
      <DeclineDecision attorney={view.attorneyId} />
    ) : decision.key === "request_information" ? (
      <a className="btn btn-line btn-sm" href="#staff-review-information">
        Request more information
      </a>
    ) : (
      <a className="btn btn-line btn-sm" href="#staff-review-assessment">
        Determine eligibility
      </a>
    ),
  }));

  const blocks: ReactNode = (
    <>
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
        <Note>
          Each status is separate. An application&apos;s stage doesn&apos;t
          verify credentials, authorize a practice area or make an attorney
          eligible, and being eligible isn&apos;t being listed.
        </Note>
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
                  {steps.map((step) => (
                    <li key={step.label} data-done={String(step.done)}>
                      <a className="st-link" href={step.href}>
                        {step.label}
                      </a>
                      {": "}
                      {step.done === null
                        ? "needs jurisdiction-free access to see"
                        : step.done
                          ? "done"
                          : "not yet"}
                      {step.done === false && step.note !== null ? (
                        <span className="st-checknote">{step.note}</span>
                      ) : null}
                    </li>
                  ))}
                  <li>
                    <b>Listed now</b>
                    {": "}
                    {listed === "ready" ? (
                      <>
                        {"yes. "}
                        <a
                          className="st-link"
                          href={`/attorneys/${view.attorneyId}?jurisdiction=${entry.jurisdictionId}`}
                        >
                          Open the public profile
                        </a>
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
        <p className="st-emd">
          Listing follows the current assessment, never a recorded
          determination: the attorney is listed in a jurisdiction once its
          assessment is eligible, the jurisdiction isn&apos;t on the waitlist,
          restricted or suspended, and their public name can be shown. Recording
          a determination keeps a dated record only. Offers and hours are set by
          the attorney; they decide what clients can book, not whether the
          profile is listed.
        </p>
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
                  ) || "No further details"
                }
              />
            ))}
          </ItemList>
        )}
        <Note>Provided by the applicant and not verified.</Note>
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
                  <Disclosure summary="Approve the photo">
                    <Text tone="muted">
                      Approval lets the photo show on the attorney&apos;s public
                      profile wherever the profile is listed.
                    </Text>
                    <PhotoReviewForm
                      attorney={view.attorneyId}
                      photo={photo.photo.sha256}
                      decision="publish"
                    />
                  </Disclosure>
                  <Disclosure summary="Reject the photo">
                    <PhotoReviewForm
                      attorney={view.attorneyId}
                      photo={photo.photo.sha256}
                      decision="reject"
                    />
                  </Disclosure>
                </>
              ) : null}
            </>
          )}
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
                      {record.withdrawal.replacementId === null
                        ? ". Kept on the record with its evidence; it takes no further evidence."
                        : `. Replaced by ${claimNamed(record.withdrawal.replacementId)}; kept on the record with its evidence.`}
                    </p>
                  )}
                  {record.replacesId === undefined ||
                  record.replacesId === null ? null : (
                    <p className="st-itemd">
                      {`Corrected claim, replacing ${claimNamed(record.replacesId)}.`}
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
                </ItemRow>
              );
            })}
          </ItemList>
        )}
      </Block>
      <Block title="Record verification evidence" id="staff-review-evidence">
        {claims.length === 0 ? (
          <p className="st-emd">There is no record in your scope to verify.</p>
        ) : findingsOpen ? (
          <EvidenceForm
            claims={verifiable.map((record) => ({
              kind: record.kind,
              id: record.id,
              label: claimTitleOf(record),
              licenceStatuses:
                record.kind === "license"
                  ? (assessmentOf(record.jurisdictionId)?.licenceStatuses ??
                    null)
                  : null,
              disciplineStatuses:
                record.kind === "discipline"
                  ? (assessmentOf(record.jurisdictionId)?.disciplineStatuses ??
                    null)
                  : null,
            }))}
          />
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
          <Disclosure summary="Add a discipline record found at a source">
            <DisciplineForm
              attorney={view.attorneyId}
              jurisdictions={view.disciplineJurisdictions}
              statuses={
                view.assessments.find(
                  (entry) => entry.disciplineStatuses !== null,
                )?.disciplineStatuses ?? null
              }
            />
          </Disclosure>
        ) : null}
      </Block>
      <Block title="Practice-area authorisations" id="staff-review-areas">
        {areas.length === 0 ? (
          <p className="st-emd">No practice area requested in your scope.</p>
        ) : (
          <ItemList label="Practice-area authorisations">
            {areas.map((record) => (
              <ItemRow
                key={record.id}
                id={`finding-${record.id}`}
                title={claimTitleOf(record)}
                status={claimStateOf(record)}
              >
                {/* DEV-001 pass 5: practice areas are decided on their own
                    review, with the attorney's dossier and history. */}
                <a
                  className="st-link"
                  href={`/staff/verification/practice-areas/${record.id}`}
                >
                  Open the practice-area request
                </a>
              </ItemRow>
            ))}
          </ItemList>
        )}
      </Block>
      <Block title="Eligibility" id="staff-review-assessment">
        <Note>
          Worked out now from the current records, evidence and the approved
          policy, and never stored by viewing it. Eligibility isn&apos;t
          bookability or marketplace activation.
        </Note>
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
                <p className="st-emd">
                  {"As of "}
                  <LocalTime at={entry.assessment.asOf} />
                </p>
                <FactorRows
                  factors={entry.assessment.factors}
                  titleOf={titleOf}
                />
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
