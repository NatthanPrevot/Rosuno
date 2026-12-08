"use server";

// Consultation operations server actions (MVP-001 S11; MBS section 16; TA
// sections 18, 41 and 48; PM rows 14 to 18 and 20).
//
// Each action first asks the step-up gate (MVP-001 S2); a session that is not
// stepped up gets one fixed refusal and nothing is handed to the use case.
// Otherwise it hands the submitted form and this request's trusted ports to
// the use case, which re-establishes the caller's fresh staff identity and
// the capability before anything is sent; the database decides again on
// every call (manage_consultation_operations for the Consultation's
// jurisdiction, the window rule, the attendance evidence and every
// consequence) and audits every change. Next.js accepts these only as POST
// requests and applies its Server Action origin checks. The previous state
// comes back from the browser and is never read. Submitted ids only name the
// Consultation or review item a change concerns. An outcome that is
// unavailable or unconfirmed also writes one log line naming the action and
// the outcome, with nothing the caller submitted.

import { revalidatePath } from "next/cache";

import {
  assignFamilyException,
  recordConsultationOutcome,
  resolveFamilyException,
  type RecordActionState,
  type ReviewItemActionState,
} from "../../../src/application/consultation-outcomes.ts";
import {
  revealEndReasonNote,
  type EndNoteState,
} from "../../../src/application/consultation-timing.ts";
import { OPERATIONS_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { STAFF_TIMING_SOURCES } from "../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { stepUpRefusal } from "../../account/gate.ts";

// After a change the page is refreshed. DEV-001 release 6 staging fixes
// (r6fix-2): also after a change that removes the item from its own list (a
// resolution, a release), which was left in place, still open, until the
// next load; its form, gone with the item, announces the change to the
// page's "Recorded" notice first.
async function gated<
  State extends RecordActionState | ReviewItemActionState | EndNoteState,
>(operation: () => Promise<State>) {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "unavailable" || state.status === "unconfirmed") {
    await logRequestEvent(
      "warn",
      "consultation_operations.action_not_completed",
      {
        outcome: state.status,
      },
    );
  }
  if (state.status === "outcome") {
    revalidatePath("/staff/consultations", "layout");
  }
  return state;
}

export async function recordOutcomeAction(
  _previous: RecordActionState,
  formData: FormData,
): Promise<RecordActionState> {
  return gated(() => recordConsultationOutcome(OPERATIONS_SOURCES, formData));
}

export async function assignOperationsItemAction(
  _previous: ReviewItemActionState,
  formData: FormData,
): Promise<ReviewItemActionState> {
  return gated(() =>
    assignFamilyException(OPERATIONS_SOURCES, "operations", formData),
  );
}

// The resolution of one review item of the family (it leaves the open list).
const resolveItem = (formData: FormData) =>
  resolveFamilyException(OPERATIONS_SOURCES, "operations", formData);

export async function resolveOperationsItemAction(
  _previous: ReviewItemActionState,
  formData: FormData,
): Promise<ReviewItemActionState> {
  return gated(() => resolveItem(formData));
}

// DEV-001 release 6 staging fixes (P2): the attorney's "Other" description of
// an early end, shown to staff only on request; the database checks the
// capability and records the view in the audit log before answering.
export async function revealEndNoteAction(
  _previous: EndNoteState,
  formData: FormData,
): Promise<EndNoteState> {
  return gated(() => revealEndReasonNote(STAFF_TIMING_SOURCES, formData));
}
