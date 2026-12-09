"use server";

// Client intake server actions (P5-001).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the client's identity and
// own Client Profile on the server and decides a fixed outcome. Next.js
// accepts these only as POST requests and applies its Server Action origin
// checks. The previous state comes back from the browser and is never read.
// Nothing the browser sends chooses an identity, User, profile, state, or
// authority. After a change the pages are read afresh. An unavailable or
// unknown outcome also writes one log line naming the action and the
// outcome, with nothing the client submitted. MVP-001 S3: the voice memo
// actions receive a recording's bytes or a voice memo id; the server decides
// everything else, and a refused or failed upload changes nothing. MVP-001
// S3 part 2: the suggestion request receives only the Intake id and the
// revision the page showed (the production AI provider is unavailable while
// gate D-4 is open, and the client continues without it); a decision names a
// suggestion the page showed; a change request names one of the fixed
// post-submission changes, which the database answers as not yet available.

import { revalidatePath } from "next/cache";

import {
  requestIntakeSuggestions,
  type SuggestionActionState,
} from "../../src/application/ai-suggestion.ts";
import {
  closeIntake,
  decideSuggestion,
  requestIntakeChange,
  saveIntakeRevision,
  startIntake,
  submitIntake,
  type ClientIntakeActionState,
} from "../../src/application/client-intake.ts";
import { isUuid } from "../../src/application/professional-records.ts";
import {
  intakeChoiceOfForm,
  intakeContinuationOfForm,
  intakeContinuationQuery,
} from "../../src/application/sign-in-continuation.ts";
import {
  uploadVoiceMemo,
  voiceMemoPlayback,
  type VoiceMemoActionState,
  type VoiceMemoPlaybackState,
} from "../../src/application/voice-memo.ts";
import { CLIENT_INTAKE_SOURCES } from "../../src/infrastructure/client/client-intake-adapter.ts";
import { INTAKE_SUGGESTION_SOURCES } from "../../src/infrastructure/client/intake-suggestion-adapter.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { VOICE_MEMO_SOURCES } from "../../src/infrastructure/resources/protected-resource-adapter.ts";

// MVP-001 S3 part 2: a decision, and any refusal that may follow an expiry
// the database has just recorded, also refresh the pages.
const CHANGED = new Set<ClientIntakeActionState["status"]>([
  "saved",
  "submitted",
  "closed",
  "suggestion-confirmed",
  "suggestion-rejected",
  "expired",
  "not-editable",
]);

const NOT_COMPLETED = new Set<ClientIntakeActionState["status"]>([
  "unavailable",
  "outcome-unknown",
]);

async function observed(
  operation: string,
  state: ClientIntakeActionState,
): Promise<ClientIntakeActionState> {
  if (NOT_COMPLETED.has(state.status)) {
    await logRequestEvent("warn", "client_intake.action_not_completed", {
      operation,
      outcome: state.status,
    });
  }
  return state;
}

function refreshed(
  formData: FormData,
  state: ClientIntakeActionState,
): ClientIntakeActionState {
  if (CHANGED.has(state.status)) {
    revalidatePath("/client");
    const intake = formData.get("intake");
    if (isUuid(intake)) {
      revalidatePath(`/client/intakes/${intake}`);
    }
  }
  return state;
}

// DEV-001 (journey fixes): a start opened for an attorney selection returns
// to the new Intake with that selection's continuation, rebuilt from the
// checked values (nothing submitted is echoed); without one the redirect is
// unchanged.
// DEV-001 release 6 (pass 17a): the new Intake's page is answered as the
// state's destination, which the form opens with the App Router (a redirect
// here was a document load on Staging); it is built here exactly as the
// redirect's was.
export type StartIntakeActionState = ClientIntakeActionState & {
  readonly destination?: string;
};

export async function startIntakeAction(
  _previous: StartIntakeActionState,
  formData: FormData,
): Promise<StartIntakeActionState> {
  const state = await observed(
    "startIntake",
    await startIntake(CLIENT_INTAKE_SOURCES),
  );
  if (state.status === "created") {
    revalidatePath("/client");
    // DEV-001 release 6 (pass 17b2): and the booking panel's exact choice
    // (checked again; a malformed one is no continuation).
    const continuation = intakeContinuationOfForm(formData);
    const choice = intakeChoiceOfForm(formData);
    return Object.freeze({
      ...state,
      destination:
        continuation === null || choice === null
          ? `/client/intakes/${state.intakeId}`
          : `/client/intakes/${state.intakeId}?${intakeContinuationQuery(continuation, choice)}`,
    });
  }
  return state;
}

export async function saveIntakeAction(
  _previous: ClientIntakeActionState,
  formData: FormData,
): Promise<ClientIntakeActionState> {
  return refreshed(
    formData,
    await observed(
      "saveIntakeRevision",
      await saveIntakeRevision(CLIENT_INTAKE_SOURCES, formData),
    ),
  );
}

export async function submitIntakeAction(
  _previous: ClientIntakeActionState,
  formData: FormData,
): Promise<ClientIntakeActionState> {
  return refreshed(
    formData,
    await observed(
      "submitIntake",
      await submitIntake(CLIENT_INTAKE_SOURCES, formData),
    ),
  );
}

export async function closeIntakeAction(
  _previous: ClientIntakeActionState,
  formData: FormData,
): Promise<ClientIntakeActionState> {
  return refreshed(
    formData,
    await observed(
      "closeIntake",
      await closeIntake(CLIENT_INTAKE_SOURCES, formData),
    ),
  );
}

// MVP-001 S3: an upload or playback that did not complete writes one warning
// line, and a refused one an information line, each naming only the action
// and the fixed outcome.
const VOICE_MEMO_NOT_COMPLETED = new Set<string>([
  "unavailable",
  "outcome-unknown",
  "not-configured",
]);
const VOICE_MEMO_DONE = new Set<string>(["idle", "saved", "ready"]);

async function observedVoiceMemo(
  operation: string,
  status: string,
): Promise<void> {
  if (VOICE_MEMO_NOT_COMPLETED.has(status)) {
    await logRequestEvent("warn", "client_intake.action_not_completed", {
      operation,
      outcome: status,
    });
  } else if (!VOICE_MEMO_DONE.has(status)) {
    await logRequestEvent("info", "protected_resource.refused", {
      operation,
      outcome: status,
    });
  }
}

export async function uploadVoiceMemoAction(
  _previous: VoiceMemoActionState,
  formData: FormData,
): Promise<VoiceMemoActionState> {
  const state = await uploadVoiceMemo(VOICE_MEMO_SOURCES, formData);
  await observedVoiceMemo("uploadVoiceMemo", state.status);
  if (state.status === "saved") {
    const intake = formData.get("intake");
    if (isUuid(intake)) {
      revalidatePath(`/client/intakes/${intake}`);
    }
    // DEV-001: a memo recorded in a request's review also refreshes the review.
    if (formData.get("surface") === "request") {
      revalidatePath("/client/requests/new");
    }
  }
  return state;
}

export async function playVoiceMemoAction(
  _previous: VoiceMemoPlaybackState,
  formData: FormData,
): Promise<VoiceMemoPlaybackState> {
  const state = await voiceMemoPlayback(VOICE_MEMO_SOURCES, formData);
  await observedVoiceMemo("playVoiceMemo", state.status);
  return state;
}

// MVP-001 S3 part 2: a suggestion request that did not complete writes one
// warning line, and an unavailable provider one information line, each
// naming only the action and the fixed outcome.
export async function requestSuggestionsAction(
  _previous: SuggestionActionState,
  formData: FormData,
): Promise<SuggestionActionState> {
  const state = await requestIntakeSuggestions(
    INTAKE_SUGGESTION_SOURCES,
    formData,
  );
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "client_intake.action_not_completed", {
      operation: "requestIntakeSuggestions",
      outcome: state.status,
    });
  } else if (state.status === "ai-unavailable") {
    await logRequestEvent("info", "ai_suggestion.unavailable", {
      operation: "requestIntakeSuggestions",
      outcome: state.status,
    });
  }
  if (state.status === "suggested") {
    const intake = formData.get("intake");
    if (isUuid(intake)) {
      revalidatePath(`/client/intakes/${intake}`);
    }
  }
  return state;
}

export async function decideSuggestionAction(
  _previous: ClientIntakeActionState,
  formData: FormData,
): Promise<ClientIntakeActionState> {
  return refreshed(
    formData,
    await observed(
      "decideSuggestion",
      await decideSuggestion(CLIENT_INTAKE_SOURCES, formData),
    ),
  );
}

export async function requestIntakeChangeAction(
  _previous: ClientIntakeActionState,
  formData: FormData,
): Promise<ClientIntakeActionState> {
  return refreshed(
    formData,
    await observed(
      "requestIntakeChange",
      await requestIntakeChange(CLIENT_INTAKE_SOURCES, formData),
    ),
  );
}
