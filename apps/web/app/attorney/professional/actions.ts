"use server";

// Attorney professional setup server actions (P3-003).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney's identity and
// own profile on the server and decides a fixed outcome. Next.js accepts
// these only as POST requests and applies its Server Action origin checks.
// The previous state comes back from the browser and is never read. Nothing
// the caller sends chooses an identity, User, profile, stage, verification
// status, or decision. After a saved change the page is read afresh.
// MVP-001 S2: each action first asks the step-up gate; a session that is not
// stepped up gets one fixed refusal, and nothing is handed to the use case.
// DEV-001 pass 5 (Feature 4): and the profile photo's upload and removal,
// through the photo use cases (the database decides again for the session's
// own profile). DEV-001 release 5: and the correction of a flagged claim
// (withdraw it, or replace it with a corrected claim), which the database
// decides again for the session's own applicant-stage profile.

import { revalidatePath } from "next/cache";

import {
  removeAttorneyPhoto,
  uploadAttorneyPhoto,
  type AttorneyPhotoActionState,
} from "../../../src/application/attorney-photo.ts";

import {
  correctFlaggedClaim,
  saveInsuranceClaim,
  saveLicenseClaim,
  saveProfileDetails,
  submitApplicationForReview,
  type ProfessionalActionState,
} from "../../../src/application/attorney-professional.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";
import { stepUpRefusal } from "../../account/gate.ts";

async function gated<
  State extends ProfessionalActionState | AttorneyPhotoActionState,
>(
  operation: () => Promise<State>,
): Promise<State | NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>> {
  // DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the application and account preparation,
  // which a never-enrolled account may change at single-factor assurance.
  const refusal = await stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE);
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "saved") {
    revalidatePath("/attorney/professional");
    revalidatePath("/attorney");
    // DEV-001 release 5: an approved attorney adds claims from Compliance.
    revalidatePath("/attorney/compliance");
  }
  return state;
}

export async function saveDetails(
  _previous: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  return gated(() =>
    saveProfileDetails(ATTORNEY_PROFESSIONAL_SOURCES, formData),
  );
}

export async function saveLicense(
  _previous: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  return gated(() => saveLicenseClaim(ATTORNEY_PROFESSIONAL_SOURCES, formData));
}

export async function saveInsurance(
  _previous: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  return gated(() =>
    saveInsuranceClaim(ATTORNEY_PROFESSIONAL_SOURCES, formData),
  );
}

export async function correctClaim(
  _previous: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  return gated(() =>
    correctFlaggedClaim(ATTORNEY_PROFESSIONAL_SOURCES, formData),
  );
}

export async function submitForReview(
  _previous: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  return gated(() =>
    submitApplicationForReview(ATTORNEY_PROFESSIONAL_SOURCES, formData),
  );
}

export async function uploadPhoto(
  _previous: AttorneyPhotoActionState,
  formData: FormData,
): Promise<AttorneyPhotoActionState> {
  return gated(() => uploadAttorneyPhoto(ATTORNEY_PHOTO_SOURCES, formData));
}

export async function removePhoto(
  _previous: AttorneyPhotoActionState,
  formData: FormData,
): Promise<AttorneyPhotoActionState> {
  return gated(() => removeAttorneyPhoto(ATTORNEY_PHOTO_SOURCES, formData));
}
