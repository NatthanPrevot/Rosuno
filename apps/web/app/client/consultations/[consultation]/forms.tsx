"use client";

// The client's consultation room panel (MVP-001 S9).
//
// The join form posts to its server action and the panel shows only the fixed
// message for the state that action returns, or, once the server granted
// media access, the consultation room in a frame on the configured provider
// origin (the only frame source the Content-Security-Policy admits). The
// server decides afresh on every submission: whether the Consultation is the
// client's own, its state, the permitted window and the room. A hidden field
// only names which Consultation the request concerns. Joining again (after a
// dropped connection) asks the server for a new short-lived token for the
// same room. No timer in the browser decides anything.

import {
  useActionState,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  INITIAL_COMMUNICATION_STATE,
  type CommunicationActionState,
} from "../../../../src/application/consultation-communication.ts";
import {
  INITIAL_CANCEL_STATE,
  type CancelActionState,
} from "../../../../src/application/consultation-outcomes.ts";
import {
  INITIAL_JOIN_STATE,
  type JoinActionState,
} from "../../../../src/application/consultations.ts";
import {
  CANCEL_CONFIRM_LABEL,
  CANCEL_CONFIRM_PROMPT,
  CANCEL_DIALOG_TITLE,
  CANCEL_KEEP_LABEL,
  CANCEL_LABEL,
  CANCEL_MESSAGES,
  CANCEL_NOTE,
  messageOf,
} from "../../../../src/presentation/completion-labels.ts";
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
  FRAME_ALLOW,
  FRAME_TITLE,
  JOIN_LABEL,
  joinMessage,
  REJOIN_LABEL,
  RESCHEDULE_OR_CANCEL,
} from "../../../../src/presentation/consultation-labels.ts";
import {
  INITIAL_TIME_CHANGE_STATE,
  type TimeChangeActionState,
} from "../../../../src/application/time-changes.ts";
import {
  CANCEL_HEADING,
  CLIENT_CANCEL_CLOSES_CHANGE,
  PICK_NEW_TIME,
  RESCHEDULE_HEADING,
  RESCHEDULE_UNAVAILABLE,
  WITHDRAW_TIME_CHANGE,
  withdrawMessage,
} from "../../../../src/presentation/time-change-labels.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import {
  Alert,
  Button,
  Cluster,
  FormSubmit,
  MediaFrame,
  Stack,
  SubmitButton,
  Text,
  TextAreaField,
  TextField,
} from "../../../../src/presentation/design-system.tsx";
import { ConsultationPresence } from "../../../../src/presentation/consultation-presence.tsx";
import {
  RoomShell,
  type RoomFacts,
} from "../../../../src/presentation/room-shell.tsx";
import {
  cancelConsultationAction,
  clientPresenceTickAction,
  joinConsultationAction,
  joinReferenceConsultationAction,
  openDocumentAction,
  replaceDocumentAction,
  revokeDocumentAction,
  sendMessageAction,
  uploadDocumentAction,
  withdrawTimeChangeAction,
} from "../actions.ts";

function Outcome({ state }: { readonly state: JoinActionState }) {
  const message = joinMessage(state);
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

// DEV-001 (journey fixes): the page refreshes itself while the client waits;
// when the server reports the room joinable (the attorney started), the Join
// button is focused and announced once. The frame is shown only while the
// room is open, so after the end it goes away with the page's refresh.
// DEV-001 pass 3 (ROOM-3, N-C7): the granted room is shown in the design's
// focused room (its header, the in-call timer and, once the scheduled time
// is over, the room's closing); Leave unmounts the frame and Join asks the
// server again.
// DEV-001 release 6 staging fixes (P2): for a reference-model consultation
// ("reference"), Join records the client's presence first
// (consultation_join), the presence is kept while in the room (every 10
// seconds and when the page becomes visible), and the room carries the End
// and proposal controls.
export function JoinPanel({
  consultationId,
  joinable,
  room,
  reference = null,
}: {
  readonly consultationId: string;
  readonly joinable: boolean;
  readonly room: RoomFacts;
  readonly reference?: {
    readonly knownProposal: string | null;
    // Whether the render shows the paid time started (a start made since,
    // by any party or the timer, asks for one fresh render; final retest).
    readonly knownStarted: boolean;
    readonly endControl: ReactNode;
  } | null;
}) {
  const [state, action, pending] = useActionState(
    reference === null
      ? joinConsultationAction
      : joinReferenceConsultationAction,
    INITIAL_JOIN_STATE,
  );
  const button = useRef<HTMLButtonElement | null>(null);
  const [wasJoinable, setWasJoinable] = useState(joinable);
  const [announced, setAnnounced] = useState(false);
  // The granted answer the client left the room after.
  const [leftAt, setLeftAt] = useState<JoinActionState | null>(null);
  useEffect(() => {
    if (joinable && !wasJoinable) {
      setAnnounced(true);
      button.current?.focus();
    }
    setWasJoinable(joinable);
  }, [joinable, wasJoinable]);
  const inRoom = state.status === "granted" && joinable && leftAt !== state;
  return (
    <div id="room">
      <Stack gap="tight">
        {reference === null &&
        announced &&
        joinable &&
        state.status === "idle" ? (
          <p className="sm b" role="status">
            The attorney has started the consultation. Join now.
          </p>
        ) : null}
        <Outcome state={state} />
        {state.status === "granted" && inRoom ? (
          <RoomShell
            facts={room}
            role="client"
            onLeave={() => setLeftAt(state)}
            endControl={reference?.endControl}
          >
            {reference === null ? null : (
              <ConsultationPresence
                consultationId={consultationId}
                tick={clientPresenceTickAction}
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
        {joinable && !inRoom ? (
          <Cluster>
            <form action={action} id="join">
              <input type="hidden" name="consultation" value={consultationId} />
              <FormSubmit
                ref={button}
                className="btn btn-ink"
                data-variant="primary"
                disabled={pending}
              >
                {state.status === "granted" ? REJOIN_LABEL : JOIN_LABEL}
              </FormSubmit>
            </form>
          </Cluster>
        ) : null}
      </Stack>
    </div>
  );
}

// DEV-001 pass 3 (N-C11; the design's record action "Reschedule or cancel"):
// one disclosure holding the rescheduling and the existing cancellation.
// While the Consultation cannot be cancelled only the cancellation panel
// stays mounted, so its fixed outcome message stays in view after a
// cancellation. DEV-001 release 6 staging fixes (P3, R10; replaces CS 18's
// gate): "Pick a new time" opens the picker while the server reports a
// change can be requested; while one is pending the button is disabled with
// the one-at-a-time note; while the rescheduling minimum is not configured
// the fail-closed line; otherwise (the instant path, too late, an unsettled
// payment) the Reschedule part is not drawn.
export type RescheduleChoice =
  | { readonly mode: "open"; readonly href: string; readonly body: string }
  | { readonly mode: "pending"; readonly note: string }
  | { readonly mode: "unavailable" }
  | null;

export function RescheduleOrCancel({
  available,
  reschedule = null,
  children,
}: {
  readonly available: boolean;
  readonly reschedule?: RescheduleChoice;
  // The cancellation panel.
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!available) {
    return <>{children}</>;
  }
  return (
    <div className="stack l-g8">
      <Cluster>
        <button
          className="btn btn-line btn-sm"
          type="button"
          aria-expanded={open}
          aria-controls="reschedule-or-cancel"
          onClick={() => setOpen(!open)}
        >
          {RESCHEDULE_OR_CANCEL}
        </button>
      </Cluster>
      <div id="reschedule-or-cancel" hidden={!open}>
        <Stack gap="tight">
          {reschedule === null ? null : (
            <>
              <h3 className="h4">{RESCHEDULE_HEADING}</h3>
              {reschedule.mode === "open" ? (
                <>
                  <Text size="small">{reschedule.body}</Text>
                  <Cluster>
                    <AppLink
                      className="btn btn-ink btn-sm"
                      href={reschedule.href}
                    >
                      {PICK_NEW_TIME}
                    </AppLink>
                  </Cluster>
                </>
              ) : reschedule.mode === "pending" ? (
                <>
                  <Cluster>
                    <button
                      className="btn btn-ink btn-sm"
                      type="button"
                      disabled
                      aria-describedby="reschedule-pending"
                    >
                      {PICK_NEW_TIME}
                    </button>
                  </Cluster>
                  <Text size="small" tone="muted">
                    <span id="reschedule-pending">{reschedule.note}</span>
                  </Text>
                </>
              ) : (
                <Text size="small">{RESCHEDULE_UNAVAILABLE}</Text>
              )}
            </>
          )}
          <h3 className="h4">{CANCEL_HEADING}</h3>
          {children}
        </Stack>
      </div>
    </div>
  );
}

// MVP-001 S10: the client's Message composer and document forms. Each form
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
          id="client-message-body"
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
          id="client-document-file"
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
          id={`client-replacement-${documentId}`}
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

// MVP-001 S11: the client cancels before the consultation starts. A hidden
// field only names the Consultation; the server decides afresh whether it is
// the client's own and whether it can still be cancelled, frees the booked
// time, closes the room and tells the attorney. No money moves here.
// Correction pass (A7): the first button only asks for confirmation; the
// form is sent from the second step, which lasts until the next answer.
export function CancelPanel({
  consultationId,
  cancellable,
  changePending = false,
}: {
  readonly consultationId: string;
  // Whether the page reports the Consultation cancellable; the panel stays
  // mounted after a cancellation refreshes the page, so the fixed outcome
  // message stays in view.
  readonly cancellable: boolean;
  // DEV-001 release 6 staging fixes (P3, C3): a time change is pending; the
  // modal says it is closed with the cancellation.
  readonly changePending?: boolean;
}) {
  const [state, action, pending] = useActionState<CancelActionState, FormData>(
    cancelConsultationAction,
    INITIAL_CANCEL_STATE,
  );
  // The answer the confirmation was asked after; a new answer ends it.
  const [confirmingAt, setConfirmingAt] = useState<CancelActionState | null>(
    null,
  );
  const message = messageOf(state, CANCEL_MESSAGES);
  return (
    <Stack gap="tight">
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      {!cancellable ? null : confirmingAt === state ? (
        <form action={action}>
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
                {changePending ? <p>{CLIENT_CANCEL_CLOSES_CHANGE}</p> : null}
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
              onClick={() => setConfirmingAt(state)}
            >
              {CANCEL_LABEL}
            </Button>
          </Cluster>
        </Stack>
      )}
    </Stack>
  );
}

// DEV-001 release 6 staging fixes (P3, AMB-R7): the client's one-tap
// withdrawal of their pending time change. The form names the change (and
// the Consultation, for the page's refresh); the database decides that it
// is the client's own and still pending, closes it as a client withdrawal
// and leaves the Booking and the payment untouched. Only the fixed message
// of the answer is shown.
export function WithdrawTimeChange({
  consultationId,
  timeChangeId,
}: {
  readonly consultationId: string;
  readonly timeChangeId: string;
}) {
  const [state, action, pending] = useActionState<
    TimeChangeActionState,
    FormData
  >(withdrawTimeChangeAction, INITIAL_TIME_CHANGE_STATE);
  const message = withdrawMessage(state);
  return (
    <form action={action}>
      <Stack gap="tight">
        {message === null ? null : (
          <Alert
            tone={message.tone}
            title={message.title}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.body}
          </Alert>
        )}
        <input type="hidden" name="consultation" value={consultationId} />
        <input type="hidden" name="time_change" value={timeChangeId} />
        {state.status === "outcome" ? null : (
          <Cluster>
            <SubmitButton variant="secondary" disabled={pending}>
              {WITHDRAW_TIME_CHANGE}
            </SubmitButton>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}
