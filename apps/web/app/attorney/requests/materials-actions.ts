"use server";

// The attorney's access to a client's booking materials (DEV-001): recording
// the attestation the platform requires and opening one material (the voice
// memo or a document) of the attorney's own accepted Request.
//
// Each action first asks the step-up gate; a session that is not stepped up
// gets one fixed refusal and nothing is handed to the use case. The database
// decides again (the attorney's own accepted Request, the platform's
// disclosure switch, the attestation in force) and audits every access.
// Next.js accepts these only as POST requests and applies its Server Action
// origin checks.

import { revalidatePath } from "next/cache";

import {
  attestRequestMaterials,
  attorneyMaterialAccess,
  type AttestActionState,
  type MaterialAccessState,
} from "../../../src/application/request-materials.ts";
import { ATTORNEY_MATERIAL_SOURCES } from "../../../src/infrastructure/workspaces/request-materials-adapter.ts";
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

async function attestedAndRefreshed(
  formData: FormData,
): Promise<AttestActionState> {
  const state = await attestRequestMaterials(
    ATTORNEY_MATERIAL_SOURCES,
    formData,
  );
  const request = formData.get("request");
  if (
    state.status === "attested" &&
    typeof request === "string" &&
    /^[0-9a-f-]{36}$/.test(request)
  ) {
    revalidatePath(`/attorney/requests/${request}`);
  }
  return state;
}

export async function attestMaterialsAction(
  _previous: AttestActionState | Refusal,
  formData: FormData,
): Promise<AttestActionState | Refusal> {
  return gated(() => attestedAndRefreshed(formData));
}

export async function openMaterialAction(
  _previous: MaterialAccessState | Refusal,
  formData: FormData,
): Promise<MaterialAccessState | Refusal> {
  return gated(() =>
    attorneyMaterialAccess(ATTORNEY_MATERIAL_SOURCES, formData),
  );
}
