"use server";

// Staff verification server actions (P3-003).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the reviewer's fresh Staff
// identity and exact verification scope on the server before anything is
// written, and decides a fixed outcome. Next.js accepts these only as POST
// requests and applies its Server Action origin checks. The previous state
// comes back from the browser and is never read. After a recorded change the
// review pages are read afresh. MVP-001 S2: each action first asks the
// step-up gate; a session that is not stepped up gets one fixed refusal, and
// nothing is handed to the use case. MVP-001 S3: a finding may carry a source
// document, and opening an uploaded document asks the server for a
// short-lived download link to that one document after the database
// authorized the reviewer; a refused or failed opening writes one log line
// naming only the action and its fixed outcome. DEV-001 pass 5 (Feature 4):
// and the publication or rejection of an attorney's pending profile photo
// (the database decides again: the global verification grant, never the
// reviewer's own profile, at the digest the reviewer saw).

import { revalidatePath } from "next/cache";

import { decideAttorneyPhoto } from "../../../src/application/attorney-photo.ts";
import {
  changeProfileStage,
  openVerificationArtifact,
  recordDisciplineFinding,
  recordEligibilityDetermination,
  recordSourceUnavailable,
  recordVerificationEvidence,
  recordVerificationFinding,
  requestApplicantInformation,
  type ArtifactAccessState,
  type StaffActionState,
} from "../../../src/application/staff-verification.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { STAFF_VERIFICATION_SOURCES } from "../../../src/infrastructure/staff/staff-verification-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

async function gated<State extends StaffActionState | ArtifactAccessState>(
  operation: () => Promise<State>,
): Promise<State | NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "recorded") {
    revalidatePath("/staff/verification");
    revalidatePath("/staff/verification/[attorney]", "page");
  }
  return state;
}

export async function recordFinding(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    recordVerificationFinding(STAFF_VERIFICATION_SOURCES, formData),
  );
}

export async function recordUnavailableSource(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    recordSourceUnavailable(STAFF_VERIFICATION_SOURCES, formData),
  );
}

// DEV-001 release 4 (pass 15a): the review's one evidence form (a finding
// or a source that could not be consulted) and the prepared information
// request, each mapped by its use case onto the existing change, which then
// decides exactly as before.
export async function recordEvidence(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    recordVerificationEvidence(STAFF_VERIFICATION_SOURCES, formData),
  );
}

export async function requestInformation(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    requestApplicantInformation(STAFF_VERIFICATION_SOURCES, formData),
  );
}

export async function recordDiscipline(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    recordDisciplineFinding(STAFF_VERIFICATION_SOURCES, formData),
  );
}

export async function changeStage(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() => changeProfileStage(STAFF_VERIFICATION_SOURCES, formData));
}

export async function recordDetermination(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() =>
    recordEligibilityDetermination(STAFF_VERIFICATION_SOURCES, formData),
  );
}

export async function decidePhoto(
  _previous: StaffActionState,
  formData: FormData,
): Promise<StaffActionState> {
  return gated(() => decideAttorneyPhoto(ATTORNEY_PHOTO_SOURCES, formData));
}

// MVP-001 S3: an opening that did not complete writes one warning line, and
// a refused one an information line, each naming only the outcome.
async function observedArtifact(formData: FormData) {
  const state = await openVerificationArtifact(
    STAFF_VERIFICATION_SOURCES,
    formData,
  );
  if (state.status === "unavailable") {
    await logRequestEvent("warn", "protected_resource.not_completed", {
      operation: "openVerificationArtifact",
      outcome: state.status,
    });
  } else if (state.status !== "ready") {
    await logRequestEvent("info", "protected_resource.refused", {
      operation: "openVerificationArtifact",
      outcome: state.status,
    });
  }
  return state;
}

export async function openArtifact(
  _previous: ArtifactAccessState,
  formData: FormData,
): Promise<ArtifactAccessState> {
  return gated(() => observedArtifact(formData));
}
