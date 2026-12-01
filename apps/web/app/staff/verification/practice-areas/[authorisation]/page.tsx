// One practice-area membership's staff review (DEV-001 pass 5).
//
// Rendered on the server for every request and never indexed, behind the
// step-up gate. The membership header is the database's own scope-checked
// read (never the caller's own attorney profile); the requests, history and
// specializations are read under the row policies. Each action posts the
// one staff function, which decides again for the session's own identity.
// Staff identity and internal notes stay in the audit history; the attorney
// sees only the messages written to them. DEV-001 pass 6: each submitted
// request's supporting documents, each opened only through the database's
// own authorization of that resource for this staff member.
//
// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S10, 4.2 "visually
// connected"): the record panel in plain words (the attorney's application
// stage, each specialization's state), links both ways (the application in
// the review queue, the attorney's record, the catalog area), one actions
// row whose actions confirm in the design's dialog with the message and the
// internal note, and Technical details for the ids.

import type { Metadata } from "next";
import { connection } from "next/server";

import type { PracticeAreaRequest } from "../../../../../src/application/practice-areas.ts";
import {
  resolveStaffPracticeAreaReview,
  type RequestDocument,
} from "../../../../../src/application/staff-practice-areas.ts";
import { STAFF_PRACTICE_AREA_SOURCES } from "../../../../../src/infrastructure/staff/staff-practice-area-adapter.ts";
import { Disclosure } from "../../../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../../../src/presentation/local-time.tsx";
import { RecordReference } from "../../../../../src/presentation/record-reference.tsx";
import { TechnicalDetails } from "../../../../../src/presentation/staff-record.tsx";
import {
  APPROVAL_NOTE,
  EVENT_LABELS,
  MEMBERSHIP_LABELS,
  REQUEST_KIND_LABELS,
  REQUEST_ORIGIN_LABELS,
  REQUEST_STATE_LABELS,
  STAFF_ACTOR_LABELS,
} from "../../../../../src/presentation/practice-area-labels.ts";
import {
  Block,
  DenyCard,
  KeyValues,
  RecordPanel,
  StaffBody,
  StaffHeader,
  Timeline,
} from "../../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../../account/gate.ts";
import {
  RecordedNotice,
  ReviewForm,
  StaffDocumentOpenForm,
} from "../forms.tsx";

export const metadata: Metadata = {
  title: "Practice-area review",
  robots: { index: false, follow: false },
};

const TITLE_ID = "staff-practice-area-title";

// DEV-001 release 4 (pass 15a): the attorney's application stage and a
// specialization's state in plain words.
const STAGE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  applicant: "With the applicant",
  under_review: "Under review",
  approved: "Approved",
  suspended: "Suspended",
  removed: "Removed",
});

const SELECTION_WORDS: Readonly<Record<string, string>> = Object.freeze({
  selected: "selected",
  approved: "approved",
  denied: "not approved",
  removed: "removed",
});

// DEV-001 pass 6: a request's supporting documents, each with its download.
function Documents({
  documents,
}: {
  readonly documents: readonly RequestDocument[] | undefined | null;
}) {
  if (documents === null) {
    return (
      <p className="sm">
        The supporting documents could not be shown right now.
      </p>
    );
  }
  if (documents === undefined || documents.length === 0) {
    return <p className="sm">No supporting documents.</p>;
  }
  return (
    <ul className="sm">
      {documents.map((document, index) => (
        <li key={document.resourceId}>
          Document {index + 1}, added{" "}
          <LocalTime at={document.createdAt} style="datetime" />
          <StaffDocumentOpenForm resource={document.resourceId} />
        </li>
      ))}
    </ul>
  );
}

function Dossier({
  request,
  names,
}: {
  readonly request: PracticeAreaRequest;
  readonly names: ReadonlyMap<string, string>;
}) {
  const questions = request.requirements?.questions ?? [];
  const acks = request.requirements?.acknowledgments ?? [];
  return (
    <KeyValues
      items={[
        ["Request", REQUEST_KIND_LABELS[request.kind]],
        ["Origin", REQUEST_ORIGIN_LABELS[request.origin]],
        ["State", REQUEST_STATE_LABELS[request.state].label],
        ["Statement", request.statement ?? "None given"],
        ...questions.map(
          (q) => [q.label, request.answers[q.key] ?? "No answer"] as const,
        ),
        ...acks.map(
          (a) =>
            [
              a.text,
              request.acknowledgedKeys.includes(a.key)
                ? "Acknowledged"
                : "Not acknowledged",
            ] as const,
        ),
        [
          "Specializations",
          request.subcategoryIds.length === 0
            ? "None"
            : request.subcategoryIds
                .map((id) => names.get(id) ?? "Unknown")
                .join(", "),
        ],
        [
          "Submitted",
          request.submittedAt === null ? (
            "—"
          ) : (
            <LocalTime at={request.submittedAt} style="datetime" />
          ),
        ],
      ]}
    />
  );
}

export default async function StaffPracticeAreaReviewPage({
  params,
}: {
  readonly params: Promise<{ readonly authorisation: string }>;
}) {
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/verification/practice-areas/[authorisation]",
    params,
  );
  const { authorisation } = await params;
  const view = await resolveStaffPracticeAreaReview(
    STAFF_PRACTICE_AREA_SOURCES,
    authorisation,
  );
  if (view.status !== "ready") {
    return (
      <>
        <StaffHeader titleId={TITLE_ID} title="Practice-area review" />
        <StaffBody>
          <DenyCard
            pill={
              view.status === "unavailable"
                ? "Unavailable"
                : view.status === "denied"
                  ? "No verification access"
                  : "Not available"
            }
            tone={view.status === "unavailable" ? "error" : "warning"}
            role={view.status === "unavailable" ? "alert" : "status"}
            links={
              <a
                className="btn btn-line btn-sm"
                href="/staff/verification/practice-areas"
              >
                Practice-area queue
              </a>
            }
          >
            {view.status === "unavailable"
              ? "This review could not be opened right now."
              : "This membership is not one this account may review."}
          </DenyCard>
        </StaffBody>
      </>
    );
  }
  const { header, openRequest } = view;
  const names = new Map(view.subcategories.map((s) => [s.id, s.name]));
  const status =
    MEMBERSHIP_LABELS[header.status as keyof typeof MEMBERSHIP_LABELS] ??
    MEMBERSHIP_LABELS.other;
  const approvable = (openRequest?.subcategoryIds ?? [])
    .map((id) => view.subcategories.find((s) => s.id === id))
    .filter((s) => s !== undefined && s.approvalRequired)
    .map((s) => ({ id: s!.id, name: s!.name }));
  const bare =
    openRequest === null &&
    header.status === "requested" &&
    header.decidedAt === null;
  const membershipActions =
    header.status === "authorised" || header.status === "suspended";
  // DEV-001 release 4 (pass 15a): the actions the record's state offers, as
  // before, in one row.
  const actions = [
    ...(openRequest !== null && openRequest.state === "submitted"
      ? [
          <ReviewForm
            key="start_review"
            membership={header.authorisationId}
            request={openRequest.id}
            action="start_review"
          />,
        ]
      : []),
    ...(openRequest !== null || bare
      ? [
          <ReviewForm
            key="approve"
            membership={header.authorisationId}
            request={openRequest?.id ?? null}
            action="approve"
            subcategories={approvable}
          />,
        ]
      : []),
    ...((openRequest !== null &&
      (openRequest.state === "submitted" ||
        openRequest.state === "under_review")) ||
    bare
      ? [
          <ReviewForm
            key="request_information"
            membership={header.authorisationId}
            request={openRequest?.id ?? null}
            action="request_information"
          />,
        ]
      : []),
    ...(openRequest !== null || bare
      ? [
          <ReviewForm
            key="deny"
            membership={header.authorisationId}
            request={openRequest?.id ?? null}
            action="deny"
          />,
        ]
      : []),
    ...(membershipActions
      ? [
          <ReviewForm
            key={header.status === "authorised" ? "suspend" : "reinstate"}
            membership={header.authorisationId}
            request={null}
            action={header.status === "authorised" ? "suspend" : "reinstate"}
          />,
          <ReviewForm
            key="revoke"
            membership={header.authorisationId}
            request={null}
            action="revoke"
          />,
        ]
      : []),
  ];
  return (
    <>
      <StaffHeader
        titleId={TITLE_ID}
        title="Practice-area review"
        subtitle={APPROVAL_NOTE}
      />
      <StaffBody>
        <RecordPanel
          titleId="staff-practice-area-record"
          title={`${header.practiceArea} · ${header.jurisdiction}`}
          sub={header.displayName ?? "Name not set"}
          pill={{ tone: status.tone, label: status.label }}
          reference={<RecordReference id={header.authorisationId} />}
          back={{
            href: "/staff/verification/practice-areas",
            label: "Practice-area queue",
          }}
        >
          {/* DEV-001 (hosted E2E D7): stays after a decided form is gone. */}
          <RecordedNotice />
          <div className="st-links st-reclinks">
            <a
              className="btn btn-line btn-sm"
              href={`/staff/verification?record=${header.attorneyId}`}
            >
              Open the application
            </a>
            <a
              className="btn btn-line btn-sm"
              href={`/staff/attorneys/${header.attorneyId}`}
            >
              Attorney record
            </a>
            <a
              className="btn btn-quiet btn-sm"
              href={`/staff/catalog?area=${header.practiceAreaId}`}
            >
              {`${header.practiceArea} in the catalog`}
            </a>
          </div>
          <Block title="Actions">
            {actions.length === 0 ? (
              <p className="st-emd">
                No decision is open on this practice area right now.
              </p>
            ) : (
              <div className="st-decbtns st-actrow">{actions}</div>
            )}
          </Block>
          <Block title="Attorney">
            <KeyValues
              items={[
                ["Name", header.displayName ?? "Name not set"],
                ["Application", STAGE_WORDS[header.profileState] ?? "Recorded"],
                [
                  "Other approved practice areas",
                  header.approvedAreas.length === 0
                    ? "None"
                    : header.approvedAreas.join(", "),
                ],
              ]}
            />
          </Block>
          <Block title="Membership">
            <KeyValues
              items={[
                ["Status", status.label],
                [
                  "Requested",
                  <LocalTime
                    key="requested"
                    at={header.requestedAt}
                    style="datetime"
                  />,
                ],
                [
                  "Approved from",
                  header.effectiveFrom === null ? (
                    "—"
                  ) : (
                    <LocalTime
                      key="from"
                      at={header.effectiveFrom}
                      style="date"
                    />
                  ),
                ],
                [
                  "Approved until",
                  header.effectiveUntil === null ? (
                    "—"
                  ) : (
                    <LocalTime
                      key="until"
                      at={header.effectiveUntil}
                      style="date"
                    />
                  ),
                ],
                [
                  "Specializations",
                  view.selections.length === 0
                    ? "None"
                    : view.selections
                        .map(
                          (s) =>
                            `${names.get(s.subcategoryId) ?? "Unknown"} (${SELECTION_WORDS[s.state] ?? "recorded"})`,
                        )
                        .join(", "),
                ],
              ]}
            />
          </Block>
          {openRequest === null ? null : (
            <Block title="Open request">
              <Dossier request={openRequest} names={names} />
              <Documents
                documents={
                  view.documents === null
                    ? null
                    : view.documents[openRequest.id]
                }
              />
            </Block>
          )}
          {bare ? (
            <Block title="Open request">
              <p className="sm">
                Requested without supporting information (before requests
                carried a dossier). Request more information, or decide.
              </p>
            </Block>
          ) : null}
          <Block title="Requests">
            {view.requests.length === 0 ? (
              <p className="sm">No requests with a dossier.</p>
            ) : (
              view.requests.map((request) => (
                <Disclosure
                  key={request.id}
                  summary={`${REQUEST_KIND_LABELS[request.kind]} · ${REQUEST_STATE_LABELS[request.state].label}`}
                >
                  <Dossier request={request} names={names} />
                  {request.state === "draft" ? null : (
                    <Documents
                      documents={
                        view.documents === null
                          ? null
                          : view.documents[request.id]
                      }
                    />
                  )}
                </Disclosure>
              ))
            )}
          </Block>
          <Block title="History">
            <Timeline
              none="Nothing has happened yet."
              items={view.events.map((event) => ({
                key: event.id,
                at: <LocalTime at={event.occurredAt} style="day-time" />,
                text: `${EVENT_LABELS[event.type]} (${STAFF_ACTOR_LABELS[event.actor]})${event.message === null ? "" : ` — ${event.message}`}`,
              }))}
            />
          </Block>
          <Block>
            <TechnicalDetails
              items={[
                ["Membership", header.authorisationId],
                ["Attorney profile", header.attorneyId],
                ["Practice area", header.practiceAreaId],
                ...view.requests.map(
                  (request) =>
                    [
                      `${REQUEST_KIND_LABELS[request.kind]} request`,
                      request.id,
                    ] as const,
                ),
              ]}
            />
          </Block>
        </RecordPanel>
      </StaffBody>
    </>
  );
}
