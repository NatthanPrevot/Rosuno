// One of the client's Consultations: the waiting room and the consultation
// room (MVP-001 S9; MBS section 14 "client consultation workspace"; IMP
// section 25; TA sections 46 and 48; DM section 2.4).
//
// Rendered on the server for every request and never indexed. The verified
// client of the request decides access (the client intake sources); the
// route segment only names which of the client's own Consultations to show,
// and another client's, an unknown and a malformed id get the same not-found
// page. The page shows the state the server reports (ready as soon as the
// server reports the window open, even before the transition is recorded:
// the browser never decides it), when the room opens and closes (UTC), the
// start and end, how the consultation ended, and the attendance the room
// recorded. While the consultation is ready inside its window the client is
// in the waiting room (no join form: the database grants the room only once
// the attorney has started); once it is live and the window open, the join
// form is offered and the database decides again on submission. The attorney
// starts and ends the consultation; the client cannot. Nothing of the attorney's contact details
// is shown.
//
// DEV-001: the owner's UI/UX design, the client account's consultation: the
// account navigation, the consultation's card (its time, length, type and
// state), the room panel, the cancellation, review and report actions, the
// design's "More details" and attendance facts, and the Messages and
// documents sections with their existing markup. The card and "More details"
// also show the attorney's presentable name and the client's own practice
// area answer, from the client's own parties read
// (client_consultation_parties), this Consultation's row picked by its id;
// when that read is unavailable the page is shown without them, as before.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveClientCommunication,
  resolveClientDocumentHistory,
  type CommunicationView,
  type HistoryView,
} from "../../../../src/application/consultation-communication.ts";
import {
  resolvePaymentReviewOpen,
  resolveRequestPayment,
} from "../../../../src/application/client-payments.ts";
import {
  cancellable,
  resolveClientConsultationParties,
  timeRemainingAtEndOf,
} from "../../../../src/application/consultation-outcomes.ts";
import {
  isReference,
  resolveTiming,
} from "../../../../src/application/consultation-timing.ts";
import { resolveClientConsultation } from "../../../../src/application/consultations.ts";
import { resolveCounterpartZone } from "../../../../src/application/consultation-request.ts";
import { resolveClientReviews } from "../../../../src/application/reviews.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../src/application/shell.ts";
import { isUuid } from "../../../../src/application/professional-records.ts";
import { CLIENT_COMMUNICATION_SOURCES } from "../../../../src/infrastructure/communications/communication-adapter.ts";
import {
  CLIENT_OUTCOME_SOURCES,
  CLIENT_REVIEW_SOURCES,
} from "../../../../src/infrastructure/consultations/completion-adapter.ts";
import { AddToCalendar } from "../../../../src/presentation/add-to-calendar.tsx";
import { CLIENT_CONSULTATION_SOURCES } from "../../../../src/infrastructure/consultations/consultation-adapter.ts";
import { CLIENT_TIMING_SOURCES } from "../../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { scheduleReadPathDrains } from "../../../../src/infrastructure/jobs/read-path-drain.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { CLIENT_PAYMENT_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { REQUEST_SOURCES } from "../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import {
  ClientAccount,
  ClientGate,
  ClientPill,
  ConsultationTile,
  ModalityIcon,
} from "../../../../src/presentation/client-account.tsx";
import {
  CLIENT_CLOSED_LIVE_NOTE,
  CLIENT_STATE_LABELS,
  COMPLETION_LABELS,
  CUTOFF_ACTION,
  CUTOFF_SUB,
  CUTOFF_TITLE,
  durationText,
  remainingText,
  TIME_REMAINING_TERM,
  ENDED_NOTE,
  EVIDENCE_NOTE,
  firstNameOf,
  JOIN_OPENS_LABEL,
  joinOpensSub,
  LATE_JOIN_TITLE,
  roomStateText,
  modalityText,
  NOT_OPEN_NOTE,
  OVERRUN_LABEL,
  OVERRUN_TITLE,
  PATH_LABELS,
  roomMetaText,
  talkNowWaitingSub,
  utcText,
  WAITING_SOON_TITLE,
  WAITING_SPIN,
  WAITING_UPDATES,
  waitingForTitle,
  WORKSPACE_NOTE,
} from "../../../../src/presentation/consultation-labels.ts";
import {
  proposalPartyName,
  roomCopyOf,
} from "../../../../src/presentation/consultation-timing-labels.ts";
import { DeadlinePanel } from "../../../../src/presentation/deadline-panel.tsx";
import { ReferenceStage } from "../../../../src/presentation/reference-stage.tsx";
import { ReferenceEndControl } from "../../../../src/presentation/timing-controls.tsx";
import { DualZoneTime } from "../../../../src/presentation/dual-zone.tsx";
import {
  IN_CALL_WARNINGS,
  minutesBetween,
} from "../../../../src/presentation/timing.ts";
import {
  byteSizeText,
  CURRENT_VERSION_LABEL,
  currentSharingLabel,
  DOCUMENT_TYPE_LABELS,
  DOCUMENTS_HEADING,
  DOCUMENTS_NOTE,
  EARLIER_VERSION_LABEL,
  HISTORY_CLOSE_LABEL,
  HISTORY_HEADING,
  HISTORY_LINK_LABEL,
  HISTORY_NOTE,
  HISTORY_UNAVAILABLE,
  MESSAGES_HEADING,
  MESSAGES_NOTE,
  MESSAGING_OPEN_UNTIL,
  messagingNote,
  NO_DOCUMENTS,
  NO_MESSAGES,
  OLDER_DOCUMENTS_NOTE,
  OLDER_MESSAGES_NOTE,
  OLDER_VERSIONS_NOTE,
  senderLabel,
  uploaderLabel,
  VERSION_COLUMN,
  versionSharingLabel,
} from "../../../../src/presentation/communication-labels.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Heading,
  Stack,
  Table,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import { outcomeLabelOf } from "../../../../src/presentation/completion-labels.ts";
import { LiveRefresh } from "../../../../src/presentation/live-refresh.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import {
  moneyText,
  PAYMENT_STATE_LABELS,
  paymentStatusLines,
} from "../../../../src/presentation/payment-labels.ts";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import { clientTimingAction } from "../actions.ts";
import { ReviewForm } from "../../reviews/forms.tsx";
import {
  CancelPanel,
  DocumentControls,
  DocumentReplace,
  DocumentUpload,
  JoinPanel,
  MessageComposer,
  RescheduleOrCancel,
  WithdrawTimeChange,
  type RescheduleChoice,
} from "./forms.tsx";
import {
  canPickNewTime,
  pendingChange,
  resolveTimeChangeView,
} from "../../../../src/application/time-changes.ts";
import { CLIENT_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import { ClientTimeChangeStatus } from "../../../../src/presentation/time-change-status.tsx";
import {
  CANCELLED_OUTCOME_PLACEHOLDER,
  CANCELLED_PAYMENT_FACT,
  CANCELLED_PAYMENT_NOTE,
  CLIENT_CANCELLED_RECORD,
  pendingOneAtATime,
  RESCHEDULED_FROM,
  rescheduleBody,
} from "../../../../src/presentation/time-change-labels.ts";

// MVP-001 S10 (PS-A5): one document's version history, read on request for
// this request's own caller (the database answers only the versions the
// caller may know about; unknown and unauthorized ids alike, not available).
// Each version opens only where the database will authorize it; the uploader
// may stop sharing one version without touching the others.
function HistorySection({
  history,
  consultationId,
  prefix,
}: {
  readonly history: HistoryView;
  readonly consultationId: string;
  readonly prefix: string;
}) {
  return (
    <Stack>
      <Heading as="h3" size="sm" id={`${prefix}-history`}>
        {HISTORY_HEADING}
      </Heading>
      {history.status !== "ready" ? (
        <Text tone="muted">{HISTORY_UNAVAILABLE}</Text>
      ) : (
        <>
          <Text tone="muted">{HISTORY_NOTE}</Text>
          {history.olderNotShown ? (
            <Text tone="muted">{OLDER_VERSIONS_NOTE}</Text>
          ) : null}
          <Table id={`${prefix}-versions`} caption="Versions of this document">
            <thead>
              <tr>
                <th scope="col">{VERSION_COLUMN}</th>
                <th scope="col">Document</th>
                <th scope="col">Added by</th>
                <th scope="col">Added</th>
                <th scope="col">Sharing</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {history.versions.map((version) => (
                <tr key={version.documentId}>
                  <td>{`${version.versionLabel} (${version.current ? CURRENT_VERSION_LABEL : EARLIER_VERSION_LABEL})`}</td>
                  <td>{`${DOCUMENT_TYPE_LABELS[version.mimeType]}, ${byteSizeText(version.byteSize)}`}</td>
                  <td>{uploaderLabel(version.uploadedBy, version.mine)}</td>
                  <td>
                    <LocalTime at={version.createdAt} style="day-time" />
                  </td>
                  <td>{versionSharingLabel(version.sharing, version.mine)}</td>
                  <td>
                    <DocumentControls
                      consultationId={consultationId}
                      resourceId={version.resourceId}
                      openable={version.accessible}
                      revocable={version.mine && version.sharing === "active"}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
      <Cluster>
        <ButtonLink
          variant="tertiary"
          href={`/${prefix}/consultations/${consultationId}#${prefix}-documents-title`}
        >
          {HISTORY_CLOSE_LABEL}
        </ButtonLink>
      </Cluster>
    </Stack>
  );
}

// MVP-001 S10: the participants' Messages and shared documents, read afresh
// for this request (the database answers only this Consultation's own
// participants; the attorney at aal2). The composer and the upload form are
// offered only while the server reports communication open; reading stays
// available after it closes. Each document shows its current version and
// label (PS-A5); its uploader may replace it with a new version while
// communication is open, and a document with earlier versions links to its
// version history.
function CommunicationSection({
  view,
  consultationId,
  prefix,
  history,
}: {
  readonly view: CommunicationView;
  readonly consultationId: string;
  readonly prefix: string;
  readonly history: HistoryView | null;
}) {
  if (view.status !== "ready") {
    return (
      <Alert tone="warning" title="Messages and documents" role="status">
        Messages and documents could not be shown right now. Please try again
        later.
      </Alert>
    );
  }
  // DEV-001 release 6 pass 18e: the closing time in the viewer's time zone.
  const until =
    view.messaging === "open" && view.closesAt !== null ? view.closesAt : null;
  const note =
    until === null
      ? messagingNote(view.messaging, view.closesAt, utcText)
      : null;
  const open = view.messaging === "open";
  return (
    <Stack>
      <Heading as="h2" size="md" id={`${prefix}-messages-title`}>
        {MESSAGES_HEADING}
      </Heading>
      <Text tone="muted">{MESSAGES_NOTE}</Text>
      {until !== null ? (
        <Text>
          {`${MESSAGING_OPEN_UNTIL} `}
          <LocalTime at={until} style="day-time" />.
        </Text>
      ) : note === null ? null : (
        <Text>{note}</Text>
      )}
      {view.olderMessagesNotShown ? (
        <Text tone="muted">{OLDER_MESSAGES_NOTE}</Text>
      ) : null}
      {view.messages.length === 0 ? (
        <Text tone="muted">{NO_MESSAGES}</Text>
      ) : (
        <Table
          id={`${prefix}-messages`}
          caption="Messages in this consultation"
        >
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">Sent</th>
              <th scope="col">Message</th>
            </tr>
          </thead>
          <tbody>
            {view.messages.map((message) => (
              <tr key={message.id}>
                <td>{senderLabel(message.senderRole, message.mine)}</td>
                <td>
                  <LocalTime at={message.sentAt} style="day-time" />
                </td>
                <td>{message.body}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {open ? <MessageComposer consultationId={consultationId} /> : null}
      <Heading as="h2" size="md" id={`${prefix}-documents-title`}>
        {DOCUMENTS_HEADING}
      </Heading>
      <Text tone="muted">{DOCUMENTS_NOTE}</Text>
      {view.olderDocumentsNotShown ? (
        <Text tone="muted">{OLDER_DOCUMENTS_NOTE}</Text>
      ) : null}
      {view.documents.length === 0 ? (
        <Text tone="muted">{NO_DOCUMENTS}</Text>
      ) : (
        <Table
          id={`${prefix}-documents`}
          caption="Documents in this consultation"
        >
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">{VERSION_COLUMN}</th>
              <th scope="col">Added by</th>
              <th scope="col">Added</th>
              <th scope="col">Sharing</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {view.documents.map((document) => (
              <tr key={document.lineageId}>
                <td>{`${DOCUMENT_TYPE_LABELS[document.mimeType]}, ${byteSizeText(document.byteSize)}`}</td>
                <td>{document.versionLabel}</td>
                <td>{uploaderLabel(document.uploadedBy, document.mine)}</td>
                <td>
                  <LocalTime at={document.createdAt} style="day-time" />
                </td>
                <td>
                  {currentSharingLabel(
                    document.sharing,
                    document.mine,
                    document.earlierShared,
                  )}
                </td>
                <td>
                  <DocumentControls
                    consultationId={consultationId}
                    resourceId={document.resourceId}
                    openable={document.accessible}
                    revocable={document.mine && document.sharing === "active"}
                  />
                  {document.versionLabel === "v1" ? null : (
                    <Cluster>
                      <ButtonLink
                        variant="tertiary"
                        href={`/${prefix}/consultations/${consultationId}?history=${document.documentId}#${prefix}-history`}
                      >
                        {HISTORY_LINK_LABEL}
                      </ButtonLink>
                    </Cluster>
                  )}
                  {open && document.mine ? (
                    <DocumentReplace
                      consultationId={consultationId}
                      documentId={document.documentId}
                    />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {history === null ? null : (
        <HistorySection
          history={history}
          consultationId={consultationId}
          prefix={prefix}
        />
      )}
      {open ? <DocumentUpload consultationId={consultationId} /> : null}
    </Stack>
  );
}

export const metadata: Metadata = {
  title: "Your consultation",
  robots: { index: false, follow: false },
};

// DEV-001: the account frame for this consultation, with the way back to the
// list.
function ConsultationFrame({
  session,
  children,
}: {
  readonly session: ShellView["session"];
  readonly children: ReactNode;
}) {
  return (
    <SitePage session={session} signOut={signOut}>
      <ClientAccount area="consultations" heading="Your consultation">
        <AppLink className="link sm" href="/client/consultations">
          ← All consultations
        </AppLink>
        {children}
      </ClientAccount>
    </SitePage>
  );
}

// One fact of the design's "More details" and attendance lists.
function Fact({
  term,
  children,
}: {
  readonly term: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// MVP-001 S11: whether the client may still review this completed
// Consultation (the database lists it without a review); the database decides
// again on submission. DEV-001 pass 3 (COMP-1): or whether it is reviewed
// already, for the end screen's inline review.
async function reviewState(
  consultationId: string,
): Promise<{ readonly status: "open" | "reviewed" | "unavailable" }> {
  const reviews = await resolveClientReviews(CLIENT_REVIEW_SOURCES);
  if (reviews.status !== "ready") {
    return { status: "unavailable" };
  }
  const entry = reviews.consultations.find(
    (item) => item.consultationId === consultationId,
  );
  return {
    status:
      entry === undefined
        ? "unavailable"
        : entry.review === null
          ? "open"
          : "reviewed",
  };
}

export default async function ClientConsultationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly consultation: string }>;
  // MVP-001 S10 (PS-A5): only which document's version history to show.
  readonly searchParams: Promise<{
    readonly history?: string | readonly string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const { consultation } = await params;
  const { history } = await searchParams;
  const historyId = typeof history === "string" ? history : null;
  const view = await resolveClientConsultation(
    CLIENT_CONSULTATION_SOURCES,
    consultation,
  );
  if (view.status === "not-found") {
    notFound();
  }
  // DEV-001 release 6 (pass 18b): the due jobs of this matter (and the
  // general backlog), drained after the response, bounded and throttled, so
  // an expiry's release and notifications run without a hosted scheduler.
  if (view.status === "ready" && isUuid(consultation)) {
    await scheduleReadPathDrains({ kind: "consultation", id: consultation });
  }
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Your consultation is available only to its signed-in client.
          </p>
          <AppLink
            className="btn btn-ink"
            href={`/sign-in?continuation=%2Fclient%2Fconsultations%2F${encodeURIComponent(consultation)}`}
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Consultation not available">
          <Alert tone="warning" title="Not available" role="status">
            This account does not have access to this consultation.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Consultation unavailable">
          <Alert tone="error" title="Something went wrong" role="alert">
            This consultation could not be shown right now. Please try again
            later.
          </Alert>
          <AppLink className="link sm" href="/client/consultations">
            ← All consultations
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  const record = view.consultation;
  // DEV-001: the attorney's presentable name and the client's own practice
  // area, this Consultation's row of the client's parties read, after the
  // Consultation read; without it the page is shown as before.
  const parties = await resolveClientConsultationParties(
    CLIENT_OUTCOME_SOURCES,
  );
  if (parties.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]",
      operation: "resolveClientConsultationParties",
      outcome: parties.status,
    });
  }
  const party =
    parties.status === "ready"
      ? (parties.parties.get(record.id) ?? null)
      : null;
  const attorneyName = party?.attorneyName ?? null;
  const practiceArea = party?.practiceArea ?? null;
  const state = CLIENT_STATE_LABELS[view.displayState];
  const ended = [
    "completed",
    "cancelled",
    "no_show",
    "technical_failure",
  ].includes(record.state);
  const remaining = timeRemainingAtEndOf(record);
  // DEV-001 pass 3 (T0-4, N-C5 to N-C8, COMP-1): the design's waiting room,
  // join window, late join, cutoff and end screen by the server's phase.
  const phase = view.phase;
  const first = firstNameOf(attorneyName);
  const complaintHref = `/client/complaints?consultation=${record.id}`;
  const room = {
    title:
      attorneyName === null
        ? "Your consultation"
        : `Consultation with ${attorneyName}`,
    meta: roomMetaText(record.path, record.durationMinutes, record.modality),
    nominalEnd: view.nominalEnd,
    closesAt: record.closesAt,
    serverNow: view.serverNow,
    lengthText:
      record.durationMinutes === null ? null : `${record.durationMinutes} min`,
    reportHref: complaintHref,
  };
  const reportable =
    record.bookingStart === null ||
    view.serverNow >= Date.parse(record.bookingStart) + 5 * 60_000;
  const review =
    record.state === "completed" ? await reviewState(record.id) : null;
  // DEV-001 release 6 (pass 18d): the payment of this Consultation's Request
  // (the client's own payment read, as on the request page), its status lines
  // from recorded state only and a link to the receipt; without the parties
  // or the payment the section says the payment cannot be shown here.
  const paymentView =
    party === null
      ? null
      : await resolveRequestPayment(CLIENT_PAYMENT_SOURCES, party.requestId);
  // DEV-001 release 6 staging fixes (P4, 4.6): the attorney's zone for the
  // dual-zone time (null: the viewer's time alone).
  const attorneyZone =
    party === null || record.bookingStart === null
      ? null
      : await resolveCounterpartZone(REQUEST_SOURCES, {
          requestId: party.requestId,
        });
  const payment =
    paymentView !== null && paymentView.status === "ready"
      ? paymentView.payment
      : null;
  const latestPayment = payment?.latest ?? null;
  const paymentLines =
    latestPayment === null
      ? []
      : paymentStatusLines({
          ...latestPayment,
          currency: payment?.currency ?? null,
          reviewOpen: await resolvePaymentReviewOpen(
            CLIENT_PAYMENT_SOURCES,
            latestPayment.id,
          ),
        });
  // DEV-001 release 6 staging fixes (P2): the reference consultation timing
  // (consultation_timing_view). A Consultation without a timing row is the
  // legacy model and is shown exactly as before; with one, the room stage,
  // the one deadline and the End controls follow the reference model. When
  // the timing cannot be read a message says so and Join stays offered (the
  // database decides the model at the join).
  const timingRead = await resolveTiming(CLIENT_TIMING_SOURCES, record.id);
  const timing = timingRead.status === "reference" ? timingRead.view : null;
  const legacy = timingRead.status === "legacy";
  if (timingRead.status === "unavailable") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]",
      operation: "resolveTiming",
      outcome: timingRead.status,
    });
  }
  const copy = isReference(timing)
    ? roomCopyOf(timing, timing.server_now, {
        names: { attorney: first, client: null },
        modality: record.modality,
        paymentState: latestPayment?.state ?? null,
      })
    : null;
  const referenceRoom =
    timing === null
      ? null
      : {
          knownProposal: timing.proposal_id,
          knownStarted: timing.paid_start_at !== null,
          endControl:
            copy !== null && copy.canEnd && timing.fixed_end_at !== null ? (
              <ReferenceEndControl
                role="client"
                action={clientTimingAction}
                consultationId={record.id}
                fixedEnd={timing.fixed_end_at}
                serverNow={timing.server_now}
                proposal={
                  timing.proposal_id === null
                    ? null
                    : {
                        id: timing.proposal_id,
                        mine: timing.proposed_by_me === true,
                      }
                }
                otherName={proposalPartyName(timing, {
                  attorney: first,
                  client: null,
                })}
              />
            ) : null,
        };
  const referenceFacts =
    timing === null
      ? room
      : {
          ...room,
          nominalEnd:
            timing.fixed_end_at === null
              ? null
              : new Date(timing.fixed_end_at).toISOString(),
          closesAt: null,
          serverNow: timing.server_now,
        };
  // DEV-001 release 6 staging fixes (P3): the scheduled Consultation's time
  // change (consultation_time_change_states): the status block, whether a
  // new time can be picked now, the pending change's withdrawal and the
  // cancellation modal's extra line. Unreadable: no status and no
  // rescheduling offered (the cancellation stays as before).
  const timeChangeRead =
    record.path === "scheduled"
      ? await resolveTimeChangeView(CLIENT_TIME_CHANGE_SOURCES, record.id)
      : null;
  if (timeChangeRead !== null && timeChangeRead.status === "unavailable") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]",
      operation: "resolveTimeChangeView",
      outcome: timeChangeRead.status,
    });
  }
  const timeChange =
    timeChangeRead !== null && timeChangeRead.status === "ready"
      ? timeChangeRead.view
      : null;
  const changePending =
    timeChange !== null && pendingChange(timeChange, timeChange.serverNow);
  const reschedule: RescheduleChoice =
    timeChange === null
      ? null
      : canPickNewTime(timeChange, timeChange.serverNow)
        ? {
            mode: "open",
            href: `/client/consultations/${record.id}/reschedule`,
            body: rescheduleBody(first),
          }
        : changePending
          ? { mode: "pending", note: pendingOneAtATime(first) }
          : timeChange.requestUnavailable === "policy_unavailable"
            ? { mode: "unavailable" }
            : null;
  const statusShown =
    timeChange !== null &&
    (record.state === "scheduled" || record.state === "ready");
  // The client cannot cancel on the Talk Now reference path (spec A-6:
  // Talk Now cancellation before AD stays behind the safe interim); there
  // the cancellation is not drawn at all.
  const cancelDrawn = timing === null || timing.request_path === "scheduled";
  return (
    <ConsultationFrame session={shell.session}>
      <LiveRefresh seconds={10} active={!ended} />
      <section
        className="cx-card l-mt12-p22-24 rz-cx-panel"
        aria-labelledby="consultation-when"
      >
        <div className="row between l-g12-fwrwrap-aiflex-start">
          <div className="row l-g14">
            <ConsultationTile modality={record.modality} />
            <div className="stack l-g2-minw0">
              <h2 className="h4" id="consultation-when">
                {record.bookingStart === null ? (
                  PATH_LABELS[record.path]
                ) : (
                  <DualZoneTime
                    at={record.bookingStart}
                    otherZone={attorneyZone}
                    otherName={first ?? "the attorney"}
                    style="datetime"
                  />
                )}
              </h2>
              {attorneyName === null && practiceArea === null ? null : (
                <p className="cx-next-who">
                  {attorneyName === null ? null : (
                    <span className="nw">{attorneyName}</span>
                  )}
                  {attorneyName === null || practiceArea === null ? null : (
                    <span className="cx-sep">·</span>
                  )}
                  {practiceArea === null ? null : (
                    <span className="cx-next-area">{practiceArea}</span>
                  )}
                </p>
              )}
              <p className="xs subtle cux-ty l-dflex">
                {record.durationMinutes === null
                  ? null
                  : `${durationText(record.durationMinutes)} · `}
                <ModalityIcon modality={record.modality} />
                <span>{modalityText(record.modality)}</span>
              </p>
            </div>
          </div>
          <ClientPill tone={state.tone}>{state.label}</ClientPill>
        </div>
        {record.state === "cancelled" ? (
          <p className="sm b" role="status">
            {CLIENT_CANCELLED_RECORD}
          </p>
        ) : null}
        {statusShown && timeChange !== null ? (
          <ClientTimeChangeStatus
            view={timeChange}
            first={first}
            attorneyZone={attorneyZone}
            joinOpen={view.displayState !== "scheduled"}
            withdraw={
              timeChange.timeChangeId === null ? null : (
                <WithdrawTimeChange
                  consultationId={record.id}
                  timeChangeId={timeChange.timeChangeId}
                />
              )
            }
          />
        ) : null}
        {timingRead.status === "unavailable" ? (
          <Alert tone="warning" title="Not available right now" role="status">
            The consultation’s timing can’t be shown right now. You can still
            join below; please refresh the page in a moment for the latest.
          </Alert>
        ) : null}
        {copy === null ? null : (
          <ReferenceStage
            copy={copy}
            serverNow={timing?.server_now ?? view.serverNow}
            consultationId={record.id}
            action={clientTimingAction}
            links={{
              // "Pick a new time" books again with the same attorney (their
              // public profile's Schedule tab); "Find another attorney" opens
              // the directory.
              pick:
                party === null
                  ? "/find-an-attorney"
                  : `/attorneys/${party.attorneyProfileId}?book=scheduled`,
              find: "/find-an-attorney",
              tell: complaintHref,
            }}
            opensAt={
              timing === null || timing.opens_at === null
                ? null
                : new Date(timing.opens_at).toISOString()
            }
            startsAt={record.bookingStart}
          />
        )}
        {legacy ? (
          <>
            {phase === "before_open" &&
            record.opensAt !== null &&
            view.serverNow < Date.parse(record.opensAt) ? (
              <>
                <DeadlinePanel
                  id="join-opens"
                  title={
                    <>
                      {"Join opens at "}
                      <LocalTime at={record.opensAt} style="time" />
                    </>
                  }
                  countdownLabel={JOIN_OPENS_LABEL}
                  deadline={record.opensAt}
                  serverNow={view.serverNow}
                  untilStyle="day-time"
                  sub={joinOpensSub(
                    minutesBetween(record.opensAt, record.bookingStart),
                  )}
                />
                <div className="row rz-join-off l-mt12">
                  <button
                    className="btn btn-ink"
                    type="button"
                    disabled
                    aria-describedby="join-opens"
                  >
                    Join
                  </button>
                </div>
              </>
            ) : null}
            {phase === "before_open" &&
            (record.opensAt === null ||
              view.serverNow >= Date.parse(record.opensAt)) ? (
              <p className="sm">{NOT_OPEN_NOTE}</p>
            ) : null}
            {phase === "waiting" ? (
              <div
                className="rz-waiting"
                role="group"
                aria-labelledby="waiting"
              >
                <h3 className="h4" id="waiting">
                  {record.path === "instant"
                    ? `You’re ready. Waiting for ${first ?? "your attorney"}.`
                    : record.bookingStart !== null &&
                        view.serverNow >= Date.parse(record.bookingStart)
                      ? waitingForTitle(attorneyName)
                      : WAITING_SOON_TITLE}
                </h3>
                <p className="body">
                  {record.path === "instant" ? (
                    talkNowWaitingSub(first)
                  ) : (
                    <>
                      {`${first ?? "Your attorney"} will start the consultation.`}
                      {view.nominalEnd === null ? null : (
                        <>
                          {" It is scheduled to end at "}
                          <LocalTime at={view.nominalEnd} style="time" />.
                        </>
                      )}
                    </>
                  )}
                </p>
                <div className="row rz-waiting__spin">
                  <span className="spin" aria-hidden="true" />
                  <span className="sm muted">{WAITING_SPIN}</span>
                </div>
                <p className="xs subtle">{WAITING_UPDATES}</p>
              </div>
            ) : null}
            {phase === "live" &&
            record.clientJoinedAt === null &&
            view.nominalEnd !== null ? (
              <DeadlinePanel
                id="late-join"
                tone="late"
                title={LATE_JOIN_TITLE}
                countdownLabel="Time left"
                deadline={view.nominalEnd}
                serverNow={view.serverNow}
                thresholds={IN_CALL_WARNINGS}
                onZero="none"
                sub={
                  <>
                    {"It started at "}
                    {record.startedAt === null ? (
                      "the time shown"
                    ) : (
                      <LocalTime at={record.startedAt} style="time" />
                    )}
                    {". Join now — it is scheduled to end at "}
                    <LocalTime at={view.nominalEnd} style="time" />.
                  </>
                }
              />
            ) : null}
            {phase === "overrun" && record.closesAt !== null ? (
              <DeadlinePanel
                id="overrun"
                tone="late"
                title={OVERRUN_TITLE}
                countdownLabel={OVERRUN_LABEL}
                deadline={record.closesAt}
                serverNow={view.serverNow}
                sub={
                  <>
                    {"The room closes at "}
                    <LocalTime at={record.closesAt} style="time" />.
                  </>
                }
              />
            ) : null}
            {phase === "closed_unstarted" ? (
              <section className="cux-dl cux-t-late" aria-labelledby="cutoff">
                <p className="cux-dl-h" id="cutoff">
                  {CUTOFF_TITLE}
                </p>
                <p className="cux-dl-sub" role="status">
                  {CUTOFF_SUB}
                </p>
                <div className="cux-dl-acts">
                  <AppLink className="btn btn-line btn-sm" href={complaintHref}>
                    {CUTOFF_ACTION}
                  </AppLink>
                </div>
              </section>
            ) : null}
            {phase === "closed_live" ? (
              <p className="sm">{CLIENT_CLOSED_LIVE_NOTE}</p>
            ) : null}
            {ended ? (
              <div className="stack l-g10 l-mt12" aria-labelledby="ended-title">
                <h3 className="h3" id="ended-title">
                  {record.state === "completed"
                    ? "Consultation ended"
                    : state.label}
                </h3>
                {record.outcomeCode === null ? (
                  <p className="sm">{ENDED_NOTE}</p>
                ) : (
                  <span className="rz-done-chip">
                    <ClientPill
                      tone={
                        record.outcomeCode === "early_by_agreement"
                          ? "warning"
                          : "neutral"
                      }
                    >
                      {record.outcomeCode === "early_by_agreement"
                        ? "Ended early"
                        : (outcomeLabelOf(record.outcomeCode) ??
                          COMPLETION_LABELS[record.outcomeCode] ??
                          "Ended")}
                    </ClientPill>
                  </span>
                )}
                <dl className="cux-more">
                  {record.startedAt === null ? null : (
                    <Fact term="Started">
                      <LocalTime at={record.startedAt} style="day-time" />
                    </Fact>
                  )}
                  {record.endedAt === null ? null : (
                    <Fact term="Ended">
                      <LocalTime at={record.endedAt} style="day-time" />
                    </Fact>
                  )}
                  {record.durationMinutes === null ? null : (
                    <Fact term="Booked length">
                      {durationText(record.durationMinutes)}
                    </Fact>
                  )}
                  {remaining === null ? null : (
                    <Fact term={TIME_REMAINING_TERM}>
                      {remainingText(remaining)}
                    </Fact>
                  )}
                  {record.state === "completed" ? (
                    <Fact term="Ended by">
                      {attorneyName ?? "Your attorney"}
                    </Fact>
                  ) : null}
                </dl>
                {review === null || review.status !== "open" ? null : (
                  <div className="stack l-g8" aria-labelledby="review-title">
                    <h3 className="h4" id="review-title">
                      {`How was your consultation${first === null ? "" : ` with ${first}`}?`}
                    </h3>
                    <ReviewForm consultationId={record.id} reviewed={false} />
                  </div>
                )}
                <div className="row rz-cluster">
                  <AppLink
                    className="btn btn-ink btn-sm"
                    href="/client/consultations"
                  >
                    Go to My consultations
                  </AppLink>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
        {copy !== null && copy.phase === "ended" ? (
          <div className="stack l-g10">
            {review === null || review.status !== "open" ? null : (
              <div className="stack l-g8" aria-labelledby="review-title">
                <h3 className="h4" id="review-title">
                  {`How was your consultation${first === null ? "" : ` with ${first}`}?`}
                </h3>
                <ReviewForm consultationId={record.id} reviewed={false} />
              </div>
            )}
            <div className="row rz-cluster">
              <AppLink
                className="btn btn-ink btn-sm"
                href="/client/consultations"
              >
                View consultation history
              </AppLink>
              <AppLink className="btn btn-line btn-sm" href={complaintHref}>
                Report an issue
              </AppLink>
            </div>
          </div>
        ) : null}
        <p className="xs subtle">{WORKSPACE_NOTE}</p>
        {timingRead.status === "unavailable" ? (
          // The timing read failed: Join is still offered while the
          // Consultation is ready or live, through the reference join (the
          // database decides: a legacy Consultation proceeds to the S9 media
          // access, a reference one records presence first), so a valid
          // consultation is never blocked without a message.
          <JoinPanel
            consultationId={record.id}
            joinable={record.state === "ready" || record.state === "live"}
            room={room}
            reference={{
              knownProposal: null,
              knownStarted: false,
              endControl: null,
            }}
          />
        ) : (
          <JoinPanel
            consultationId={record.id}
            joinable={copy === null ? view.joinable : copy.joinable}
            room={referenceFacts}
            reference={referenceRoom}
          />
        )}
        {cancelDrawn ? (
          <RescheduleOrCancel
            available={cancellable(record, view.serverNow)}
            reschedule={reschedule}
          >
            <CancelPanel
              consultationId={record.id}
              cancellable={cancellable(record, view.serverNow)}
              changePending={changePending}
            />
          </RescheduleOrCancel>
        ) : null}
        <div className="row rz-cluster">
          {review !== null && review.status === "reviewed" ? (
            <AppLink
              className="btn btn-line btn-sm"
              href={`/client/reviews#review-${record.id}`}
            >
              See your review
            </AppLink>
          ) : null}
          {reportable &&
          phase !== "closed_unstarted" &&
          (copy === null ||
            (copy.phase !== "ended" && copy.phase !== "cutoff")) ? (
            <AppLink className="btn btn-line btn-sm" href={complaintHref}>
              Report a problem
            </AppLink>
          ) : null}
        </div>
      </section>
      <section
        className="cx-card l-mt12-p18-22"
        aria-labelledby="consultation-more"
      >
        <div className="row between l-g12-aibaseline-fwrwrap">
          <h2 className="cx-dl" id="consultation-more">
            More details
          </h2>
          <span className="xs subtle">
            <LocalZoneLabel />
          </span>
        </div>
        <dl className="cux-more l-mt10">
          {attorneyName === null ? null : (
            <Fact term="Attorney">{attorneyName}</Fact>
          )}
          {practiceArea === null ? null : (
            <Fact term="Practice area">{practiceArea}</Fact>
          )}
          <Fact term="How soon">{PATH_LABELS[record.path]}</Fact>
          {record.bookingStart === null || record.bookingEnd === null ? null : (
            <Fact term="Time">
              <LocalTime at={record.bookingStart} style="datetime" />
            </Fact>
          )}
          {timeChange === null ||
          timeChange.moved_from_start === null ? null : (
            <Fact term={RESCHEDULED_FROM}>
              <LocalTime at={timeChange.moved_from_start} style="day-time" />
            </Fact>
          )}
          {record.opensAt === null || record.closesAt === null ? null : (
            <Fact term="Room open">
              <LocalTime at={record.opensAt} style="day-time" />
              {" to "}
              <LocalTime at={record.closesAt} style="time" />
            </Fact>
          )}
          {record.startedAt === null ? null : (
            <Fact term="Started">
              <LocalTime at={record.startedAt} style="day-time" />
            </Fact>
          )}
          {record.endedAt === null ? null : (
            <Fact term="Ended">
              <LocalTime at={record.endedAt} style="day-time" />
            </Fact>
          )}
          {record.outcomeCode === null ? null : (
            <Fact term="How it ended">
              {outcomeLabelOf(record.outcomeCode) ??
                COMPLETION_LABELS[record.outcomeCode] ??
                "Ended"}
            </Fact>
          )}
          {record.mediaState === null ? null : (
            <Fact term="Consultation room">
              {roomStateText(record.mediaState, phase)}
            </Fact>
          )}
        </dl>
        {record.bookingStart === null ||
        record.bookingEnd === null ||
        ended ||
        record.state === "live" ? null : (
          <div className="l-mt12">
            <AddToCalendar
              id={record.id}
              start={record.bookingStart}
              end={record.bookingEnd}
              title={
                attorneyName === null
                  ? "Rosuno consultation"
                  : `Rosuno consultation with ${attorneyName}`
              }
              description="Join from your Rosuno consultation page a few minutes before the start."
              path={`/client/consultations/${record.id}`}
            />
          </div>
        )}
        <h3 className="cx-dl l-mt16">Attendance recorded</h3>
        <dl className="cux-more l-mt10">
          <Fact term="You joined">
            {record.clientJoinedAt === null ? (
              "Not yet"
            ) : (
              <LocalTime at={record.clientJoinedAt} style="day-time" />
            )}
          </Fact>
          <Fact term="The attorney joined">
            {record.attorneyJoinedAt === null ? (
              "Not yet"
            ) : (
              <LocalTime at={record.attorneyJoinedAt} style="day-time" />
            )}
          </Fact>
          <Fact term="Reconnections">{String(record.reconnections)}</Fact>
        </dl>
        <p className="xs subtle l-mt10">{EVIDENCE_NOTE}</p>
        <h3 className="cx-dl l-mt16">Payment</h3>
        {latestPayment === null ? (
          <p className="sm muted l-mt10">
            {payment === null
              ? "The payment for this consultation can’t be shown here right now."
              : "No payment is recorded for this consultation."}
          </p>
        ) : (
          <>
            <dl className="cux-more l-mt10">
              <Fact term="Status">
                {PAYMENT_STATE_LABELS[latestPayment.state].label}
              </Fact>
              {payment === null ||
              payment.totalMinor === null ||
              payment.currency === null ? null : (
                <Fact term="Total">
                  {moneyText(payment.totalMinor, payment.currency)}
                </Fact>
              )}
              {latestPayment.authorizedAt === null ? null : (
                <Fact term="Authorized">
                  <LocalTime at={latestPayment.authorizedAt} style="day-time" />
                </Fact>
              )}
              {latestPayment.capturedAt === null ? null : (
                <Fact term="Collected">
                  <LocalTime at={latestPayment.capturedAt} style="day-time" />
                </Fact>
              )}
            </dl>
            {paymentLines.map((line) => (
              <p className="sm l-mt10" key={line}>
                {line}
              </p>
            ))}
            {record.state === "cancelled" ? (
              // DEV-001 release 6 staging fixes (P3, 4.6; AC-3): the
              // cancellation's money outcome stays with counsel; staff
              // review the payment.
              <>
                <dl className="cux-more l-mt10">
                  <Fact term="Outcome">
                    {CANCELLED_PAYMENT_FACT}{" "}
                    <span className="ph">{CANCELLED_OUTCOME_PLACEHOLDER}</span>
                  </Fact>
                </dl>
                <p className="sm l-mt10">{CANCELLED_PAYMENT_NOTE}</p>
              </>
            ) : null}
            <p className="l-mt10">
              <AppLink
                className="link sm"
                href={`/client/payments/${latestPayment.id}`}
              >
                View payment receipt
              </AppLink>
            </p>
          </>
        )}
      </section>
      <section
        className="cx-card cx-pad rz-cx-panel l-mt12"
        aria-label="Messages and documents"
      >
        <CommunicationSection
          view={await resolveClientCommunication(
            CLIENT_COMMUNICATION_SOURCES,
            record.id,
          )}
          consultationId={record.id}
          prefix="client"
          history={
            historyId === null
              ? null
              : await resolveClientDocumentHistory(
                  CLIENT_COMMUNICATION_SOURCES,
                  record.id,
                  historyId,
                )
          }
        />
      </section>
    </ConsultationFrame>
  );
}
