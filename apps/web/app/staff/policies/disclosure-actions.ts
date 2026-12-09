"use server";

// The platform switch for attorney access to a client's booking materials
// (DEV-001). The action first asks the step-up gate; the database decides
// again (the policy configuration capability, aal2) and audits the change.
// Next.js accepts these only as POST requests and applies its Server Action
// origin checks.

import { revalidatePath } from "next/cache";

import {
  setDocumentPolicy,
  setMaterialDisclosure,
  type DisclosureActionState,
  type DocumentPolicyActionState,
} from "../../../src/application/request-materials.ts";
import { STAFF_MATERIAL_SOURCES } from "../../../src/infrastructure/workspaces/request-materials-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>;

async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
): Promise<State | Refusal> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  return state;
}

async function changedAndRefreshed(
  formData: FormData,
): Promise<DisclosureActionState> {
  const state = await setMaterialDisclosure(STAFF_MATERIAL_SOURCES, formData);
  if (state.status === "applied" || state.status === "unchanged") {
    revalidatePath("/staff/policies");
  }
  return state;
}

export async function setMaterialDisclosureAction(
  _previous: DisclosureActionState | Refusal,
  formData: FormData,
): Promise<DisclosureActionState | Refusal> {
  return gated(() => changedAndRefreshed(formData));
}

async function policyChangedAndRefreshed(
  formData: FormData,
): Promise<DocumentPolicyActionState> {
  const state = await setDocumentPolicy(STAFF_MATERIAL_SOURCES, formData);
  if (state.status === "applied" || state.status === "unchanged") {
    revalidatePath("/staff/policies");
  }
  return state;
}

export async function setDocumentPolicyAction(
  _previous: DocumentPolicyActionState | Refusal,
  formData: FormData,
): Promise<DocumentPolicyActionState | Refusal> {
  return gated(() => policyChangedAndRefreshed(formData));
}
