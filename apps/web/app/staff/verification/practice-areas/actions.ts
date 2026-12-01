"use server";

// Staff practice-area review server actions (DEV-001 pass 5).
//
// The action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the staff member's
// identity on the server; the database decides the scope and the decision
// for the session's own identity. Next.js accepts it only as a POST request
// with its Server Action origin checks. The action first asks the step-up
// gate. The previous state comes back from the browser and is never read.
// DEV-001 pass 16b: a decision taken in the application record panel (the
// same action) refreshes the review queue's record too.

import { revalidatePath } from "next/cache";

import {
  openStaffPracticeAreaDocument,
  reviewPracticeArea,
  type StaffPracticeAreaActionState,
} from "../../../../src/application/staff-practice-areas.ts";
import { STAFF_PRACTICE_AREA_SOURCES } from "../../../../src/infrastructure/staff/staff-practice-area-adapter.ts";
import { stepUpRefusal } from "../../../account/gate.ts";

async function gated(
  operation: () => Promise<StaffPracticeAreaActionState>,
): Promise<StaffPracticeAreaActionState> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "outcome") {
    revalidatePath("/staff/verification/practice-areas");
    // DEV-001 pass 16b: the application record panel decides inline too.
    revalidatePath("/staff/verification");
  }
  return state;
}

export async function reviewAction(
  _previous: StaffPracticeAreaActionState,
  formData: FormData,
): Promise<StaffPracticeAreaActionState> {
  return gated(() => reviewPracticeArea(STAFF_PRACTICE_AREA_SOURCES, formData));
}

// DEV-001 pass 6: opens one supporting document of a request under review.
export async function openDocumentAction(
  _previous: StaffPracticeAreaActionState,
  formData: FormData,
): Promise<StaffPracticeAreaActionState> {
  return gated(() =>
    openStaffPracticeAreaDocument(STAFF_PRACTICE_AREA_SOURCES, formData),
  );
}
