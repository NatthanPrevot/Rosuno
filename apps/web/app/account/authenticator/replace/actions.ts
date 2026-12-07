"use server";

// The replacement authenticator link's server actions (DEV-001 release 6,
// pass 18g; owner decision #55).
//
// Each hands the submitted form (the link's token, and the code) and this
// request's trusted ports to the application boundary
// (authenticator-replacement.ts), which re-establishes the attorney and asks
// the database for the caller's own account only. Next.js accepts these
// only as POST requests with its Server Action origin checks. The previous
// state is never read, and nothing here is logged.

import {
  beginReplacement,
  confirmReplacement,
  finishReplacement,
  type ReplacementCodeState,
  type ReplacementStartState,
} from "../../../../src/application/authenticator-replacement.ts";
import { REPLACEMENT_SOURCES } from "../../../../src/infrastructure/identity/authenticator-provider.ts";

export async function beginReplacementAction(
  _previous: ReplacementStartState,
  formData: FormData,
): Promise<ReplacementStartState> {
  return beginReplacement(REPLACEMENT_SOURCES, formData);
}

export async function confirmReplacementAction(
  _previous: ReplacementCodeState,
  formData: FormData,
): Promise<ReplacementCodeState> {
  return confirmReplacement(REPLACEMENT_SOURCES, formData);
}

export async function finishReplacementAction(
  _previous: ReplacementCodeState,
  formData: FormData,
): Promise<ReplacementCodeState> {
  return finishReplacement(REPLACEMENT_SOURCES, formData);
}
