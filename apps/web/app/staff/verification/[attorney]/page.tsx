// Staff review of one attorney's application and records (P3-003).
//
// Rendered on the server for every request. The route segment only names
// which attorney to look at: a fresh Staff identity and the database's own
// verification scope predicate decide access, every record shown is read
// through the reviewer's own session under the row policies, and an
// attorney outside that scope looks exactly like one that does not exist.
// Current assessments are computed for display and never persisted; a
// determination is recorded only when a reviewer explicitly asks for one.
// MVP-001 S3: a finding whose source is an uploaded document offers its
// download, which the server authorizes again for each request.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Applications &
// verification record): the design's record panel with the application,
// the professional records and their evidence, the current assessment
// (shown, never recorded), the recorded determinations and the history,
// each with its unchanged forms.
//
// DEV-001 (journey fixes, S-APP-2): a "What remains before listing" block,
// per jurisdiction of the records in scope, from the data this page already
// read: the profile stage (when in scope), whether a licence there has a
// recorded source check, whether a practice area there is authorised, and the
// current assessment's result, each line linking to where it is decided;
// offers and hours are set by the attorney. A "Recorded" notice stays in view
// after any change on the page (hosted-test D5).
//
// DEV-001 pass 5 (Feature 4): a "Profile photo" block (with the profile in
// scope): the attorney's photo, previewed privately through the photo route,
// its state, and Approve and Reject while it waits for review.
//
// DEV-001 hosted E2E r116 R9: every time on the record (evidence retrieval,
// the assessment's as-of instant, the recorded determinations and the
// application history) is shown as its exact UTC minute (instantShown), the
// audit record's own time, never as a raw ISO string.
//
// DEV-001 release 4 (approved but not listed): "What remains before listing"
// follows the directory's own rule from what this page already computed: the
// licence line is met only when the current assessment's licence factor is
// (with each licence's own reason and a link to that licence's finding form),
// the policy, insurance and discipline lines likewise, the practice-area line
// says it matters for practice-area filters only, and a "Listed now" line
// gives the public profile read exactly as a visitor's page makes it. Listing
// never uses a recorded determination, and the note says so. The factor
// tables show each record's own outcome and reason, and a licence's finding
// form chooses its reported status from the policy's own lists.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveStaffPhoto,
  type PhotoState,
} from "../../../../src/application/attorney-photo.ts";
import { resolveAttorneyProfile } from "../../../../src/application/discovery.ts";
import type { ProfileState } from "../../../../src/application/professional-records.ts";
import {
  instantShown,
  resolveStaffReview,
} from "../../../../src/application/staff-verification.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../../src/infrastructure/staff/staff-verification-adapter.ts";
import { AttorneyPortrait } from "../../../../src/presentation/attorney-portrait.tsx";
import {
  Alert,
  Disclosure,
  Status,
  Table,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  FACTOR_LABELS,
  OUTCOME_LABELS,
  RESULT_LABELS,
  reasonLabel,
} from "../../../../src/presentation/professional-labels.ts";
import {
  Block,
  DenyCard,
  KeyValues,
  Pill,
  RecordPanel,
  StaffBody,
  StaffHeader,
  Timeline,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import {
  ArtifactDownload,
  DeterminationForm,
  DisciplineForm,
  FindingForm,
  PhotoReviewForm,
  RecordedNotice,
  SourceUnavailableForm,
  StageForm,
} from "../forms.tsx";

export const metadata: Metadata = {
  title: "Verification review",
  robots: { index: false, follow: false },
};

const STAGE_LABELS: Readonly<Record<ProfileState, string>> = {
  applicant: "Applicant (returned or not yet submitted)",
  under_review: "Under review",
  approved: "Approved (profile stage only)",
  suspended: "Suspended",
  removed: "Removed",
};

// DEV-001 pass 5 (Feature 4): the profile photo's states.
const PHOTO_STATES: Readonly<Record<PhotoState, string>> = {
  pending_review: "Waiting for review",
  published: "Published",
  rejected: "Rejected",
};

const TITLE_ID = "staff-review-title";

const BACK = { href: "/staff/verification", label: "Back to the queue" };

function BackToQueue() {
  return (
    <div className="st-links">
      <a className="btn btn-line btn-sm" href={BACK.href}>
        {BACK.label}
      </a>
    </div>
  );
}

type Factor = {
  readonly factor: string;
  readonly outcome: string;
  readonly reason: string;
  // DEV-001 release 4: each record's own outcome and reason (the current
  // assessment's; a recorded determination's factors have none here).
  readonly records?: readonly {
    readonly id: string;
    readonly outcome: string;
    readonly reason: string;
  }[];
};

function FactorTable({
  id,
  caption,
  factors,
  titleOf = () => "A record",
}: {
  readonly id: string;
  readonly caption: string;
  readonly factors: readonly Factor[];
  // DEV-001 release 4: a record's own title on this page.
  readonly titleOf?: (recordId: string) => string;
}) {
  return (
    <Table id={id} caption={caption}>
      <thead>
        <tr>
          <th scope="col">Factor</th>
          <th scope="col">Outcome</th>
          <th scope="col">Reason</th>
        </tr>
      </thead>
      <tbody>
        {factors.map((factor) => {
          const outcome = OUTCOME_LABELS[factor.outcome] ?? {
            tone: "neutral",
            label: "Recorded",
          };
          return (
            <tr key={factor.factor}>
              <th scope="row">
                {FACTOR_LABELS[factor.factor] ?? factor.factor}
              </th>
              <td>
                <Status tone={outcome.tone}>{outcome.label}</Status>
              </td>
              <td>
                {reasonLabel(factor.reason)}
                {(factor.records ?? []).length === 0 ? null : (
                  <ul className="st-recreasons">
                    {(factor.records ?? []).map((record) => (
                      <li key={record.id}>
                        {`${titleOf(record.id)}: ${
                          OUTCOME_LABELS[record.outcome]?.label ?? "Recorded"
                        }. ${reasonLabel(record.reason)}`}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export default async function StaffReviewPage({
  params,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/verification/[attorney]", params);
  const { attorney } = await params;
  const view = await resolveStaffReview(STAFF_VERIFICATION_SOURCES, attorney);
  if (view.status === "sign-in-required") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Sign in to continue" />
        <StaffBody>
          <DenyCard
            pill="Signed out"
            tone="neutral"
            role="status"
            links={
              <a
                className="btn btn-ink btn-sm"
                href={`/sign-in?continuation=%2Fstaff%2Fverification%2F${encodeURIComponent(attorney)}`}
              >
                Sign in
              </a>
            }
          >
            Verification review is available only to signed-in staff.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "denied") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Review not available" />
        <StaffBody>
          <DenyCard
            pill="Not available"
            tone="warning"
            role="status"
            links={
              <a className="btn btn-line btn-sm" href={BACK.href}>
                {BACK.label}
              </a>
            }
          >
            There is nothing to review here within your current verification
            access.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  if (view.status === "unavailable") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Review unavailable" />
        <StaffBody>
          <DenyCard
            pill="The review could not be opened"
            tone="error"
            role="alert"
            links={
              <a className="btn btn-line btn-sm" href={BACK.href}>
                {BACK.label}
              </a>
            }
          >
            This review could not be opened right now. Please try again later.
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  const profile = view.profile;
  const photo =
    profile === null
      ? null
      : await resolveStaffPhoto(ATTORNEY_PHOTO_SOURCES, view.attorneyId);
  // DEV-001 release 4: whether the profile is listed in each assessed
  // jurisdiction now, as the public profile read answers a visitor.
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
            ).status,
          ] as const,
      ),
    ),
  );
  const titleOf = (recordId: string) =>
    view.records.find((record) => record.id === recordId)?.title ?? "A record";
  const statusesOf = (jurisdictionId: string | null) =>
    view.assessments.find((entry) => entry.jurisdictionId === jurisdictionId)
      ?.licenceStatuses ?? null;
  return (
    <RecordPanel
      titleId={TITLE_ID}
      title={profile === null ? "Attorney records in your scope" : profile.name}
      sub="Attorney application and professional records"
      pill={
        profile === null
          ? undefined
          : { tone: "neutral", label: STAGE_LABELS[profile.stage] }
      }
      back={BACK}
    >
      <RecordedNotice />
      <Block title="What remains before listing" id="staff-review-listing">
        {view.assessments.length === 0 ? (
          <p className="st-emd">
            No jurisdiction in your scope has records to assess yet.
          </p>
        ) : (
          view.assessments.map((entry) => {
            const here = view.records.filter(
              (record) => record.jurisdictionId === entry.jurisdictionId,
            );
            const areaAuthorised = here.some(
              (record) =>
                record.kind === "practice_area_authorisation" &&
                record.details.some(
                  ([label, value]) =>
                    label === "Status" && value === "authorised",
                ),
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
                label: "Profile stage approved",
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
                href: "#staff-review-records",
                note: null,
              },
            ];
            return (
              <div key={entry.jurisdictionId} className="st-subcard">
                <div className="st-ptop">
                  <h3 className="st-h2s">{entry.jurisdiction}</h3>
                  <span className="grow"></span>
                  <Status tone={result.tone}>
                    {`Assessment: ${result.label}`}
                  </Status>
                </div>
                <ul className="st-checks">
                  {steps.map((step) => (
                    <li key={step.label}>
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
          assessment is eligible, the jurisdiction isn&apos;t on the waitlist
          and their public name can be shown. Recording a determination keeps a
          dated record only. Offers and hours are set by the attorney; they
          decide what clients can book, not whether the profile is listed.
        </p>
      </Block>
      {profile === null ? (
        <Block>
          <Alert tone="information" title="Profile not in your scope">
            Profile details and profile-stage changes need jurisdiction-free
            access. The records below are those in your jurisdictions.
          </Alert>
        </Block>
      ) : (
        <Block title="Application" id="staff-review-application">
          <KeyValues
            items={[
              [
                "Profile stage",
                <Status key="stage" tone="neutral">
                  {STAGE_LABELS[profile.stage]}
                </Status>,
              ],
              ["Headline", profile.headline || "Not provided"],
              ["Years of experience", profile.yearsExperience],
            ]}
          />
          {profile.transitions.length === 0 ? (
            <p className="st-emd">
              No profile-stage change is available from this stage here.
            </p>
          ) : (
            profile.transitions.map((intent) => (
              <Disclosure
                key={intent}
                summary={
                  intent === "approve"
                    ? "Approve the profile stage"
                    : intent === "request_information"
                      ? "Request more information"
                      : "Suspend the profile"
                }
              >
                {intent === "approve" ? (
                  <Text tone="muted">
                    Approval records a profile stage only. It is not
                    verification, eligibility, or bookability.
                  </Text>
                ) : null}
                <StageForm attorney={view.attorneyId} intent={intent} />
              </Disclosure>
            ))
          )}
        </Block>
      )}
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

      <Block
        title="Professional records and evidence"
        id="staff-review-records"
      >
        {view.records.length === 0 ? (
          <p className="st-emd">No professional records in your scope.</p>
        ) : (
          view.records.map((record) => (
            <article
              key={record.id}
              className="st-subcard"
              aria-labelledby={`record-${record.id}`}
            >
              <h3 className="st-h2s" id={`record-${record.id}`}>
                {/* DEV-001 (hosted E2E D11): each title already names its
                    kind ("License …", "Practice area: …"). */}
                {`${record.title} (${record.jurisdiction})`}
              </h3>
              <KeyValues items={record.details} />
              {record.evidence.length === 0 ? (
                <Pill tone="warning">No verification evidence recorded</Pill>
              ) : (
                <Table
                  id={`evidence-${record.id}`}
                  caption="Verification evidence, newest first"
                >
                  <thead>
                    <tr>
                      <th scope="col">Retrieved</th>
                      <th scope="col">Source</th>
                      <th scope="col">Method</th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Reviewer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.evidence.map((evidence) => (
                      <tr key={evidence.id}>
                        <td>{instantShown(evidence.retrievedAt)}</td>
                        <td>
                          {evidence.artifactId === null ? (
                            `${evidence.sourceType}: ${evidence.sourceReference}`
                          ) : (
                            <>
                              <Text size="small">Uploaded source document</Text>
                              <ArtifactDownload
                                artifact={evidence.artifactId}
                              />
                            </>
                          )}
                        </td>
                        <td>{evidence.method}</td>
                        <td>
                          <Status
                            tone={evidence.discrepancy ? "warning" : "success"}
                          >
                            {evidence.discrepancy
                              ? "Discrepancy"
                              : "Matches claim"}
                          </Status>
                          <Text size="small">{evidence.summary}</Text>
                        </td>
                        <td>{evidence.reviewer}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {record.canRecordFinding ? (
                <>
                  <div id={`finding-${record.id}`}>
                    <Disclosure summary="Record a source-grounded finding">
                      <FindingForm
                        kind={record.kind}
                        record={record.id}
                        statuses={
                          record.kind === "license"
                            ? statusesOf(record.jurisdictionId)
                            : null
                        }
                      />
                    </Disclosure>
                  </div>
                  <Disclosure summary="Record that the source was unavailable">
                    <SourceUnavailableForm
                      kind={record.kind}
                      record={record.id}
                    />
                  </Disclosure>
                </>
              ) : (
                <p className="st-emd">
                  Findings can be recorded once the application is under review.
                </p>
              )}
              {/* DEV-001 pass 5: practice areas are decided on their own
                  review page, with the attorney's dossier and history. */}
              {record.kind === "practice_area_authorisation" ? (
                <p className="sm">
                  <a
                    className="link"
                    href={`/staff/verification/practice-areas/${record.id}`}
                  >
                    Open the practice-area review
                  </a>
                </p>
              ) : null}
            </article>
          ))
        )}
        {view.disciplineJurisdictions.length > 0 ? (
          <Disclosure summary="Record a discipline finding from a source">
            <DisciplineForm
              attorney={view.attorneyId}
              jurisdictions={view.disciplineJurisdictions}
            />
          </Disclosure>
        ) : null}
      </Block>

      <Block
        title="Current eligibility assessment"
        id="staff-review-assessment"
      >
        <Alert tone="information" title="Shown, not recorded">
          These assessments are computed now from current records, evidence, and
          applicable approved policy. Viewing them records nothing. Eligibility
          is not bookability or marketplace activation.
        </Alert>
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
                <FactorTable
                  id={`assessment-${entry.jurisdictionId}`}
                  caption={`Factors as of ${instantShown(entry.assessment.asOf)}`}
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
      </Block>

      <Block title="Recorded eligibility determinations">
        {view.evaluations.length === 0 ? (
          <p className="st-emd">No determinations recorded in your scope.</p>
        ) : (
          view.evaluations.map((evaluation) => {
            const result = RESULT_LABELS[evaluation.result] ?? {
              tone: "neutral" as const,
              label: "Recorded",
            };
            return (
              <Disclosure
                key={evaluation.id}
                summary={`${instantShown(evaluation.evaluatedAt)}: ${evaluation.jurisdiction}, ${evaluation.context}: ${result.label}`}
              >
                <FactorTable
                  id={`evaluation-${evaluation.id}`}
                  caption="Recorded factors (immutable)"
                  factors={evaluation.factors}
                />
              </Disclosure>
            );
          })
        )}
      </Block>

      {view.global ? (
        <Block title="Application history">
          <Timeline
            items={view.history.map((entry, index) => ({
              key: `${entry.occurredAt}-${index}`,
              at: instantShown(entry.occurredAt),
              text:
                entry.detail === ""
                  ? entry.action
                  : `${entry.action}: ${entry.detail}`,
            }))}
            none="No recorded history."
          />
        </Block>
      ) : null}
      <Block>
        <BackToQueue />
      </Block>
    </RecordPanel>
  );
}
