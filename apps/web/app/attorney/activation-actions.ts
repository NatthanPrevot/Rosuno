"use server";

// The attorney's Go live and Pause (DEV-001 release 6, pass 18a; owner
// decision register row 38). The step-up gate is asked first, with no
// single-factor scope: going live or pausing needs a session verified with a
// second factor, which the database requires again
// (attorney_set_marketplace_listing). Next.js accepts this only as a POST
// with its Server Action origin checks; the previous state is never read,
// and the one form field only says which of the two the attorney chose.

import { revalidatePath } from "next/cache";

import {
  setMarketplaceListing,
  type ActivationActionState,
} from "../../src/application/marketplace-activation.ts";
import { ACTIVATION_SOURCES } from "../../src/infrastructure/professional/marketplace-activation-adapter.ts";
import { stepUpRefusal } from "../account/gate.ts";

export async function changeListing(
  _previous: ActivationActionState,
  formData: FormData,
): Promise<ActivationActionState> {
  const refusal = await stepUpRefusal("attorney");
  if (refusal !== null) {
    return refusal;
  }
  const state = await setMarketplaceListing(ACTIVATION_SOURCES, formData);
  if (state.status === "live" || state.status === "paused") {
    revalidatePath("/attorney/dashboard");
    revalidatePath("/attorney/application");
    revalidatePath("/attorney/professional");
  }
  return state;
}
