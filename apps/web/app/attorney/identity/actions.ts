"use server";

// Attorney application identity-step server actions (DEV-001).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney's identity on
// the server and decides a fixed outcome. Next.js accepts these only as POST
// requests and applies its Server Action origin checks. The previous state
// comes back from the browser and is never read. Each action first asks the
// step-up gate. Nothing the caller sends chooses an identity, attorney or
// decision.

import { revalidatePath } from "next/cache";

import {
  openIdentityDocument,
  resubmitIdentityItem,
  saveIdentityItem,
  uploadIdentityDocument,
  type IdentityActionState,
} from "../../../src/application/attorney-identity.ts";
import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";
import { IDENTITY_SOURCES } from "../../../src/infrastructure/professional/identity-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

async function gated(
  operation: () => Promise<IdentityActionState>,
): Promise<IdentityActionState> {
  const refusal = await stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE);
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "outcome") {
    revalidatePath("/attorney/professional");
    revalidatePath("/attorney/application");
  }
  return state;
}

export async function saveIdentity(
  _previous: IdentityActionState,
  formData: FormData,
): Promise<IdentityActionState> {
  return gated(() => saveIdentityItem(IDENTITY_SOURCES, formData));
}

export async function uploadIdentity(
  _previous: IdentityActionState,
  formData: FormData,
): Promise<IdentityActionState> {
  return gated(() => uploadIdentityDocument(IDENTITY_SOURCES, formData));
}

export async function resubmitIdentity(
  _previous: IdentityActionState,
  formData: FormData,
): Promise<IdentityActionState> {
  return gated(() => resubmitIdentityItem(IDENTITY_SOURCES, formData));
}

export async function openIdentity(
  _previous: IdentityActionState,
  formData: FormData,
): Promise<IdentityActionState> {
  return gated(() => openIdentityDocument(IDENTITY_SOURCES, formData));
}
