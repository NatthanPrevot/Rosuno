// One practice-area request (DEV-001 pass 5).
//
// Rendered on the server for every request and never indexed, behind the
// step-up gate. Only one of the attorney's own requests is shown (the route
// parameter only names it; the database's own-row policies decide). Its
// supporting information is editable while it is a draft or information is
// requested; the history shows what the attorney may see (staff identity
// and internal notes are never shown). DEV-001 pass 6: its supporting
// documents (upload within the requirements' maximum and removal while it
// is editable; opening one's own document).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolvePracticeAreaRequest } from "../../../../../src/application/practice-areas.ts";
import { routePathOf } from "../../../../../src/application/session-assurance.ts";
import {
  protectedContinuationOf,
  signInPathTo,
} from "../../../../../src/application/sign-in-continuation.ts";
import { isPreProductionEnvironment } from "../../../../../src/infrastructure/environment/environment-configuration.ts";
import { PRACTICE_AREA_SOURCES } from "../../../../../src/infrastructure/professional/practice-area-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  Pill,
  PROFILE_PAGES,
} from "../../../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../../../src/presentation/local-time.tsx";
import {
  ACTOR_LABELS,
  APPROVAL_NOTE,
  EVENT_LABELS,
  gapText,
  REQUEST_KIND_LABELS,
  REQUEST_ORIGIN_LABELS,
  REQUEST_STATE_LABELS,
} from "../../../../../src/presentation/practice-area-labels.ts";
import { requireSteppedUp } from "../../../../account/gate.ts";
import {
  DocumentDetachForm,
  DocumentOpenForm,
  DocumentUploadForm,
  RequestDetailsForm,
  SubmitRequestForm,
  SubmittedNotice,
  WithdrawRequestForm,
} from "../../forms.tsx";

export const metadata: Metadata = {
  title: "Practice-area request",
  robots: { index: false, follow: false },
};

// DEV-001 pass 6: a stored document's type, size and state in words.
const TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
});

const DOCUMENT_STATE_LABELS = Object.freeze({
  available: { label: "Stored", tone: "success" },
  pending: { label: "Upload not completed", tone: "warning" },
  rejected: { label: "Not stored", tone: "error" },
  unknown: { label: "Added", tone: "neutral" },
} as const);

function sizeText(bytes: number | null): string | null {
  if (bytes === null) {
    return null;
  }
  return bytes < 1000 ? `${bytes} bytes` : `${Math.round(bytes / 1000)} KB`;
}

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="practice-area-request-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

export default async function PracticeAreaRequestPage({
  params,
}: {
  readonly params: Promise<{ readonly request: string }>;
}) {
  await connection();
  await requireSteppedUp(
    "attorney",
    "/attorney/practice-areas/requests/[request]",
    params,
  );
  const { request: requestId } = await params;
  const view = await resolvePracticeAreaRequest(
    PRACTICE_AREA_SOURCES,
    requestId,
  );
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Cluster>
          {/* Hosted E2E r116 R12: back to this request after signing in:
              its route rebuilt from the checked route value, then the
              protected-continuation allow-list (else the practice areas). */}
          <ButtonLink
            variant="primary"
            href={signInPathTo(
              protectedContinuationOf(
                routePathOf("/attorney/practice-areas/requests/[request]", {
                  request: requestId,
                }),
              ) ?? "/attorney/practice-areas",
            )}
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "not-found" || view.status === "denied") {
    return (
      <GateFrame title="Request not found">
        <Alert tone="warning" title="Not found" role="status">
          This request is not one of yours, or it does not exist.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/attorney/practice-areas">
            Practice areas
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "unavailable") {
    return (
      <GateFrame title="Request unavailable">
        <Alert tone="error" title="Could not be opened" role="alert">
          This request could not be opened right now. Please try again later.
        </Alert>
      </GateFrame>
    );
  }
  const { request } = view;
  const state = REQUEST_STATE_LABELS[request.state];
  const latestMessage = [...view.events]
    .reverse()
    .find((event) => event.message !== null)?.message;
  return (
    <AttorneyWorkspace
      section="profile"
      titleId="practice-area-request-title"
      title={`${view.practiceArea} · ${view.jurisdiction}`}
      description={REQUEST_KIND_LABELS[request.kind]}
      width="medium"
      pages={{
        label: "Public profile pages",
        links: PROFILE_PAGES,
        current: "/attorney/practice-areas",
      }}
    >
      <p className="xs subtle aw-lead">{APPROVAL_NOTE}</p>
      <SubmittedNotice />
      <Card id="practice-area-request-status-title" title="Status">
        <Cluster>
          <Pill tone={state.tone}>{state.label}</Pill>
          <span className="sm subtle">
            {REQUEST_ORIGIN_LABELS[request.origin]}
          </span>
        </Cluster>
        {request.state === "information_requested" &&
        latestMessage !== undefined ? (
          <Alert
            tone="warning"
            title="More information requested"
            role="status"
          >
            {latestMessage}
          </Alert>
        ) : null}
        {(request.state === "denied" || request.state === "withdrawn") &&
        latestMessage !== undefined ? (
          <Text tone="muted">{latestMessage}</Text>
        ) : null}
        {view.editable && view.gaps.length > 0 ? (
          <Alert tone="information" title="Still needed" role="status">
            {view.gaps.map(gapText).join(", ")}.
          </Alert>
        ) : null}
        {request.state === "draft" && request.origin === "application" ? (
          <Text tone="muted">
            This draft is sent with your application when you submit it from
            your profile.
          </Text>
        ) : null}
      </Card>
      {view.editable ? (
        <Card
          id="practice-area-request-details-title"
          title="Supporting information"
        >
          <RequestDetailsForm
            request={request.id}
            statement={request.statement ?? ""}
            answers={request.answers}
            questions={request.requirements?.questions ?? []}
            acknowledgments={request.requirements?.acknowledgments ?? []}
            acknowledged={request.acknowledgedKeys}
            subcategories={view.subcategories}
            chosen={request.subcategoryIds}
            statementRequired={request.requirements?.statementRequired ?? false}
            testEnvironment={isPreProductionEnvironment()}
          />
          {view.canSubmit ? (
            <SubmitRequestForm
              request={request.id}
              resubmit={request.state === "information_requested"}
            />
          ) : null}
        </Card>
      ) : (
        <Card
          id="practice-area-request-details-title"
          title="Supporting information"
        >
          <Text tone="muted">
            {request.statement ?? "No statement was given."}
          </Text>
          {(request.requirements?.questions ?? []).map((q) =>
            request.answers[q.key] === undefined ? null : (
              <p className="sm" key={q.key}>
                <b>{q.label}</b> {request.answers[q.key]}
              </p>
            ),
          )}
        </Card>
      )}
      {view.documentsMax > 0 || view.documents.length > 0 ? (
        <Card
          id="practice-area-request-documents-title"
          title="Supporting documents"
        >
          {view.documents.length === 0 ? (
            <Text tone="muted">No document has been added yet.</Text>
          ) : (
            <ul className="sm">
              {view.documents.map((document, index) => {
                const state = DOCUMENT_STATE_LABELS[document.state];
                const facts = [
                  document.mimeType === null
                    ? null
                    : (TYPE_LABELS[document.mimeType] ?? null),
                  sizeText(document.byteSize),
                ].filter((fact): fact is string => fact !== null);
                return (
                  <li key={document.resourceId}>
                    <Cluster>
                      <span>
                        Document {index + 1}
                        {facts.length === 0 ? "" : ` (${facts.join(", ")})`},
                        added{" "}
                        <LocalTime at={document.createdAt} style="datetime" />
                      </span>
                      <Pill tone={state.tone}>{state.label}</Pill>
                    </Cluster>
                    {document.state === "available" ? (
                      <DocumentOpenForm resource={document.resourceId} />
                    ) : null}
                    {view.editable ? (
                      <DocumentDetachForm
                        request={request.id}
                        resource={document.resourceId}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {view.canUpload ? (
            <DocumentUploadForm request={request.id} />
          ) : view.editable && view.documentsMax > 0 ? (
            <Text tone="muted">
              {view.documentsMax === 1
                ? "This request accepts one document. Remove it to add another."
                : `This request accepts up to ${view.documentsMax} documents. Remove one to add another.`}
            </Text>
          ) : null}
        </Card>
      ) : null}
      <Card id="practice-area-request-history-title" title="History">
        {view.events.length === 0 ? (
          <Text tone="muted">Nothing has happened yet.</Text>
        ) : (
          <ol className="sm">
            {view.events.map((event) => (
              <li key={event.id}>
                <LocalTime at={event.occurredAt} style="datetime" />:{" "}
                {EVENT_LABELS[event.type]} ({ACTOR_LABELS[event.actor]})
                {event.message === null ? null : <> — {event.message}</>}
              </li>
            ))}
          </ol>
        )}
      </Card>
      {view.canWithdraw ? <WithdrawRequestForm request={request.id} /> : null}
      <Cluster>
        <ButtonLink variant="tertiary" href="/attorney/practice-areas">
          Back to practice areas
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
