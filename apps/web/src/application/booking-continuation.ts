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
//   with exactly one open legal matter, and no older page of them, goes on
//   (DEV-001 release 6 staging fixes, D-B: and only when that matter is in a
//   practice area the attorney is approved for in the jurisdiction);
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
//
// DEV-001 release 6 (pass 17b; the owner's directive: Continue carries the
// exact selection, with no "Select <name>" page in between): the profile's
// booking panel continues through continueBooking, a server action the
// visitor's own Continue posts. A visitor goes to sign-in with the panel's
// exact choice in the continuation (the allow-listed selection path); a
// signed-in client goes on as a confirmed sign-in does (continuedSignInOf:
// one open legal matter records the selection and opens its Review), and
// otherwise to the Review of the choice itself, where the legal matter is
// chosen ("Your legal matter"). The choice travels exactly (the option, the
// start as a UTC minute and the listed price shown), rebuilt from checked
// values only; the Review checks it again and never substitutes another.

import { reviewSelectionPathOf } from "./booking-review.ts";
import { requestReviewPathFor } from "./consultation-request.ts";
import {
  bookingChoiceOf,
  createReferral,
  resolveSelection,
  selectionOf,
  type DiscoverySources,
  type SelectionActionState,
} from "./discovery.ts";
import { resolveSession } from "./session.ts";
import {
  bookingChoiceFrom,
  bookingChoiceQuery,
  continuationOf,
  SELECTION_PATH,
  selectionFields,
  selectionFrom,
  selectionPathWith,
  signInPathFor,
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
    // DEV-001 release 6 staging fixes (D-B, the owner's decision: a booking
    // needs a matching legal matter): only the client's one open legal
    // matter, and only when the database says it is in a practice area the
    // attorney is approved for here; otherwise the Review asks.
    if (
      view.status !== "ready" ||
      view.moreIntakes ||
      view.matterMatch !== "known" ||
      view.unmatchedIntakes !== 0 ||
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

// DEV-001 release 6 (pass 17b): the fields the panel's Continue posts: the
// selection's own (each at most once) and the choice (option, start, price).
const CONTINUE_FIELDS = Object.freeze([
  "attorney",
  "jurisdiction",
  "practice_area",
  "availability",
  "page",
  "path",
  "modality",
  "duration",
  "max_price",
  "option",
  "slot",
  "price",
]);

export type ContinuedBooking = {
  // The page to open next, or null when the posted choice is not one.
  readonly destination: string | null;
};

// Where the panel's Continue leads: sign-in with the exact choice for a
// visitor, the Review of the recorded selection for a client whose legal
// matter is unambiguous, else the Review of the choice itself. A scheduled
// choice needs its start, a Talk Now choice has none, and both carry the
// price shown; anything else, and anything the continuation's allow-list
// would not rebuild exactly, leads nowhere. It never throws.
export async function continueBooking(
  sources: DiscoverySources,
  formData: unknown,
): Promise<ContinuedBooking> {
  const nowhere: ContinuedBooking = Object.freeze({ destination: null });
  try {
    if (!(formData instanceof FormData)) {
      return nowhere;
    }
    const values: Record<string, string> = {};
    for (const name of CONTINUE_FIELDS) {
      const all = formData.getAll(name);
      if (all.length > 1) {
        return nowhere;
      }
      if (all.length === 1) {
        if (typeof all[0] !== "string") {
          return nowhere;
        }
        values[name] = all[0];
      }
    }
    const selection = selectionFrom(values);
    const choice = bookingChoiceFrom({
      option: values.option,
      slot: values.slot,
      price: values.price,
    });
    if (
      selection === null ||
      choice === null ||
      selection.requestPath === null ||
      choice.option === null ||
      choice.price === null ||
      (selection.requestPath === "scheduled") !== (choice.slot !== null)
    ) {
      return nowhere;
    }
    const path = selectionPathWith(selection, choice);
    if (continuationOf(path) !== path) {
      return nowhere;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return Object.freeze({ destination: signInPathFor(selection, choice) });
    }
    const continued = await continuedSignInOf(sources, path);
    return Object.freeze({
      destination:
        continued.destination === path
          ? reviewSelectionPathOf(selection, choice)
          : continued.destination,
    });
  } catch {
    return nowhere;
  }
}
