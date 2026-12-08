"use client";

// The attorney's consultation room and command panels (MVP-001 S9).
//
// Each form posts to its server action and the panel shows only the fixed
// message for the state that action returns, or, once the server granted
// media access, the consultation room in a frame on the configured provider
// origin (the only frame source the Content-Security-Policy admits). The
// server decides afresh on every submission: whether the Consultation is the
// attorney's own, its state, the permitted window, every precondition of the
// start and every consequence of the end. A hidden field only names which
// Consultation the request concerns. No timer in the browser decides
// anything.

import { useActionState, useState, useTransition, type ReactNode } from "react";

import {
  INITIAL_COMMUNICATION_STATE,
  type CommunicationActionState,
} from "../../../../src/application/consultation-communication.ts";
import {
  INITIAL_CANCEL_STATE,
  INITIAL_END_EARLY_STATE,
  type CancelActionState,
  type EndEarlyActionState,
} from "../../../../src/application/consultation-outcomes.ts";
import {
  INITIAL_COMMAND_STATE,
  INITIAL_JOIN_STATE,
  type CommandActionState,
  type JoinActionState,
} from "../../../../src/application/consultations.ts";
import {
  communicationMessage,
  DOCUMENT_FIELD_HINT,
  DOCUMENT_FIELD_LABEL,
  DOWNLOAD_LINK_LABEL,
  MESSAGE_FIELD_HINT,
  MESSAGE_FIELD_LABEL,
  OPEN_LABEL,
  REPLACE_FIELD_HINT,
  REPLACE_FIELD_LABEL,
  REPLACE_LABEL,
  REVOKE_LABEL,
  SEND_LABEL,
  UPLOAD_LABEL,
} from "../../../../src/presentation/communication-labels.ts";
import {
  commandMessage,
  END_CONFIRM_BODY,
  END_CONFIRM_LABEL,
  END_CONFIRM_TITLE,
  END_EARLY_CONFIRM_LABEL,
  END_KEEP_LABEL,
  END_LABEL,
  FRAME_ALLOW,
  FRAME_TITLE,
  JOIN_LABEL,
  joinMessage,
  REJOIN_LABEL,
  START_LABEL,
} from "../../../../src/presentation/consultation-labels.ts";
import { ConfirmDialog } from "../../../../src/presentation/confirm-dialog.tsx";
import { ConsultationPresence } from "../../../../src/presentation/consultation-presence.tsx";
import { REFERENCE_JOIN_LABEL } from "../../../../src/presentation/consultation-timing-labels.ts";
import { useServerNow } from "../../../../src/presentation/countdown.tsx";
import {
  RoomShell,
  type RoomFacts,
} from "../../../../src/presentation/room-shell.tsx";
import { minutesLeftText } from "../../../../src/presentation/timing.ts";
import { ATTORNEY_CANCEL_CLOSES_CHANGE } from "../../../../src/presentation/time-change-labels.ts";
import {
  CANCEL_CONFIRM_LABEL,
  CANCEL_CONFIRM_PROMPT,
  CANCEL_DIALOG_TITLE,
  CANCEL_KEEP_LABEL,
  CANCEL_LABEL,
  CANCEL_MESSAGES,
  CANCEL_NOTE,
  END_EARLY_DIALOG_TITLE,
  END_EARLY_MESSAGES,
  END_EARLY_NOTE,
  messageOf,
} from "../../../../src/presentation/completion-labels.ts";
import {
  Alert,
  Button,
  Cluster,
  MediaFrame,
  Stack,
  SubmitButton,
  Text,
  TextAreaField,
  TextField,
} from "../../../../src/presentation/design-system.tsx";
import {
  attorneyPresenceTickAction,
  joinReferenceConsultationAction,
  cancelConsultationAction,
  endConsultationAction,
  endEarlyAction,
  joinConsultationAction,
  openDocumentAction,
  replaceDocumentAction,
  revokeDocumentAction,
  sendMessageAction,
  startConsultationAction,
  uploadDocumentAction,
} from "../actions.ts";

function Message({
  message,
}: {
  readonly message: {
    readonly tone: "information" | "success" | "warning" | "error" | "neutral";
    readonly title: string;
    readonly body: string;
  } | null;
}) {
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "error" ? "alert" : "status"}
    >
      {message.body}
    </Alert>
  );
}

// DEV-001 pass 3 (N-A2; CD-I2): End asks first in the design's modal ("End
// the consultation?", the time still scheduled and the autofocused "Keep
// going"); the modal's button submits the end form and the server decides as
// before. No reason is collected (A20). The time left is read on the
// server-anchored clock from the stored scheduled end.
// DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 14): before the
// scheduled end, End is an early end: the modal says so (the early-end text)
// and submits consultation_end_early; from the scheduled end it submits the
// normal end. The choice is made when End is pressed; the server decides
// again (consultation_end answers early before the scheduled end,
// consultation_end_early not_early from it).
function EndControl({
  consultationId,
  action,
  earlyAction,
  pending,
  room,
}: {
  readonly consultationId: string;
  readonly action: (formData: FormData) => void;
  readonly earlyAction: (formData: FormData) => void;
  readonly pending: boolean;
  readonly room: RoomFacts;
}) {
  const [confirming, setConfirming] = useState<"end" | "early" | null>(null);
  const now = useServerNow(room.serverNow);
  const end = room.nominalEnd === null ? NaN : Date.parse(room.nominalEnd);
  const left =
    now !== null && Number.isFinite(end) && end > now ? end - now : null;
  const early = confirming === "early";
  return (
    <form
      action={(formData) => {
        setConfirming(null);
        (early ? earlyAction : action)(formData);
      }}
    >
      <input type="hidden" name="consultation" value={consultationId} />
      <Button
        variant="primary"
        disabled={pending}
        onClick={() => setConfirming(left === null ? "end" : "early")}
      >
        {END_LABEL}
      </Button>
      {confirming !== null ? (
        <ConfirmDialog
          id="end-dialog-title"
          title={early ? END_EARLY_DIALOG_TITLE : END_CONFIRM_TITLE}
          keepLabel={END_KEEP_LABEL}
          confirmLabel={early ? END_EARLY_CONFIRM_LABEL : END_CONFIRM_LABEL}
          onKeep={() => setConfirming(null)}
          pending={pending}
          destructive
        >
          <p>{END_CONFIRM_BODY}</p>
          {left === null ? null : (
            <p>{`${minutesLeftText(left)} of the scheduled time.`}</p>
          )}
          {early ? <p>{END_EARLY_NOTE}</p> : null}
        </ConfirmDialog>
      ) : null}
    </form>
  );
}

// DEV-001 (journey fixes): the room and the start and end commands in one
// panel, offered as the server reports them possible. Start opens the room at
// once: after the server answers that the Consultation started, the panel asks
// for the room exactly as Join does (the database grants media access only
// once started), so the attorney joins in one click. Join and Rejoin stay
// offered while the room is open. The frame is shown only while the room is
// open (the page refreshes after each command, so after End it goes away).
// The panel stays mounted across those refreshes, so the fixed outcome
// message stays in view.
// DEV-001 pass 3 (ROOM-3, N-A2): the granted room is shown in the design's
// focused room (its header, the in-call timer, the room's closing with "End
// the consultation to complete it.", Leave, Report a problem and End).
// DEV-001 release 6 staging fixes (P2): for a reference-model consultation
// ("reference") there is no Start: "Join the consultation room" records the
// attorney's presence first (consultation_join) and the database starts the
// paid time when the rules say so; the presence is kept while in the room and
// the room carries the End dialog with its reasons and the proposal.
export function RoomCommandPanel({
  consultationId,
  joinable,
  startable,
  endable,
  room,
  reference = null,
}: {
  readonly consultationId: string;
  readonly joinable: boolean;
  readonly startable: boolean;
  readonly endable: boolean;
  readonly room: RoomFacts;
  readonly reference?: {
    readonly knownProposal: string | null;
    // Whether the render shows the paid time started (a start made since,
    // by any party or the timer, asks for one fresh render; final retest).
    readonly knownStarted: boolean;
    readonly endControl: ReactNode;
  } | null;
}) {
  const [state, setRoom] = useState<JoinActionState>(INITIAL_JOIN_STATE);
  const [joining, startJoining] = useTransition();
  const [startState, startAction, starting] = useActionState<
    CommandActionState,
    FormData
  >(async (previous, formData) => {
    const started = await startConsultationAction(previous, formData);
    if (
      started.status === "outcome" &&
      (started.outcome === "consultation_started" ||
        started.outcome === "already_started")
    ) {
      setRoom(await joinConsultationAction(INITIAL_JOIN_STATE, formData));
    }
    return started;
  }, INITIAL_COMMAND_STATE);
  const [endState, endAction, ending] = useActionState<
    CommandActionState,
    FormData
  >(endConsultationAction, INITIAL_COMMAND_STATE);
  const [earlyEndState, earlyEndAction, endingEarly] = useActionState<
    EndEarlyActionState,
    FormData
  >(endEarlyAction, INITIAL_END_EARLY_STATE);
  const join = (formData: FormData) =>
    startJoining(async () => {
      setRoom(
        await (
          reference === null
            ? joinConsultationAction
            : joinReferenceConsultationAction
        )(INITIAL_JOIN_STATE, formData),
      );
    });
  const pending = starting || ending || endingEarly || joining;
  const inRoom = state.status === "granted" && joinable;
  const end =
    reference !== null ? (
      reference.endControl
    ) : endable ? (
      <EndControl
        consultationId={consultationId}
        action={endAction}
        earlyAction={earlyEndAction}
        pending={pending}
        room={room}
      />
    ) : null;
  return (
    <div id="room">
      <Stack gap="tight">
        <Message message={commandMessage(startState)} />
        <Message message={joinMessage(state, "attorney")} />
        <Message message={commandMessage(endState)} />
        <Message message={messageOf(earlyEndState, END_EARLY_MESSAGES)} />
        {state.status === "granted" && inRoom ? (
          <RoomShell
            facts={room}
            role="attorney"
            onLeave={() => setRoom(INITIAL_JOIN_STATE)}
            endControl={end}
          >
            {reference === null ? null : (
              <ConsultationPresence
                consultationId={consultationId}
                tick={attorneyPresenceTickAction}
                knownProposal={reference.knownProposal}
                knownStarted={reference.knownStarted}
              />
            )}
            <MediaFrame ratio="landscape">
              <iframe
                src={state.frameUrl}
                title={FRAME_TITLE}
                allow={FRAME_ALLOW}
              />
            </MediaFrame>
          </RoomShell>
        ) : null}
        {!inRoom && (startable || endable || joinable) ? (
          <Cluster>
            {startable ? (
              <form action={startAction}>
                <input
                  type="hidden"
                  name="consultation"
                  value={consultationId}
                />
                <SubmitButton variant="primary" disabled={pending}>
                  {START_LABEL}
                </SubmitButton>
              </form>
            ) : null}
            {joinable ? (
              <form action={join}>
                <input
                  type="hidden"
                  name="consultation"
                  value={consultationId}
                />
                <SubmitButton variant="secondary" disabled={pending}>
                  {state.status === "granted"
                    ? REJOIN_LABEL
                    : reference === null
                      ? JOIN_LABEL
                      : REFERENCE_JOIN_LABEL}
                </SubmitButton>
              </form>
            ) : null}
            {end}
          </Cluster>
        ) : null}
      </Stack>
    </div>
  );
}

// MVP-001 S11: cancelling before the start and ending early by agreement,
// offered as the page reports them possible; the server decides again on
// submission. A hidden field only names the Consultation.
export function CompletionPanel({
  consultationId,
  cancellable,
  endableEarly,
  changePending = false,
}: {
  readonly consultationId: string;
  readonly cancellable: boolean;
  readonly endableEarly: boolean;
  // DEV-001 release 6 staging fixes (P3, C3): the client's time change is
  // pending; the cancellation modal says it is closed with it.
  readonly changePending?: boolean;
}) {
  const [cancelState, cancelAction, cancelling] = useActionState<
    CancelActionState,
    FormData
  >(cancelConsultationAction, INITIAL_CANCEL_STATE);
  const [earlyState, earlyAction, ending] = useActionState<
    EndEarlyActionState,
    FormData
  >(endEarlyAction, INITIAL_END_EARLY_STATE);
  const pending = cancelling || ending;
  // Correction pass (A7): the cancellation is asked for in two steps; the
  // second (sending the form) lasts until the next cancellation answer.
  const [confirmingAt, setConfirmingAt] = useState<CancelActionState | null>(
    null,
  );
  const [endingEarly, setEndingEarly] = useState(false);
  return (
    <Stack gap="tight">
      <Message message={messageOf(cancelState, CANCEL_MESSAGES)} />
      <Message message={messageOf(earlyState, END_EARLY_MESSAGES)} />
      {!cancellable ? null : confirmingAt === cancelState ? (
        <form action={cancelAction}>
          {/* DEV-001 pass 3 (N-C11): the second step is the design's
              cancellation modal; its one submit button confirms. */}
          <div className="scrim rz-dlg-scrim">
            <div
              className="modal dlg rz-dlg"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cancel-dialog-title"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setConfirmingAt(null);
                }
              }}
            >
              <h2 className="h4" id="cancel-dialog-title">
                {CANCEL_DIALOG_TITLE}
              </h2>
              <div className="rz-dlg__body">
                <p>{CANCEL_CONFIRM_PROMPT}</p>
                <p>{CANCEL_NOTE}</p>
                {changePending ? <p>{ATTORNEY_CANCEL_CLOSES_CHANGE}</p> : null}
              </div>
              <input type="hidden" name="consultation" value={consultationId} />
              <div className="row rz-dlg__acts">
                <Button
                  variant="primary"
                  disabled={pending}
                  autoFocus
                  onClick={() => setConfirmingAt(null)}
                >
                  {CANCEL_KEEP_LABEL}
                </Button>
                <SubmitButton variant="secondary" disabled={pending}>
                  {CANCEL_CONFIRM_LABEL}
                </SubmitButton>
              </div>
            </div>
          </div>
        </form>
      ) : (
        <Stack gap="tight">
          <Text size="small" tone="muted">
            {CANCEL_NOTE}
          </Text>
          <Cluster>
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => setConfirmingAt(cancelState)}
            >
              {CANCEL_LABEL}
            </Button>
          </Cluster>
        </Stack>
      )}
      {endableEarly ? (
        <form
          action={(formData) => {
            setEndingEarly(false);
            earlyAction(formData);
          }}
        >
          <Stack gap="tight">
            <Text size="small" tone="muted">
              {END_EARLY_NOTE}
            </Text>
            <input type="hidden" name="consultation" value={consultationId} />
            <Cluster>
              {/* DEV-001 pass 3 (N-A2): asked first in the design's modal;
                  the modal's button submits. */}
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => setEndingEarly(true)}
              >
                {END_EARLY_CONFIRM_LABEL}
              </Button>
            </Cluster>
            {endingEarly ? (
              <div className="scrim rz-dlg-scrim">
                <div
                  className="modal dlg rz-dlg"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="end-early-dialog-title"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setEndingEarly(false);
                    }
                  }}
                >
                  <h2 className="h4" id="end-early-dialog-title">
                    {END_EARLY_DIALOG_TITLE}
                  </h2>
                  <div className="rz-dlg__body">
                    <p>{END_CONFIRM_BODY}</p>
                    <p>{END_EARLY_NOTE}</p>
                  </div>
                  <div className="row rz-dlg__acts">
                    <Button
                      variant="primary"
                      disabled={pending}
                      autoFocus
                      onClick={() => setEndingEarly(false)}
                    >
                      {END_KEEP_LABEL}
                    </Button>
                    <SubmitButton variant="secondary" disabled={pending}>
                      {END_EARLY_CONFIRM_LABEL}
                    </SubmitButton>
                  </div>
                </div>
              </div>
            ) : null}
          </Stack>
        </form>
      ) : null}
    </Stack>
  );
}

// MVP-001 S10: the attorney's Message composer and document forms. Each form
// posts to its server action and shows only the fixed message for the state
// that action returns, or, for a document the server authorized, a download
// link valid for the signed URL's short lifetime. A hidden field only names
// which Consultation or document the request concerns; the server decides
// afresh on every submission (the Consultation's own participant, whether
// communication is still open, the grant, every refusal). The browser never
// chooses a recipient and no file name is kept.

function CommunicationOutcome({
  state,
}: {
  readonly state: CommunicationActionState;
}) {
  const message = communicationMessage(state);
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "error" ? "alert" : "status"}
    >
      {message.body}
    </Alert>
  );
}

export function MessageComposer({
  consultationId,
}: {
  readonly consultationId: string;
}) {
  const [state, action, pending] = useActionState(
    sendMessageAction,
    INITIAL_COMMUNICATION_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <CommunicationOutcome state={state} />
        <input type="hidden" name="consultation" value={consultationId} />
        <TextAreaField
          id="attorney-message-body"
          name="body"
          label={MESSAGE_FIELD_LABEL}
          hint={MESSAGE_FIELD_HINT}
          maxLength={20000}
          rows={4}
          required
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {SEND_LABEL}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentUpload({
  consultationId,
}: {
  readonly consultationId: string;
}) {
  const [state, action, pending] = useActionState(
    uploadDocumentAction,
    INITIAL_COMMUNICATION_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <CommunicationOutcome state={state} />
        <input type="hidden" name="consultation" value={consultationId} />
        <TextField
          id="attorney-document-file"
          name="document"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          label={DOCUMENT_FIELD_LABEL}
          hint={DOCUMENT_FIELD_HINT}
          required
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            {UPLOAD_LABEL}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// MVP-001 S10 (PS-A5): the uploader's replacement of the current version.
// The new version's type, size and digest are measured on the server; the
// database decides again that this is the current version of the caller's
// own document and that communication is still open.
export function DocumentReplace({
  consultationId,
  documentId,
}: {
  readonly consultationId: string;
  readonly documentId: string;
}) {
  const [state, action, pending] = useActionState(
    replaceDocumentAction,
    INITIAL_COMMUNICATION_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <CommunicationOutcome state={state} />
        <input type="hidden" name="consultation" value={consultationId} />
        <input type="hidden" name="document" value={documentId} />
        <TextField
          id={`attorney-replacement-${documentId}`}
          name="replacement"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          label={REPLACE_FIELD_LABEL}
          hint={REPLACE_FIELD_HINT}
          required
        />
        <Cluster>
          <SubmitButton variant="tertiary" disabled={pending}>
            {REPLACE_LABEL}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentControls({
  consultationId,
  resourceId,
  openable,
  revocable,
}: {
  readonly consultationId: string;
  readonly resourceId: string;
  readonly openable: boolean;
  readonly revocable: boolean;
}) {
  const [opened, openAction, opening] = useActionState(
    openDocumentAction,
    INITIAL_COMMUNICATION_STATE,
  );
  const [revoked, revokeAction, revoking] = useActionState(
    revokeDocumentAction,
    INITIAL_COMMUNICATION_STATE,
  );
  return (
    <Stack gap="tight">
      <CommunicationOutcome state={opened} />
      <CommunicationOutcome state={revoked} />
      {opened.status === "download" ? (
        <Cluster>
          <a
            className="btn btn-quiet"
            data-variant="tertiary"
            href={opened.url}
          >
            {DOWNLOAD_LINK_LABEL}
          </a>
        </Cluster>
      ) : null}
      <Cluster>
        {openable ? (
          <form action={openAction}>
            <input type="hidden" name="resource" value={resourceId} />
            <SubmitButton variant="secondary" disabled={opening}>
              {OPEN_LABEL}
            </SubmitButton>
          </form>
        ) : null}
        {revocable ? (
          <form action={revokeAction}>
            <input type="hidden" name="consultation" value={consultationId} />
            <input type="hidden" name="resource" value={resourceId} />
            <SubmitButton variant="tertiary" disabled={revoking}>
              {REVOKE_LABEL}
            </SubmitButton>
          </form>
        ) : null}
      </Cluster>
    </Stack>
  );
}
