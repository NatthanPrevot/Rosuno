// The Review of a booking choice before its legal matter is chosen (DEV-001
// release 6, pass 17b; the owner's directive: Continue carries the exact
// selection straight to Review, the legal-matter choice moved into Review's
// "Your legal matter"; decision register row 39: the exact date, time,
// duration, consultation type and applicable pricing stay consistent and are
// never silently substituted).
//
// A signed-in client who chose an attorney and a consultation on the
// profile's booking panel, and whose legal matter is not yet unambiguous (no
// open matter or several), reviews exactly that choice here: the attorney
// listed in the jurisdiction now (the public profile), the option among the
// attorney's public offers, exactly the start chosen still bookable (the
// public start times, request creation's own rules) and the listed price
// shown with the choice still the price. Anything that changed is said (a
// notice) and nothing is ever replaced. The client then chooses one of their
// own open legal matters, which records the selection as before
// (createReferral, the database deciding afresh), and goes on to the
// Review of that Referral with the same choice, where the database's quote
// is shown and the request is sent. DEV-001 release 6 (pass 18b): or, with
// no open legal matter (or choosing a new one), answers the current question
// set right here (resolveBookingMatterForm reads it; booking-matter.ts
// writes it through the existing use cases). Nothing here writes.
//
// Every value is the request's own checked selection and choice
// (sign-in-continuation.ts); a malformed one is not found. It never throws.

import {
  resolveBookingMatterForm,
  type BookingMatterForm,
} from "./client-intake.ts";
import type { ReviewNotice } from "./consultation-request.ts";
import {
  bookingStartOffered,
  resolveAttorneyProfile,
  resolveSelection,
  type DiscoverySources,
  type ProfileView,
  type PublicOffer,
  type SelectableIntake,
} from "./discovery.ts";
import { portFrom } from "./professional-identity.ts";
import {
  priceOf,
  SELECTION_PATH,
  selectionPathWith,
  slotInstantOf,
  type BookingChoice,
  type PriceSnapshot,
  type Selection,
} from "./sign-in-continuation.ts";

export const REVIEW_PATH = "/client/requests/new";

// The Review of a selection and its choice: the selection path's own query,
// rebuilt from the checked values only, on the Review page.
export function reviewSelectionPathOf(
  selection: Selection,
  choice: BookingChoice,
): string {
  return `${REVIEW_PATH}?${selectionPathWith(selection, choice).slice(SELECTION_PATH.length + 1)}`;
}

// The profile's booking panel with exactly this choice (the Review's
// "Edit"): the profile of the attorney in the selection's jurisdiction, the
// tab of its path, the length, type, date and time chosen.
export function panelPathOf(
  selection: Selection,
  choice: BookingChoice,
  keepTime = true,
): string {
  const match =
    choice.option === null
      ? null
      : /^([a-z][a-z0-9_]{1,31})-([1-9][0-9]{0,3})$/.exec(choice.option);
  return [
    `/attorneys/${selection.attorneyId}?jurisdiction=${selection.jurisdictionId}`,
    ...(selection.practiceAreaId === null
      ? []
      : [`practice_area=${selection.practiceAreaId}`]),
    `availability=${selection.availability}`,
    `page=${selection.page}`,
    ...(selection.requestPath === null
      ? []
      : [`book=${selection.requestPath}`]),
    ...(match === null ? [] : [`length=${match[2]}`, `type=${match[1]}`]),
    ...(keepTime && choice.slot !== null ? [`time=${choice.slot}`] : []),
  ].join("&");
}

type ReadyProfile = Extract<ProfileView, { readonly status: "ready" }>;

export type BookingReviewView =
  | { readonly status: "invalid" }
  | { readonly status: "sign-in-required"; readonly signInHref: string }
  | { readonly status: "denied" }
  | { readonly status: "not-available" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly selection: Selection;
      readonly choice: BookingChoice;
      readonly profile: ReadyProfile;
      // The offer chosen (one of the public offers), the start chosen (ISO),
      // and the listed price now.
      readonly offer: PublicOffer | null;
      readonly slotStart: string | null;
      readonly price: PriceSnapshot | null;
      readonly notice: ReviewNotice | null;
      // The client's own open legal matters (newest page) to choose from:
      // DEV-001 release 6 staging fixes (D-B) only those in a practice area
      // the attorney is approved for here, with how many were left out.
      readonly intakes: readonly SelectableIntake[];
      readonly unmatchedIntakes: number;
      readonly moreIntakes: boolean;
      // DEV-001 release 6 (pass 18b): the inline legal-matter form (the
      // current published question set, the newest draft resumed, the
      // booking's practice area and jurisdiction filled in), read only for a
      // choice without a notice; null otherwise.
      readonly matter: BookingMatterForm | null;
    };

const OPTION = /^([a-z][a-z0-9_]{1,31})-([1-9][0-9]{0,3})$/;

export async function resolveBookingReview(
  sources: DiscoverySources,
  selection: Selection | null,
  choice: BookingChoice | null,
): Promise<BookingReviewView> {
  try {
    if (
      selection === null ||
      choice === null ||
      selection.requestPath === null
    ) {
      return Object.freeze({ status: "invalid" });
    }
    const chosen = await resolveSelection(sources, selection, choice);
    if (chosen.status === "invalid") {
      return Object.freeze({ status: "invalid" });
    }
    if (chosen.status === "sign-in-required") {
      return chosen;
    }
    if (chosen.status !== "ready") {
      return Object.freeze({ status: chosen.status });
    }
    const profile = await resolveAttorneyProfile(
      sources,
      selection.attorneyId,
      selection.jurisdictionId,
    );
    if (profile.status === "not-found") {
      return Object.freeze({ status: "not-available" });
    }
    if (profile.status !== "ready") {
      return Object.freeze({ status: "unavailable" });
    }
    const base = {
      status: "ready" as const,
      selection,
      choice,
      profile,
      intakes: chosen.intakes,
      unmatchedIntakes: chosen.unmatchedIntakes,
      moreIntakes: chosen.moreIntakes,
      matter: null,
    };
    const shown = choice.price === null ? null : priceOf(choice.price);
    const match = choice.option === null ? null : OPTION.exec(choice.option);
    const offer =
      match === null
        ? null
        : (profile.offers.find(
            (entry) =>
              entry.modality === match[1] &&
              entry.durationMinutes === Number(match[2]),
          ) ?? null);
    const slotStart = choice.slot === null ? null : slotInstantOf(choice.slot);
    const notice = (kind: ReviewNotice): BookingReviewView =>
      Object.freeze({
        ...base,
        offer,
        slotStart,
        price:
          offer === null
            ? null
            : Object.freeze({
                minor: offer.listedPriceMinor,
                currency: offer.currency,
              }),
        notice: kind,
      });
    if (match === null) {
      return notice(Object.freeze({ kind: "incomplete" }));
    }
    if (offer === null) {
      return notice(Object.freeze({ kind: "option-unavailable" }));
    }
    if (selection.requestPath === "instant" && slotStart !== null) {
      return notice(Object.freeze({ kind: "invalid" }));
    }
    if (selection.requestPath === "scheduled") {
      if (slotStart === null) {
        return notice(Object.freeze({ kind: "incomplete" }));
      }
      const reads = await portFrom(sources.reads);
      const offered = await bookingStartOffered(
        reads?.bookingStarts,
        selection.attorneyId,
        selection.jurisdictionId,
        choice.option as string,
        slotStart,
      );
      if (offered !== true) {
        return notice(
          Object.freeze({
            kind: offered === false ? "slot-unavailable" : "unverified",
          }),
        );
      }
    }
    if (
      shown !== null &&
      (shown.minor !== offer.listedPriceMinor ||
        shown.currency !== offer.currency)
    ) {
      return notice(
        Object.freeze({
          kind: "price-changed",
          from: shown,
          to: Object.freeze({
            minor: offer.listedPriceMinor,
            currency: offer.currency,
          }),
        }),
      );
    }
    // DEV-001 release 6 (pass 18b): the legal matter is answered here.
    const matter = await resolveBookingMatterForm(sources.clientIntake, {
      practiceAreaId: selection.practiceAreaId,
      jurisdictionId: selection.jurisdictionId,
    });
    return Object.freeze({
      ...base,
      offer,
      slotStart,
      price: Object.freeze({
        minor: offer.listedPriceMinor,
        currency: offer.currency,
      }),
      notice: null,
      matter,
    });
  } catch {
    return Object.freeze({ status: "unavailable" });
  }
}
