// One of the attorney's Consultations: the consultation room, the start and
// the end (MVP-001 S9; MBS section 14 "attorney consultation workspace"; IMP
// section 25; TA sections 46 and 48; DM section 2.4; PM row 20).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell. The route segment only names which of the attorney's own
// Consultations to show; another attorney's, an unknown and a malformed id
// get the same not-found page. The page shows the state the server reports
// (ready as soon as the server reports the window open, even before the
// transition is recorded: the browser never decides it), when the room opens
// and closes (UTC), the start and end and the attendance the room recorded.
// While the Consultation is ready inside its window, the start form (the room
// is not granted before the start, so a refused start never opens it); once
// it is live and the window open, the join form and the end form (the
// attorney's declaration of normal completion). The
// database decides again on every submission. Nothing of the client's
// identity is shown.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace consultation record): the workspace frame around the design's
// cards: the consultation (its state, time, facts and the existing room,
// start and end, cancellation and early-end panels), the attendance
// recorded, the messages as the design's conversation and the shared
// documents with their existing controls. A visitor the page does not admit
// sees the design's signed-out panel.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveAttorneyCommunication,
  resolveAttorneyDocumentHistory,
  type CommunicationView,
  type HistoryView,
} from "../../../../src/application/consultation-communication.ts";
import {
  cancellable,
  earlyEndOffered,
  timeRemainingAtEndOf,
} from "../../../../src/application/consultation-outcomes.ts";
import {
  isReference,
  resolveTiming,
} from "../../../../src/application/consultation-timing.ts";
import { resolveAttorneyConsultation } from "../../../../src/application/consultations.ts";
import { resolveAttorneyConsultationPayment } from "../../../../src/application/client-payments.ts";
import { ATTORNEY_COMMUNICATION_SOURCES } from "../../../../src/infrastructure/communications/communication-adapter.ts";
import { AddToCalendar } from "../../../../src/presentation/add-to-calendar.tsx";
import { ATTORNEY_CONSULTATION_SOURCES } from "../../../../src/infrastructure/consultations/consultation-adapter.ts";
import { ATTORNEY_TIMING_SOURCES } from "../../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { EARNINGS_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import {
  ATTORNEY_CLOSED_LIVE_NOTE,
  ATTORNEY_CLOSED_UNSTARTED_NOTE,
  ATTORNEY_LATE_NOTE,
  ATTORNEY_READY_NOTE,
  ATTORNEY_SOON_NOTE,
  ATTORNEY_STATE_LABELS,
  COMPLETION_LABELS,
  durationText,
  remainingText,
  TIME_REMAINING_TERM,
  END_TO_COMPLETE,
  ENDED_NOTE,
  EVIDENCE_NOTE,
  JOIN_OPENS_LABEL,
  joinOpensSub,
  roomStateText,
  modalityText,
  NOT_OPEN_NOTE,
  OVERRUN_LABEL,
  OVERRUN_TITLE,
  PATH_LABELS,
  roomMetaText,
  utcText,
  WORKSPACE_NOTE,
} from "../../../../src/presentation/consultation-labels.ts";
import {
  proposalPartyName,
  roomCopyOf,
} from "../../../../src/presentation/consultation-timing-labels.ts";
import { DeadlinePanel } from "../../../../src/presentation/deadline-panel.tsx";
import { ReferenceStage } from "../../../../src/presentation/reference-stage.tsx";
import {
  pendingChange,
  resolveAttorneyClientZones,
  resolveTimeChangeView,
  type TimeChangeView,
} from "../../../../src/application/time-changes.ts";
import {
  CounterpartTime,
  DualZoneTime,
} from "../../../../src/presentation/dual-zone.tsx";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  CANCELLED_BY_CLIENT_ON,
  CANCELLED_BY_YOU_ON,
  CANCELLED_DETAIL,
  EARNINGS_CANCELLED,
  LEDGER_CANCELLED,
  CANCELLED_PAYMENT_REVIEW_NOTE,
  RESCHEDULED_ON,
  RESPOND_BY,
  TAG_RESCHEDULED,
  TAG_TIME_CHANGE_REQUESTED,
  TIME_CHANGE_ITEM_LEAD,
  timeLeftText,
  WAS_LEAD,
  WAS_TAIL,
} from "../../../../src/presentation/time-change-labels.ts";
import { TimeChangeDecision } from "../../requests/forms.tsx";
import { ReferenceEndControl } from "../../../../src/presentation/timing-controls.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import {
  moneyText,
  PAYMENT_STATE_LABELS,
} from "../../../../src/presentation/payment-labels.ts";
import { minutesBetween } from "../../../../src/presentation/timing.ts";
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
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  Facts,
  ModalityTile,
  Pill,
} from "../../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Heading,
  Table,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import { LiveRefresh } from "../../../../src/presentation/live-refresh.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { attorneyTimingAction } from "../actions.ts";
import { outcomeLabelOf } from "../../../../src/presentation/completion-labels.ts";
import {
  CompletionPanel,
  DocumentControls,
  DocumentReplace,
  DocumentUpload,
  MessageComposer,
  RoomCommandPanel,
} from "./forms.tsx";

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
    <div className="aw-history">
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
    </div>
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
  // DEV-001: the messages as the design's conversation, then the shared
  // documents, each in its own card.
  // DEV-001 release 6 pass 18e: the closing time in the viewer's time zone.
  const until =
    view.messaging === "open" && view.closesAt !== null ? view.closesAt : null;
  const note =
    until === null
      ? messagingNote(view.messaging, view.closesAt, utcText)
      : null;
  const open = view.messaging === "open";
  return (
    <>
      <Card id={`${prefix}-messages-title`} title={MESSAGES_HEADING}>
        <Text tone="muted">{MESSAGES_NOTE}</Text>
        {until !== null ? (
          <p className="w-mwin xs">
            {`${MESSAGING_OPEN_UNTIL} `}
            <LocalTime at={until} style="day-time" />.
          </p>
        ) : note === null ? null : (
          <p className="w-mwin xs">{note}</p>
        )}
        {view.olderMessagesNotShown ? (
          <Text tone="muted">{OLDER_MESSAGES_NOTE}</Text>
        ) : null}
        {view.messages.length === 0 ? (
          <Text tone="muted">{NO_MESSAGES}</Text>
        ) : (
          <ol
            className="w-mcol aw-thread"
            aria-label="Messages in this consultation"
          >
            {view.messages.map((message) => (
              <li
                className={message.mine ? "w-mb me" : "w-mb"}
                key={message.id}
              >
                <p className="sm">{message.body}</p>
                <span className="xs subtle">
                  {`${senderLabel(message.senderRole, message.mine)} · `}
                  <LocalTime at={message.sentAt} style="day-time" />
                </span>
              </li>
            ))}
          </ol>
        )}
        {open ? <MessageComposer consultationId={consultationId} /> : null}
      </Card>
      <Card id={`${prefix}-documents-title`} title={DOCUMENTS_HEADING}>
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
      </Card>
    </>
  );
}

export const metadata: Metadata = {
  title: "Consultation",
  robots: { index: false, follow: false },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-consultation-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const BACK = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/attorney/consultations">
      All consultations
    </ButtonLink>
  </Cluster>
);

// DEV-001 release 6 (pass 18d): the payment of this Consultation's Request
// as recorded (its state and the attorney_share ledger lines, exactly as on
// the earnings page); nothing about a payout, balance or entitlement.
function PaymentCard({
  view,
  cancelled = false,
}: {
  readonly view: Awaited<ReturnType<typeof resolveAttorneyConsultationPayment>>;
  // DEV-001 release 6 staging fixes (P3, ATT:1511, 1827; AC-3): a cancelled
  // Consultation's fee outcome follows the cancellation policy (staff review;
  // nothing is decided here).
  readonly cancelled?: boolean;
}) {
  const payment = view.status === "ready" ? view.payment : null;
  return (
    <Card id="attorney-consultation-payment" title="Payment">
      {view.status !== "ready" ? (
        <p className="sm muted">
          The payment for this consultation can’t be shown here right now.
        </p>
      ) : payment === null ? (
        <p className="sm muted">
          No payment is recorded for this consultation.
        </p>
      ) : (
        <Facts
          items={[
            ["Status", PAYMENT_STATE_LABELS[payment.state].label],
            ...(payment.capturedAt === null
              ? []
              : ([
                  [
                    "Collected",
                    <LocalTime
                      key="collected"
                      at={payment.capturedAt}
                      style="day-time"
                    />,
                  ],
                ] as const)),
            [
              "Your share recorded",
              moneyText(payment.attributedMinor, payment.currency),
            ],
            ...(payment.reversedMinor === 0
              ? []
              : ([
                  [
                    "Reversed",
                    moneyText(payment.reversedMinor, payment.currency),
                  ],
                ] as const)),
            ["Net", moneyText(payment.netMinor, payment.currency)],
            ...(cancelled
              ? ([["Fee outcome", EARNINGS_CANCELLED]] as const)
              : []),
          ]}
        />
      )}
      {cancelled ? (
        <p className="xs subtle">
          {`${LEDGER_CANCELLED} `}
          {CANCELLED_PAYMENT_REVIEW_NOTE}
        </p>
      ) : null}
      <Cluster>
        <ButtonLink variant="tertiary" href="/attorney/earnings">
          View earnings
        </ButtonLink>
      </Cluster>
    </Card>
  );
}

// DEV-001 release 6 staging fixes (P3, ATT:896, 1184, 1388): the client's
// time change on the attorney's consultation: while pending, the tag, both
// times, the deadline and the decision (aal2, decided by the database);
// after a move, the tag "Rescheduled" and its history. Times in the
// attorney's own zone; no client detail. DEV-001 release 6 staging fixes
// (P3 limitations; P4 4.6): the proposed time also in the client's zone when
// it differs; the deadline stays the absolute instant.
function TimeChangeCard({
  view,
  consultationId,
  clientZone,
}: {
  readonly view: TimeChangeView;
  readonly consultationId: string;
  readonly clientZone: string | null;
}) {
  const pending = pendingChange(view, view.serverNow);
  if (
    pending &&
    view.from_start !== null &&
    view.to_start !== null &&
    view.respond_by !== null &&
    view.timeChangeId !== null
  ) {
    const left = timeLeftText(Date.parse(view.respond_by), view.serverNow);
    return (
      <div className="stack l-g8" id={`time-change-${view.timeChangeId}`}>
        <p className="row l-g8">
          <span className="xs w-rst hold">{TAG_TIME_CHANGE_REQUESTED}</span>
        </p>
        <p className="sm b">
          {`${TIME_CHANGE_ITEM_LEAD} `}
          <LocalTime at={view.from_start} style="day-time" />
          {" → "}
          <DualZoneTime
            at={view.to_start}
            style="day-time"
            otherZone={clientZone}
            otherName="the client"
            ownLabel="with-other"
          />
        </p>
        <p className="xs">
          {`${RESPOND_BY} `}
          <LocalTime at={view.respond_by} style="day-time" />
          {left === "" ? null : ` · ${left}`}
        </p>
        {view.decisionOpen ? (
          <TimeChangeDecision
            timeChangeId={view.timeChangeId}
            consultationId={consultationId}
            respondBy={view.respond_by}
          />
        ) : null}
      </div>
    );
  }
  if (view.moved_from_start !== null && view.moved_at !== null) {
    return (
      <div className="stack l-g6">
        <p className="row l-g8">
          <span className="xs w-rst">{TAG_RESCHEDULED}</span>
        </p>
        <p className="sm">
          {`${RESCHEDULED_ON} `}
          <LocalTime at={view.moved_at} style="day" />
        </p>
        <p className="xs subtle">
          {`${WAS_LEAD} `}
          <LocalTime at={view.moved_from_start} style="day-time" />
          {` ${WAS_TAIL}`}
        </p>
      </div>
    );
  }
  return null;
}

export default async function AttorneyConsultationPage({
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
  await requireSteppedUp(
    "attorney",
    "/attorney/consultations/[consultation]",
    params,
    searchParams,
  );
  const { consultation } = await params;
  const { history } = await searchParams;
  const historyId = typeof history === "string" ? history : null;
  const view = await resolveAttorneyConsultation(
    ATTORNEY_CONSULTATION_SOURCES,
    consultation,
  );
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Consultations are available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href={`/sign-in?continuation=%2Fattorney%2Fconsultations%2F${encodeURIComponent(consultation)}`}
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Consultation not available">
        <Alert tone="warning" title="No consultations access" role="status">
          This account does not have access to attorney consultations.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/attorney/consultations/[consultation]",
      outcome: view.status,
    });
    return (
      <GateFrame title="Consultation unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          This consultation could not be shown right now. Please try again
          later.
        </Alert>
        {BACK}
      </GateFrame>
    );
  }
  const record = view.consultation;
  const recordEnded = [
    "completed",
    "cancelled",
    "no_show",
    "technical_failure",
  ].includes(record.state);
  const remaining = timeRemainingAtEndOf(record);
  // DEV-001 release 6 staging fixes (P2): the reference consultation timing;
  // without a timing row the legacy model is shown exactly as before. When it
  // cannot be read a message says so and Join stays offered (the database
  // decides the model at the join).
  const timingRead = await resolveTiming(ATTORNEY_TIMING_SOURCES, record.id);
  const timing = timingRead.status === "reference" ? timingRead.view : null;
  const legacy = timingRead.status === "legacy";
  if (timingRead.status === "unavailable") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/attorney/consultations/[consultation]",
      operation: "resolveTiming",
      outcome: timingRead.status,
    });
  }
  // DEV-001 release 6 staging fixes (P3): the client's time change (aal2;
  // the attorney's own Consultation, decided by the database).
  const changeRead =
    record.path === "scheduled"
      ? await resolveTimeChangeView(ATTORNEY_TIME_CHANGE_SOURCES, record.id)
      : null;
  if (changeRead !== null && changeRead.status === "unavailable") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/attorney/consultations/[consultation]",
      operation: "resolveTimeChangeView",
      outcome: changeRead.status,
    });
  }
  const change =
    changeRead !== null && changeRead.status === "ready"
      ? changeRead.view
      : null;
  // DEV-001 release 6 staging fixes (P3 limitations; P4 4.6): the client's
  // zone, for the proposed and the current (possibly new) time (none
  // readable: the attorney's time alone).
  const clientZone =
    record.path === "scheduled"
      ? ((
          await resolveAttorneyClientZones(ATTORNEY_TIME_CHANGE_SOURCES, [
            record.id,
          ])
        ).get(record.id) ?? null)
      : null;
  const names = { attorney: null, client: null };
  const copy = isReference(timing)
    ? roomCopyOf(timing, timing.server_now, {
        names,
        modality: record.modality,
        paymentState: null,
      })
    : null;
  // DEV-001 release 6 staging fixes (final retest): a reference session that
  // is over without the client's first join (the attorney's End before it,
  // or the fixed end) leaves the Consultation live for Rosuno staff (spec
  // 2.2, 2.5); for the attorney it has ended, so the page shows the ended
  // state and not "In progress".
  const ended = recordEnded || (copy !== null && copy.phase === "ended");
  const state =
    ATTORNEY_STATE_LABELS[
      recordEnded || !ended ? view.displayState : "completed"
    ];
  const roomFacts = {
    title: "Consultation with your client",
    meta: roomMetaText(record.path, record.durationMinutes, record.modality),
    nominalEnd:
      timing === null
        ? view.nominalEnd
        : timing.fixed_end_at === null
          ? null
          : new Date(timing.fixed_end_at).toISOString(),
    closesAt: timing === null ? record.closesAt : null,
    serverNow: timing === null ? view.serverNow : timing.server_now,
    lengthText:
      record.durationMinutes === null ? null : `${record.durationMinutes} min`,
    reportHref: `/attorney/complaints?consultation=${record.id}`,
  };
  const referenceRoom =
    timing === null
      ? null
      : {
          knownProposal: timing.proposal_id,
          knownStarted: timing.paid_start_at !== null,
          endControl:
            copy !== null && copy.canEnd && timing.fixed_end_at !== null ? (
              <ReferenceEndControl
                role="attorney"
                action={attorneyTimingAction}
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
                otherName={proposalPartyName(timing, names)}
              />
            ) : null,
        };
  return (
    <AttorneyWorkspace
      section="consultations"
      titleId="attorney-consultation-title"
      title="Consultation"
      width="medium"
    >
      {BACK}
      <LiveRefresh seconds={15} active={!ended} />
      {ended && copy !== null ? (
        <section
          className="w-box aw-done"
          aria-labelledby="attorney-consultation-ended"
        >
          <h2 className="w-h2" id="attorney-consultation-ended">
            Consultation ended
          </h2>
          <ReferenceStage
            copy={copy}
            serverNow={timing?.server_now ?? view.serverNow}
            consultationId={record.id}
            action={null}
            links={{ pick: "", find: "", tell: "" }}
            opensAt={null}
            startsAt={null}
          />
          <div className="w-acts">
            <ButtonLink variant="primary" href="/attorney/dashboard">
              Back to Overview
            </ButtonLink>
            <ButtonLink
              variant="secondary"
              href="/attorney/consultations/history"
            >
              Past consultations
            </ButtonLink>
          </div>
        </section>
      ) : null}
      {ended && copy === null ? (
        <section
          className="w-box aw-done"
          aria-labelledby="attorney-consultation-ended"
        >
          <h2 className="w-h2" id="attorney-consultation-ended">
            Consultation ended
          </h2>
          {record.outcomeCode === null ? (
            <p className="sm muted">{ENDED_NOTE}</p>
          ) : (
            <Pill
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
            </Pill>
          )}
          <Facts
            items={[
              ...(record.startedAt === null
                ? []
                : ([
                    [
                      "Started",
                      <LocalTime
                        key="started"
                        at={record.startedAt}
                        style="day-time"
                      />,
                    ],
                  ] as const)),
              ...(record.endedAt === null
                ? []
                : ([
                    [
                      "Ended",
                      <LocalTime
                        key="ended"
                        at={record.endedAt}
                        style="day-time"
                      />,
                    ],
                  ] as const)),
              ...(record.durationMinutes === null
                ? []
                : ([
                    ["Booked length", durationText(record.durationMinutes)],
                  ] as const)),
              ...(remaining === null
                ? []
                : ([[TIME_REMAINING_TERM, remainingText(remaining)]] as const)),
              ...(record.state === "completed"
                ? ([["Ended by", "You"]] as const)
                : []),
            ]}
          />
          <div className="w-acts">
            <ButtonLink variant="primary" href="/attorney/dashboard">
              Back to Overview
            </ButtonLink>
            <ButtonLink
              variant="secondary"
              href="/attorney/consultations/history"
            >
              Past consultations
            </ButtonLink>
          </div>
        </section>
      ) : null}
      <Card
        id="attorney-consultation-summary"
        title={
          record.bookingStart === null ? (
            PATH_LABELS[record.path]
          ) : (
            <LocalTime at={record.bookingStart} style="datetime" />
          )
        }
      >
        <div className="row between l-g8">
          <Pill tone={state.tone}>{state.label}</Pill>
          <span className="xs subtle">
            <LocalZoneLabel />
          </span>
        </div>
        <div className="row w-rqhead">
          <ModalityTile modality={record.modality} large />
          <div className="col grow l-g1-minw0">
            <p className="w-rqn">
              {record.durationMinutes === null
                ? modalityText(record.modality)
                : `${modalityText(record.modality)}, ${durationText(record.durationMinutes)}`}
            </p>
            <p className="sm muted">{PATH_LABELS[record.path]}</p>
          </div>
        </div>
        <p className="xs subtle">{WORKSPACE_NOTE}</p>
        {ended ? <p className="w-note info">{ENDED_NOTE}</p> : null}
        {timingRead.status === "unavailable" ? (
          <Alert tone="warning" title="Not available right now" role="status">
            The consultation’s timing can’t be shown right now. You can still
            join below; please refresh the page in a moment for the latest.
          </Alert>
        ) : null}
        {copy === null || copy.phase === "ended" ? null : (
          <ReferenceStage
            copy={copy}
            serverNow={timing?.server_now ?? view.serverNow}
            consultationId={record.id}
            action={null}
            links={{ pick: "", find: "", tell: "" }}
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
            {/* DEV-001 pass 3 (T0-4, N-A1, N-A2, section 1.5): the design's
            states by the server's phase. */}
            {view.phase === "before_open" &&
            record.opensAt !== null &&
            view.serverNow < Date.parse(record.opensAt) ? (
              <DeadlinePanel
                id="attorney-start-opens"
                title={
                  <>
                    {`${ATTORNEY_SOON_NOTE} You can start from `}
                    <LocalTime at={record.opensAt} style="time" />.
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
            ) : null}
            {view.phase === "before_open" &&
            (record.opensAt === null ||
              view.serverNow >= Date.parse(record.opensAt)) ? (
              <p className="w-note">{NOT_OPEN_NOTE}</p>
            ) : null}
            {view.startable ? (
              <p
                className={
                  record.bookingStart !== null &&
                  view.serverNow >= Date.parse(record.bookingStart)
                    ? "w-note warn"
                    : "w-note ok"
                }
              >
                {record.bookingStart !== null &&
                view.serverNow >= Date.parse(record.bookingStart)
                  ? ATTORNEY_LATE_NOTE
                  : ATTORNEY_READY_NOTE}
              </p>
            ) : null}
            {view.startable &&
            record.path === "instant" &&
            record.closesAt !== null ? (
              <DeadlinePanel
                id="attorney-start-by"
                tone="act"
                title={
                  <>
                    {"Start by "}
                    <LocalTime at={record.closesAt} style="time" />
                  </>
                }
                countdownLabel="Time left to start"
                deadline={record.closesAt}
                serverNow={view.serverNow}
                sub="The consultation must start inside its window."
              />
            ) : null}
            {view.phase === "overrun" && record.closesAt !== null ? (
              <DeadlinePanel
                id="attorney-overrun"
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
                flag={END_TO_COMPLETE}
              />
            ) : null}
            {view.phase === "closed_live" ? (
              <p className="w-note warn" role="status">
                {ATTORNEY_CLOSED_LIVE_NOTE}
              </p>
            ) : null}
            {view.phase === "closed_unstarted" ? (
              <p className="w-note">{ATTORNEY_CLOSED_UNSTARTED_NOTE}</p>
            ) : null}
          </>
        ) : null}
        {change === null ? null : (
          <TimeChangeCard
            view={change}
            consultationId={record.id}
            clientZone={clientZone}
          />
        )}
        {record.bookingStart === null ||
        record.bookingEnd === null ||
        ended ||
        record.state === "live" ? null : (
          <div className="l-mt12">
            <AddToCalendar
              id={record.id}
              start={record.bookingStart}
              end={record.bookingEnd}
              title="Rosuno consultation"
              description="Open your Rosuno consultation page a few minutes before the start."
              path={`/attorney/consultations/${record.id}`}
            />
          </div>
        )}
        <Facts
          items={[
            [
              "Consultation",
              record.durationMinutes === null
                ? modalityText(record.modality)
                : `${modalityText(record.modality)}, ${durationText(record.durationMinutes)}`,
            ],
            ["How soon", PATH_LABELS[record.path]],
            ...(record.bookingStart === null || record.bookingEnd === null
              ? []
              : ([
                  [
                    "Time",
                    <>
                      <LocalTime at={record.bookingStart} style="day-time" />
                      {" to "}
                      <LocalTime at={record.bookingEnd} style="time" />
                      <CounterpartTime
                        at={record.bookingStart}
                        otherZone={clientZone}
                        otherName="the client"
                      />
                    </>,
                  ],
                ] as const)),
            ...(record.opensAt === null || record.closesAt === null
              ? []
              : ([
                  [
                    "Room open",
                    <>
                      <LocalTime at={record.opensAt} style="day-time" />
                      {" to "}
                      <LocalTime at={record.closesAt} style="time" />
                    </>,
                  ],
                ] as const)),
            ...(record.startedAt === null
              ? []
              : ([
                  [
                    "Started",
                    <LocalTime
                      key="started"
                      at={record.startedAt}
                      style="day-time"
                    />,
                  ],
                ] as const)),
            ...(record.endedAt === null
              ? []
              : ([
                  [
                    "Ended",
                    <LocalTime
                      key="ended"
                      at={record.endedAt}
                      style="day-time"
                    />,
                  ],
                ] as const)),
            ...(record.outcomeCode === null
              ? []
              : ([
                  [
                    "How it ended",
                    outcomeLabelOf(record.outcomeCode) ??
                      COMPLETION_LABELS[record.outcomeCode] ??
                      "Ended",
                  ],
                ] as const)),
            ...(record.mediaState === null
              ? []
              : ([
                  [
                    "Consultation room",
                    roomStateText(record.mediaState, view.phase),
                  ],
                ] as const)),
            // DEV-001 release 6 staging fixes (P3, ATT:1184, 1388; AC-3):
            // who cancelled and when; the fee outcome stays with the
            // cancellation policy.
            ...(record.state === "cancelled" &&
            (record.outcomeCode === "client_cancelled" ||
              record.outcomeCode === "attorney_cancelled")
              ? ([
                  [
                    "Booking history",
                    <span key="history">
                      {record.outcomeCode === "client_cancelled"
                        ? CANCELLED_BY_CLIENT_ON
                        : CANCELLED_BY_YOU_ON}
                      {record.endedAt === null ? null : (
                        <>
                          {" "}
                          <LocalTime at={record.endedAt} style="day" />
                        </>
                      )}
                      <span className="xs subtle l-dblock">
                        {CANCELLED_DETAIL}
                      </span>
                    </span>,
                  ],
                ] as const)
              : []),
          ]}
        />
        {timingRead.status === "unavailable" ? (
          // The timing read failed: Join is still offered while the
          // Consultation is ready or live, through the reference join (the
          // database decides the model), with the S9 Start as the S9 read
          // offers it (a reference Consultation answers automatic_start) and
          // the early end below, so a valid consultation is never blocked
          // without a message.
          <RoomCommandPanel
            consultationId={record.id}
            joinable={record.state === "ready" || record.state === "live"}
            startable={view.startable}
            endable={false}
            room={roomFacts}
            reference={{
              knownProposal: null,
              knownStarted: false,
              endControl: null,
            }}
          />
        ) : (
          <RoomCommandPanel
            consultationId={record.id}
            joinable={copy === null ? view.joinable : copy.joinable}
            startable={copy === null ? view.startable : false}
            endable={copy === null ? view.endable : false}
            room={roomFacts}
            reference={referenceRoom}
          />
        )}
        <CompletionPanel
          consultationId={record.id}
          cancellable={cancellable(record, view.serverNow)}
          endableEarly={
            copy === null && earlyEndOffered(record, view.serverNow)
          }
          changePending={
            change !== null && pendingChange(change, change.serverNow)
          }
        />
        <Cluster>
          <ButtonLink
            variant="tertiary"
            href={`/attorney/complaints?consultation=${record.id}`}
          >
            Report a problem
          </ButtonLink>
        </Cluster>
      </Card>
      <Card id="attorney-consultation-attendance" title="Attendance recorded">
        <Facts
          items={[
            [
              "You joined",
              record.attorneyJoinedAt === null ? (
                "Not yet"
              ) : (
                <LocalTime at={record.attorneyJoinedAt} style="day-time" />
              ),
            ],
            [
              "The client joined",
              record.clientJoinedAt === null ? (
                "Not yet"
              ) : (
                <LocalTime at={record.clientJoinedAt} style="day-time" />
              ),
            ],
            ["Both present together", record.bothPresent ? "Yes" : "No"],
            ["Reconnections", String(record.reconnections)],
          ]}
        />
        <p className="xs subtle">{EVIDENCE_NOTE}</p>
      </Card>
      <PaymentCard
        view={await resolveAttorneyConsultationPayment(
          EARNINGS_SOURCES,
          record.id,
        )}
        cancelled={record.state === "cancelled"}
      />
      <CommunicationSection
        view={await resolveAttorneyCommunication(
          ATTORNEY_COMMUNICATION_SOURCES,
          record.id,
        )}
        consultationId={record.id}
        prefix="attorney"
        history={
          historyId === null
            ? null
            : await resolveAttorneyDocumentHistory(
                ATTORNEY_COMMUNICATION_SOURCES,
                record.id,
                historyId,
              )
        }
      />
      {BACK}
    </AttorneyWorkspace>
  );
}
