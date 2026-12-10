"use server";

// Staff identity-step server actions (DEV-001).
//
// Each action first asks the staff step-up gate, then hands the form and this
// request's trusted ports to the application boundary, which reads the
// answers strictly; the database decides scope, outcome and audit from the
// request's own session. Next.js accepts these only as POST requests and
// applies its Server Action origin checks. The previous state comes back
// from the browser and is never read.

import { revalidatePath } from "next/cache";

import {
  decideIdentityItem,
  openStaffIdentityDocument,
  saveIdentityConfig,
  type StaffIdentityState,
} from "../../../src/application/staff-identity.ts";
import { STAFF_IDENTITY_SOURCES } from "../../../src/infrastructure/staff/staff-identity-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

async function gated(
  operation: () => Promise<StaffIdentityState>,
): Promise<StaffIdentityState> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "done") {
    revalidatePath("/staff/jurisdictions/[jurisdiction]", "page");
    revalidatePath("/staff/verification/[attorney]", "page");
    revalidatePath("/staff/verification");
  }
  return state;
}

export async function saveIdentitySetting(
  _previous: StaffIdentityState,
  formData: FormData,
): Promise<StaffIdentityState> {
  return gated(() => saveIdentityConfig(STAFF_IDENTITY_SOURCES, formData));
}

export async function decideIdentity(
  _previous: StaffIdentityState,
  formData: FormData,
): Promise<StaffIdentityState> {
  return gated(() => decideIdentityItem(STAFF_IDENTITY_SOURCES, formData));
}

export async function openIdentityFile(
  _previous: StaffIdentityState,
  formData: FormData,
): Promise<StaffIdentityState> {
  return gated(() =>
    openStaffIdentityDocument(STAFF_IDENTITY_SOURCES, formData),
  );
}
