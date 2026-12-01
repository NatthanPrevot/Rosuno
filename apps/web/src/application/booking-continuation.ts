// The booking continuation after a confirmed sign-in (DEV-001 release 5,
// pass 16e; hosted E2E D4: the continuation took an extra hop).
//
// A visitor who chose an attorney and a consultation, then signed in, used
// to land on the selection page and choose their legal matter again. When
// the legal matter is unambiguous, the sign-in now goes straight on to the
// request review instead:
// - only after a confirmed sign-in (the sign-in action calls this once the
//   provider accepted the password, so the visitor's own credentialed POST,
//   never a page load, records the selection), and only for the canonical
//   selection path the continuation module rebuilt from its checked values
//   (signInDestinationOf), which already names how soon (Talk Now or a
//   scheduled time);
// - the selection page's own use case decides everything first, as when the
//   page is opened (resolveSelection: the verified client, the attorney
//   still listed there, the client's own open legal matters); only a client
//   with exactly one open legal matter, and no older page of them, goes on;
// - the selection is then recorded exactly as the selection form would post
//   it (createReferral: every field checked once, the client's own legal
//   matter, the environment binding, and the database deciding afresh), and
//   only a recorded selection leads to its review, with the booking panel's
//   checked choice, as the form's own next step builds it.
// Anything else (no selection continuation, no path, no legal matter or
// several, a refusal, a selection not recorded) keeps the destination the
// sign-in already had: the selection page, which shows the choice as
// before. Nothing the browser sends is echoed: the review address is built
// from the database's referral id (a checked uuid) and the checked choice.
// It never throws.

import { requestReviewPathFor } from "./consultation-request.ts";
import {
  bookingChoiceOf,
  createReferral,
  resolveSelection,
  selectionOf,
  type DiscoverySources,
  type SelectionActionState,
} from "./discovery.ts";
import {
  bookingChoiceQuery,
  SELECTION_PATH,
  selectionFields,
  selectionPathWith,
} from "./sign-in-continuation.ts";

export type ContinuedSignIn = {
  // Where the signed-in visitor goes next.
  readonly destination: string;
  // The recorded selection's own outcome, when one was asked for; null when
  // none was (the destination is unchanged then).
  readonly selection: SelectionActionState["status"] | null;
};

export async function continuedSignInOf(
  sources: DiscoverySources,
  destination: string,
): Promise<ContinuedSignIn> {
  const unchanged: ContinuedSignIn = Object.freeze({
    destination,
    selection: null,
  });
  try {
    const prefix = `${SELECTION_PATH}?`;
    if (!destination.startsWith(prefix)) {
      return unchanged;
    }
    const values: Record<string, string> = {};
    for (const pair of destination.slice(prefix.length).split("&")) {
      const [key, value, extra] = pair.split("=");
      if (
        key === undefined ||
        value === undefined ||
        extra !== undefined ||
        Object.hasOwn(values, key)
      ) {
        return unchanged;
      }
      values[key] = value;
    }
    const selection = selectionOf(values);
    const choice = bookingChoiceOf(values);
    // Only the canonical path, as the continuation module rebuilt it, and
    // only when it already says how soon.
    if (
      selection === null ||
      choice === null ||
      selection.requestPath === null ||
      selectionPathWith(selection, choice) !== destination
    ) {
      return unchanged;
    }
    const view = await resolveSelection(sources, selection, choice);
    if (
      view.status !== "ready" ||
      view.moreIntakes ||
      view.intakes.length !== 1
    ) {
      return unchanged;
    }
    // Exactly the selection form's fields: the selection's own values (its
    // path among them), and the one open legal matter.
    const form = new FormData();
    for (const [name, value] of selectionFields(view.selection)) {
      form.append(name, value);
    }
    form.append("intake", view.intakes[0].id);
    const state = await createReferral(sources, form);
    if (state.status !== "created") {
      return Object.freeze({ destination, selection: state.status });
    }
    return Object.freeze({
      destination: [
        requestReviewPathFor(state.referralId),
        ...bookingChoiceQuery(view.choice),
      ].join("&"),
      selection: state.status,
    });
  } catch {
    return unchanged;
  }
}
