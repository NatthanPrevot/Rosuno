"use server";

// The attorney's report of one of their own published reviews (DEV-001).
//
// The action first asks the step-up gate; a session that is not stepped up
// gets one fixed refusal and nothing is handed to the use case. The database
// decides again (the attorney's own published review, one report each) and
// audits the report. Next.js accepts this only as a POST request and applies
// its Server Action origin checks.

import { revalidatePath } from "next/cache";

import {
  reportReview,
  type ReportActionState,
} from "../../../src/application/review-reports.ts";
import { ATTORNEY_REPORT_SOURCES } from "../../../src/infrastructure/consultations/review-reports-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>;

async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
): Promise<State | Refusal> {
  const refusal = await stepUpRefusal("attorney");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  return state;
}

async function reportedAndRefreshed(
  formData: FormData,
): Promise<ReportActionState> {
  const state = await reportReview(ATTORNEY_REPORT_SOURCES, formData);
  if (state.status === "reported") {
    revalidatePath("/attorney/reviews");
  }
  return state;
}

export async function reportReviewAction(
  _previous: ReportActionState | Refusal,
  formData: FormData,
): Promise<ReportActionState | Refusal> {
  return gated(() => reportedAndRefreshed(formData));
}
