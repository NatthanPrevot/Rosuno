"use server";

// The client's own saved-attorney action (DEV-001; the bookmark on a card, on
// a profile and on the Saved attorneys page).
//
// The action hands the submitted form (the attorney, the jurisdiction and
// whether to save or remove) and this request's trusted port to the saved
// attorney use case; the database derives the client from the request's own
// session, saves only an attorney listed in the jurisdiction now, caps the
// list and audits the change. Next.js accepts these only as POST requests and
// applies its Server Action origin checks. A change refreshes the client's
// saved list.

import { revalidatePath } from "next/cache";

import {
  setSavedAttorney,
  type SavedActionState,
} from "../../../src/application/saved-attorneys.ts";
import { SAVED_ATTORNEY_SOURCES } from "../../../src/infrastructure/workspaces/saved-attorney-adapter.ts";

export async function setSavedAttorneyAction(
  formData: FormData,
): Promise<SavedActionState> {
  const form = new FormData();
  form.set("attorney", String(formData.get("attorney") ?? ""));
  form.set("jurisdiction", String(formData.get("jurisdiction") ?? ""));
  form.set("save", String(formData.get("save") ?? ""));
  const state = await setSavedAttorney(SAVED_ATTORNEY_SOURCES, form);
  if (state.status === "saved" || state.status === "removed") {
    revalidatePath("/client/saved");
    revalidatePath("/find-an-attorney");
    revalidatePath("/attorneys/[attorney]", "page");
  }
  return state;
}
