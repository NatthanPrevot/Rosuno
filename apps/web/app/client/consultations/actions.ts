"use server";

// The client's Consultation server action (MVP-001 S9; MBS section 14; TA
// section 46).
//
// The join action hands the submitted form (only the Consultation id) and
// this request's trusted ports to the consultation use case, which
// re-establishes the verified client on the server, checks that media is
// configured and the environment is bound, and asks the database to authorize
// the client's media access for this one Consultation; only then does the
// server ask the media provider for one short-lived meeting token and answer
// the consultation room's address for the frame. Next.js accepts this only as
// a POST request and applies its Server Action origin checks. The previous
// state comes back from the browser and is never read. Nothing the browser
// sends chooses an identity, a role, a room or a time; the token travels only
// in this action's answer and is never stored or logged.

import { revalidatePath } from "next/cache";

import {
  openClientDocument,
  replaceClientDocument,
  revokeClientDocument,
  sendClientMessage,
  uploadClientDocument,
  type CommunicationActionState,
} from "../../../src/application/consultation-communication.ts";
import {
  cancelClientConsultation,
  type CancelActionState,
} from "../../../src/application/consultation-outcomes.ts";
import {
  CLIENT_TIMING_COMMANDS,
  joinReferenceConsultation,
  presenceTick,
  runTimingForm,
  type PresenceTickState,
  type TimingActionState,
} from "../../../src/application/consultation-timing.ts";
import {
  requestDestinationOf,
  runTimeChangeCommand,
  type TimeChangeActionState,
} from "../../../src/application/time-changes.ts";
import {
  joinClientConsultation,
  type JoinActionState,
} from "../../../src/application/consultations.ts";
import { CLIENT_COMMUNICATION_SOURCES } from "../../../src/infrastructure/communications/communication-adapter.ts";
import { CLIENT_OUTCOME_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { CLIENT_CONSULTATION_SOURCES } from "../../../src/infrastructure/consultations/consultation-adapter.ts";
import { CLIENT_TIMING_SOURCES } from "../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { CLIENT_TIME_CHANGE_SOURCES } from "../../../src/infrastructure/consultations/time-change-adapter.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";

export async function joinConsultationAction(
  _previous: JoinActionState,
  formData: FormData,
): Promise<JoinActionState> {
  return joinClientConsultation(CLIENT_CONSULTATION_SOURCES, formData);
}

// MVP-001 S10: the client's Message and document actions hand the submitted
// form (the Consultation or document id, the Message text or the file) and
// this request's trusted ports to the communication use case, which
// re-establishes the verified client on the server, checks the environment
// binding and lets the database decide: the client's own Consultation, the
// recipient (the attorney, never chosen here), whether communication is still
// open, the grant and every refusal. A file is received and checked on the
// server first (size, type from its bytes, digest); no file name is kept. A
// download link travels only in that action's answer and is never stored or
// logged. After a change the page is refreshed so the thread and the list
// show it.

function refreshed(
  formData: FormData,
  state: CommunicationActionState,
): CommunicationActionState {
  const consultation = formData.get("consultation");
  if (
    state.status === "outcome" &&
    typeof consultation === "string" &&
    /^[0-9a-f-]{36}$/.test(consultation)
  ) {
    revalidatePath(`/client/consultations/${consultation}`);
  }
  return state;
}

export async function sendMessageAction(
  _previous: CommunicationActionState,
  formData: FormData,
): Promise<CommunicationActionState> {
  return refreshed(
    formData,
    await sendClientMessage(CLIENT_COMMUNICATION_SOURCES, formData),
  );
}

export async function uploadDocumentAction(
  _previous: CommunicationActionState,
  formData: FormData,
): Promise<CommunicationActionState> {
  return refreshed(
    formData,
    await uploadClientDocument(CLIENT_COMMUNICATION_SOURCES, formData),
  );
}

export async function revokeDocumentAction(
  _previous: CommunicationActionState,
  formData: FormData,
): Promise<CommunicationActionState> {
  return refreshed(
    formData,
    await revokeClientDocument(CLIENT_COMMUNICATION_SOURCES, formData),
  );
}

// MVP-001 S10 (PS-A5): a new version of one of the client's own documents.
export async function replaceDocumentAction(
  _previous: CommunicationActionState,
  formData: FormData,
): Promise<CommunicationActionState> {
  return refreshed(
    formData,
    await replaceClientDocument(CLIENT_COMMUNICATION_SOURCES, formData),
  );
}

export async function openDocumentAction(
  _previous: CommunicationActionState,
  formData: FormData,
): Promise<CommunicationActionState> {
  return openClientDocument(CLIENT_COMMUNICATION_SOURCES, formData);
}

// DEV-001 release 6 staging fixes (P2): the reference model's join. The
// database first records the client's presence and decides (consultation_join:
// the window, the first-join cutoff, the start when both are here); only when
// it answers that the client may be in the room does the media access follow,
// exactly as for the legacy join.
export async function joinReferenceConsultationAction(
  _previous: JoinActionState,
  formData: FormData,
): Promise<JoinActionState> {
  return joinReferenceConsultation(CLIENT_TIMING_SOURCES, formData, (form) =>
    joinClientConsultation(CLIENT_CONSULTATION_SOURCES, form),
  );
}

// DEV-001 release 6 staging fixes (P2): the client's presence while in the
// room; "changed" when the server answered that something changed (the page
// then refreshes once).
export async function clientPresenceTickAction(
  consultationId: string,
  knownProposal: string | null,
  knownStarted: boolean,
): Promise<PresenceTickState> {
  return presenceTick(
    CLIENT_TIMING_SOURCES,
    consultationId,
    knownProposal,
    knownStarted,
  );
}

// DEV-001 release 6 staging fixes (P2): the client's reference-model
// commands (the absence report, the late start, stopping waiting, the
// recovery choice, the End and the end-by-agreement proposal). The form names
// the command (one of the client's own) and the Consultation or proposal; the
// database decides everything. The page is refreshed after an outcome; a
// call that failed is logged by the timing adapter (its operation and failure
// class only).
export async function clientTimingAction(
  _previous: TimingActionState,
  formData: FormData,
): Promise<TimingActionState> {
  const state = await runTimingForm(
    CLIENT_TIMING_SOURCES,
    CLIENT_TIMING_COMMANDS,
    formData,
  );
  const consultation = formData.get("consultation");
  if (state.status === "outcome") {
    if (
      typeof consultation === "string" &&
      /^[0-9a-f-]{36}$/.test(consultation)
    ) {
      revalidatePath(`/client/consultations/${consultation}`);
    }
    revalidatePath("/client/consultations");
  }
  return state;
}
// DEV-001 release 6 staging fixes (P3): the client's time change request and
// its one-tap withdrawal (AMB-R7). Each hands the submitted form (the
// Consultation id and the chosen start as a UTC minute, or the time change
// id) and this request's trusted ports to the time-change use case, which
// re-establishes the verified client, checks the environment binding and
// calls one database function; the database decides everything (the
// client's own Consultation, every refusal in order, the deadline, the hold
// on the new time; the withdrawal leaves the Booking and the payment
// untouched). A requested change answers the Consultation page to open; a
// time no longer available answers the picker again. The pages are
// refreshed after an answer; one not completed is logged with its fixed
// outcome only.
function refreshedTimeChange(
  formData: FormData,
  state: TimeChangeActionState,
): TimeChangeActionState {
  const consultation = formData.get("consultation");
  if (
    state.status === "outcome" &&
    typeof consultation === "string" &&
    /^[0-9a-f-]{36}$/.test(consultation)
  ) {
    revalidatePath(`/client/consultations/${consultation}`);
    revalidatePath("/client/consultations");
  }
  return state;
}

export async function requestTimeChangeAction(
  _previous: TimeChangeActionState,
  formData: FormData,
): Promise<TimeChangeActionState> {
  const state = await runTimeChangeCommand(
    CLIENT_TIME_CHANGE_SOURCES,
    "request",
    formData,
    requestDestinationOf,
  );
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "consultation.action_not_completed", {
      operation: "requestTimeChange",
      outcome: state.status,
    });
  }
  return refreshedTimeChange(formData, state);
}

export async function withdrawTimeChangeAction(
  _previous: TimeChangeActionState,
  formData: FormData,
): Promise<TimeChangeActionState> {
  const state = await runTimeChangeCommand(
    CLIENT_TIME_CHANGE_SOURCES,
    "withdraw",
    formData,
  );
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "consultation.action_not_completed", {
      operation: "withdrawTimeChange",
      outcome: state.status,
    });
  }
  return refreshedTimeChange(formData, state);
}

// MVP-001 S11: the client cancels one of their own Consultations before it
// starts. The form names only the Consultation; the use case re-establishes
// the verified client, checks the environment binding and lets the database
// decide (the client's own Consultation, its state, the Booking, the room,
// the attorney's notification and, with a live payment, one review item for
// a person; no money is moved). The page and the list are refreshed after a
// cancellation. A cancellation not completed is logged with its fixed outcome
// only.
export async function cancelConsultationAction(
  _previous: CancelActionState,
  formData: FormData,
): Promise<CancelActionState> {
  const state = await cancelClientConsultation(
    CLIENT_OUTCOME_SOURCES,
    formData,
  );
  if (state.status === "unavailable" || state.status === "unconfirmed") {
    await logRequestEvent("warn", "consultation.action_not_completed", {
      operation: "cancelConsultation",
      outcome: state.status,
    });
  }
  const consultation = formData.get("consultation");
  if (
    state.status === "outcome" &&
    typeof consultation === "string" &&
    /^[0-9a-f-]{36}$/.test(consultation)
  ) {
    revalidatePath(`/client/consultations/${consultation}`);
    revalidatePath("/client/consultations");
  }
  return state;
}
