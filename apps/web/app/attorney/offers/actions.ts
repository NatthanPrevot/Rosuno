"use server";

// Attorney consultation offer server actions (MVP-001 S6; PS-A3 section 4).
//
// Each action first asks the step-up gate (MVP-001 S2); a session that is not
// stepped up gets one fixed refusal and nothing is handed to the use case.
// Otherwise it hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney principal on
// the server, checks the environment binding and calls one database function
// through the request's own session; the database decides again. Next.js
// accepts these only as POST requests and applies its Server Action origin
// checks. The previous state comes back from the browser and is never read.
// Nothing the caller sends chooses an identity or a profile: a submitted id
// only names which of the attorney's own offers a withdrawal concerns, and
// the type, length, currency and price are the attorney's own entries, which
// the database checks against the platform's options.

import { revalidatePath } from "next/cache";

import {
  publishConsultationOfferings,
  setConsultationOffer,
  withdrawConsultationOffer,
  type OfferActionState,
} from "../../../src/application/consultation-offers.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>;

async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
): Promise<State | Refusal> {
  // DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the account preparation (fees),
  // which a never-enrolled account may change at single-factor assurance.
  const refusal = await stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE);
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "outcome") {
    revalidatePath("/attorney/offers");
  }
  return state;
}

export async function setOfferAction(
  _previous: OfferActionState,
  formData: FormData,
): Promise<OfferActionState> {
  return gated(() => setConsultationOffer(OFFER_SOURCES, formData));
}

export async function withdrawOfferAction(
  _previous: OfferActionState,
  formData: FormData,
): Promise<OfferActionState> {
  return gated(() => withdrawConsultationOffer(OFFER_SOURCES, formData));
}

// DEV-001 release 4 (pass 14b; Attorney.dc.html Offerings & fees): the
// design's one "Publish changes": the lengths, fees and consultation types
// as one plan of the existing set and withdraw writes, each decided again by
// the database.
export async function publishOfferings(
  _previous: OfferActionState,
  formData: FormData,
): Promise<OfferActionState> {
  return gated(() => publishConsultationOfferings(OFFER_SOURCES, formData));
}
