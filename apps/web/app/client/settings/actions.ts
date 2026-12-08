"use server";

// The client's own time zone actions (DEV-001 release 6 staging fixes, P4;
// the owner's decision on time zones: the browser's zone is the default and
// stays editable, the F6 pattern).
//
// Each action hands the submitted form (only the zone, and for the
// browser's default the fixed "automatic" flag) and this request's trusted
// port to the preference use case; the database derives the client from the
// request's own session, records the zone (the browser's only while none is
// recorded) and audits it. Next.js accepts these only as POST requests and
// applies its Server Action origin checks. The previous state comes back
// from the browser and is never read. A chosen zone refreshes the pages.

import { revalidatePath } from "next/cache";

import {
  chooseClientZone,
  type PreferenceActionState,
} from "../../../src/application/preferences.ts";
import { PREFERENCE_SOURCES } from "../../../src/infrastructure/workspaces/preference-adapter.ts";

export async function chooseClientZoneAction(
  _previous: PreferenceActionState,
  formData: FormData,
): Promise<PreferenceActionState> {
  const form = new FormData();
  form.set("timezone", String(formData.get("timezone") ?? ""));
  const state = await chooseClientZone(PREFERENCE_SOURCES, form);
  if (state.status === "saved") {
    revalidatePath("/client", "layout");
  }
  return state;
}

// The browser's own zone, saved once when a client with no preferred time
// zone opens their account (only if none is recorded by then; the database
// never replaces one). Nothing is revalidated.
export async function saveClientBrowserZone(
  formData: FormData,
): Promise<PreferenceActionState> {
  const form = new FormData();
  form.set("timezone", String(formData.get("timezone") ?? ""));
  form.set("automatic", "on");
  return chooseClientZone(PREFERENCE_SOURCES, form);
}
