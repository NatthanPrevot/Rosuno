"use server";

// Attorney practice-area server actions (DEV-001 pass 5).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney's identity and
// own profile on the server and decides a fixed outcome. Next.js accepts
// these only as POST requests and applies its Server Action origin checks.
// The previous state comes back from the browser and is never read. Each
// action first asks the step-up gate. Nothing the caller sends chooses an
// identity, profile, membership status or decision.

import { revalidatePath } from "next/cache";

import {
  detachPracticeAreaDocument,
  openPracticeAreaDocument,
  savePracticeAreaRequest,
  setPracticeSubcategory,
  startPracticeAreaRequest,
  startPracticeAreaRequests,
  submitPracticeAreaRequest,
  uploadPracticeAreaDocument,
  withdrawPracticeAreaRequest,
  type PracticeAreaActionState,
} from "../../../src/application/practice-areas.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";
import { stepUpRefusal } from "../../account/gate.ts";

// DEV-001 release 6 (pass 17a): a new draft's page is answered as the
// state's destination, which the form opens with the App Router (a redirect
// to it was a document load on Staging).
export type PracticeAreaActionResult = PracticeAreaActionState & {
  readonly destination?: string;
};

async function gated(
  operation: () => Promise<PracticeAreaActionState>,
): Promise<PracticeAreaActionResult> {
  // DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the own practice-area requests and their documents,
  // which a never-enrolled account may change at single-factor assurance.
  const refusal = await stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE);
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  // DEV-001 pass 6: a document upload's outcome changes the request page.
  if (state.status === "document") {
    revalidatePath("/attorney/practice-areas");
  }
  // DEV-001 release 4: several areas requested at once change both pages.
  if (state.status === "batch") {
    revalidatePath("/attorney/practice-areas");
    revalidatePath("/attorney/professional");
  }
  if (state.status === "outcome") {
    revalidatePath("/attorney/practice-areas");
    revalidatePath("/attorney/professional");
    // A new draft (only a started request is created) opens on its own
    // page.
    if (state.outcome === "created" && state.requestId !== null) {
      return Object.freeze({
        ...state,
        destination: `/attorney/practice-areas/requests/${state.requestId}`,
      });
    }
  }
  return state;
}

export async function startRequest(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() => startPracticeAreaRequest(PRACTICE_AREA_SOURCES, formData));
}

// DEV-001 release 4: the catalog picker's several practice areas, each its
// own draft (and, after approval, its own submission).
export async function startRequests(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() =>
    startPracticeAreaRequests(PRACTICE_AREA_SOURCES, formData),
  );
}

export async function saveRequest(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() => savePracticeAreaRequest(PRACTICE_AREA_SOURCES, formData));
}

export async function submitRequest(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() =>
    submitPracticeAreaRequest(PRACTICE_AREA_SOURCES, formData),
  );
}

export async function withdrawRequest(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() =>
    withdrawPracticeAreaRequest(PRACTICE_AREA_SOURCES, formData),
  );
}

export async function setSubcategory(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() => setPracticeSubcategory(PRACTICE_AREA_SOURCES, formData));
}

// DEV-001 pass 6: a request's supporting documents.
export async function uploadDocument(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() =>
    uploadPracticeAreaDocument(PRACTICE_AREA_SOURCES, formData),
  );
}

export async function detachDocument(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() =>
    detachPracticeAreaDocument(PRACTICE_AREA_SOURCES, formData),
  );
}

export async function openDocument(
  _previous: PracticeAreaActionState,
  formData: FormData,
): Promise<PracticeAreaActionResult> {
  return gated(() => openPracticeAreaDocument(PRACTICE_AREA_SOURCES, formData));
}
