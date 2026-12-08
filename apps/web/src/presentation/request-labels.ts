// Consultation Request labels (MVP-001 S6).
//
// Fixed, plain wording for the request review, the request page and the
// Intake's requests. Nothing here recommends, ranks or matches an attorney
// (MBS section 10; Packet rule 11), claims a live or approved regulatory
// status (MBS section 17), writes legal text, or describes a payment step
// (payments belong to S7). Modalities are configuration: a modality code is
// shown as its words, never translated through a fixed list. Amounts come
// from the database in minor units and are shown with their currency code;
// instants come from the database and are shown in UTC. The server decides
// every expiry; these labels only show what it reports. MVP-001 S6 PS-A3: the
// optional message's wording, its maximum (from the database) and its count.
// MVP-001 S8: the attorney's decision, the Consultation's state and its time.

import type {
  ConsultationState,
  RequestActionState,
  RequestPath,
  RequestState,
  ReviewNotice,
  WithdrawActionState,
} from "../application/consultation-request.ts";
import type { BookingMatterState } from "../application/booking-matter.ts";
import type { Tone } from "./design-system.tsx";
import { notWithdrawable } from "./time-change-labels.ts";

export const REQUEST_STATE_LABELS: Readonly<
  Record<RequestState, { readonly label: string; readonly tone: Tone }>
> = Object.freeze({
  created: { label: "Requested", tone: "information" },
  payment_authorized: { label: "In progress", tone: "information" },
  slot_held: { label: "Requested, time held", tone: "information" },
  awaiting_attorney: { label: "Waiting for the attorney", tone: "information" },
  accepted: { label: "Accepted", tone: "success" },
  declined: { label: "Declined", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
  cancelled: { label: "Withdrawn", tone: "neutral" },
});

export const REQUEST_PATH_LABELS: Readonly<Record<RequestPath, string>> =
  Object.freeze({
    instant: "As soon as possible (available now)",
    scheduled: "At a scheduled time",
  });

// A modality code in words: underscores as spaces, the first letter capital.
export function modalityText(code: string): string {
  const words = code.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function durationText(minutes: number): string {
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

// An amount in minor units with its currency code, using the currency's own
// number of decimal places.
export function moneyText(minor: number, currency: string): string {
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "code",
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(minor / 10 ** digits);
}

// DEV-001 release 6 (pass 17b; the reference's "$90"): a listed price as the
// directory card, the profile and its booking panel show it: the currency's
// own narrow symbol, and whole units without decimals when the amount has no
// fraction ("$90", "$92.50"). Exact amounts with their currency code
// (moneyText) stay on the Review, the payment and the receipts. The amount is
// the database's own; nothing here rounds it.
export function listPriceText(minor: number, currency: string): string {
  const exact = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  });
  const digits = exact.resolvedOptions().maximumFractionDigits ?? 2;
  const amount = minor / 10 ** digits;
  if (Number.isInteger(amount)) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  }
  return exact.format(amount);
}

// DEV-001 release 6 (pass 17b): one length's price over its types, as the
// card and the panel show it: the price when every type costs the same, else
// "from" the lowest (owner decision: one chip per length, the type chosen
// separately). Null without a price.
export function lengthPriceText(
  prices: readonly { readonly minor: number; readonly currency: string }[],
): string | null {
  if (prices.length === 0) {
    return null;
  }
  const lowest = prices.reduce((low, price) =>
    price.minor < low.minor ? price : low,
  );
  const text = listPriceText(lowest.minor, lowest.currency);
  return prices.every(
    (price) =>
      price.minor === lowest.minor && price.currency === lowest.currency,
  )
    ? text
    : `from ${text}`;
}

export function utcText(timestamp: string): string {
  return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// DEV-001: the latest time to respond, as the pages show it: the server's
// decide-by instant, or the held time's start when that comes first (a
// scheduled Request whose reply window runs past its start ends at the
// start). Display only: the server decides every expiry.
export function respondByOf(
  decideBy: string | null,
  slotStart: string | null,
): string | null {
  if (decideBy === null) {
    return null;
  }
  return slotStart !== null && Date.parse(slotStart) < Date.parse(decideBy)
    ? slotStart
    : decideBy;
}

export function validityText(seconds: number): string {
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  const minutes = Math.floor(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

// DEV-001 release 6 (pass 18b): a response window from the scheduling policy
// (1 second to 30 days), in its largest exact unit.
export function responseWindowText(seconds: number): string {
  const unit = (count: number, name: string) =>
    count === 1 ? `1 ${name}` : `${count} ${name}s`;
  if (seconds % 86400 === 0) {
    return unit(seconds / 86400, "day");
  }
  if (seconds % 3600 === 0) {
    return unit(seconds / 3600, "hour");
  }
  if (seconds >= 60) {
    return unit(Math.floor(seconds / 60), "minute");
  }
  return unit(seconds, "second");
}

export const REVIEW_NOTE =
  "This is exactly what you chose. The price is calculated when you confirm and stays fixed for this request.";

export const PRICING_NOT_AVAILABLE =
  "This attorney's consultation pricing is not yet available, so a request cannot be made.";

export const CHOOSE_OPTION = "Choose a consultation option.";

// DEV-001 release 6 (pass 17b): no "Times are in UTC" beside the viewer's
// own zone label (the times are shown in the viewer's zone, which is named).
export const CHOOSE_TIME = "Choose a date and time to continue.";

export const NO_TIMES =
  "No open start time is offered for this option right now. Choose another option or try again later.";

export const INVALID_CHOICE =
  "This choice is not one of the options offered now. Nothing was sent. Choose again.";

export const NOT_REQUESTABLE =
  "A request cannot be made from this selection. The selection may already have an outcome, or its legal matter may no longer be open.";

export const ALREADY_REQUESTED =
  "A request was already made from this selection.";

export const SERVER_TIME_NOTE =
  "Times are in UTC. Rosuno's server decides when a request expires; this page only shows it.";
// DEV-001 pass 3 (T0-3): beside the viewer's zone label.
export const SERVER_TIME_DECIDES_NOTE =
  "Rosuno's server decides when a request expires; this page only shows it.";

export const QUOTE_NOTE =
  "If you confirm, this price is fixed for your request and is held until the time shown on your request.";

export const MESSAGE_LABEL = "Message (optional)";

export function messageHint(maximum: number): string {
  return `Plain text, up to ${maximum} characters. It is kept with your request as you write it.`;
}

export function messageCount(used: number, maximum: number): string {
  return `${used} of ${maximum} characters`;
}

export function messageOverBy(over: number): string {
  return over === 1
    ? "Your message is 1 character too long. Shorten it to continue."
    : `Your message is ${over} characters too long. Shorten it to continue.`;
}

export const NO_MESSAGE = "A message cannot be added to this request.";

export const YOUR_MESSAGE = "Your message";

export const EXPIRED_NOTE =
  "This request has expired. Its price cannot be used again. To try again, select an attorney again from your legal matter.";

// DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 6; the reference
// MAIN:804): a Request that ended before it reached the attorney is "not
// sent", never "expired" as if the attorney had not responded. Unpaid: the
// payment was not confirmed in time; paid: the attorney could no longer take
// it in time when the payment was confirmed (its authorization is released).
export const NOT_SENT_LABEL: {
  readonly label: string;
  readonly tone: Tone;
} = Object.freeze({ label: "Not sent", tone: "warning" });
export const NOT_SENT_UNPAID_NOTE =
  "We couldn’t confirm your payment, so the request wasn’t sent. If a hold appears, we’ll release it and let you know.";
// DEV-001 release 6 staging fixes (P4 completion, 4.5; SPEC:263): not sent at
// the payment confirmation because the time is no longer available (the
// scheduled start is no longer offered, or no full Talk Now fits).
export const NOT_SENT_TIME_GONE_NOTE =
  "That time is no longer available. We’ve asked your bank to release the payment hold.";
export const NOT_SENT_PAID_NOTE =
  "The attorney could no longer take your request in time when your payment was confirmed, so it wasn’t sent. We’re releasing the hold on your payment and will let you know.";

// MVP-001 S8: the attorney's decision as the client sees it. No attorney
// contact detail is shown; after a decline Rosuno names no other attorney.
export const COULD_NOT_PROCEED_LABEL: {
  readonly label: string;
  readonly tone: Tone;
} = Object.freeze({ label: "Could not go ahead", tone: "warning" });

export const DECISION_ACCEPTED =
  "The attorney accepted this request. Your consultation is shown below as Rosuno recorded it.";

export const DECISION_CONSULTATION_PENDING =
  "The attorney accepted this request. Your consultation is set up once the payment step is complete.";

export const DECISION_DECLINED =
  "The attorney did not accept this request. Your legal matter is kept, and you can select an attorney again from it.";

export const DECISION_COULD_NOT_PROCEED =
  "This request could not go ahead. Your legal matter is kept, and you can select an attorney again from it.";

export const SELECT_AGAIN_LABEL = "Back to your legal matter";

export const CONSULTATION_STATE_TEXT: Readonly<
  Record<ConsultationState, string>
> = Object.freeze({
  created: "Being set up",
  scheduled: "Scheduled",
  ready: "Ready",
  live: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "Did not take place",
  technical_failure: "Could not take place",
});

export function quoteStatusText(
  status:
    | "pricing-unavailable"
    | "option-unavailable"
    | "configuration-unavailable"
    | "not-available"
    | "unavailable",
): string {
  switch (status) {
    case "pricing-unavailable":
      return PRICING_NOT_AVAILABLE;
    case "option-unavailable":
      return "This option is not available for this attorney. Choose another option.";
    case "configuration-unavailable":
      return "Requests cannot be made in this jurisdiction right now.";
    case "not-available":
      return NOT_REQUESTABLE;
    case "unavailable":
      return "The price could not be shown right now. Please try again later.";
  }
}

export function requestMessage(state: RequestActionState): {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 3 and 4): the
  // client's own Request the refusal names.
  readonly link?: { readonly href: string; readonly label: string };
} | null {
  switch (state.status) {
    case "idle":
      return null;
    case "created":
      return {
        tone: "success",
        title: "Your request is made",
        body: "Your request is recorded with its fixed price.",
      };
    case "invalid":
      return {
        tone: "error",
        title: "Check your choice",
        body: "The request did not match what was offered. Review your choice and try again.",
      };
    case "not-found":
      return {
        tone: "error",
        title: "Selection not found",
        body: "That selection was not found in your workspace.",
      };
    case "intake-not-ready":
      return {
        tone: "warning",
        title: "This legal matter cannot be used",
        body: "Only a submitted legal matter that is still open can be used to request a consultation.",
      };
    case "already-requested":
      return {
        tone: "warning",
        title: "Already requested",
        body: ALREADY_REQUESTED,
      };
    case "slot-unavailable":
      return {
        tone: "warning",
        title: "This time is no longer available",
        body: "Nothing was sent. Your length and type are kept — choose another time.",
      };
    // DEV-001 release 6 staging fixes (P4; the reference's PROF copy).
    case "length-unavailable":
      return {
        tone: "warning",
        title: `${state.durationMinutes} minutes is no longer available`,
        body: `${state.durationMinutes} minutes is no longer available. Nothing was sent.`,
      };
    // DEV-001 release 6 (pass 17b; decision register row 39).
    case "price-changed":
      return {
        tone: "warning",
        title: "The price for this consultation changed",
        body: "Nothing was sent. Review the new price and choose again.",
      };
    case "not-available":
      return {
        tone: "warning",
        title: "This attorney cannot be requested right now",
        body: "This attorney is not currently available for what you chose. Nothing was requested.",
      };
    // DEV-001 release 6 staging fixes (D-B).
    case "matter-mismatch":
      return {
        tone: "warning",
        title: "This legal matter doesn’t match this attorney",
        body: "The attorney isn’t approved for the practice area of this legal matter in this state. Nothing was requested. Change your legal matter, or choose another attorney.",
      };
    case "option-unavailable":
      return {
        tone: "warning",
        title: "This option is not available",
        body: "This option is not available for this attorney. Nothing was requested. Choose another option.",
      };
    case "pricing-unavailable":
      return {
        tone: "warning",
        title: "Pricing not available",
        body: `${PRICING_NOT_AVAILABLE} Nothing was requested.`,
      };
    case "configuration-unavailable":
      return {
        tone: "warning",
        title: "Requests are not available",
        body: "Requests cannot be made in this jurisdiction right now. Nothing was requested.",
      };
    case "message-not-permitted":
      return {
        tone: "warning",
        title: "A message cannot be added",
        body: `${NO_MESSAGE} Nothing was requested. Remove the message and try again.`,
      };
    case "message-too-long":
      return {
        tone: "warning",
        title: "Your message is too long",
        body: "Nothing was requested. Shorten your message to the number of characters shown and try again.",
      };
    case "cap-reached":
      return {
        tone: "warning",
        title: "This attorney cannot take another request now",
        body: "This attorney has the most pending requests allowed. Nothing was requested. Try again later.",
      };
    // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 3): one unpaid
    // reservation per client.
    case "payment-pending":
      return {
        tone: "warning",
        title: "You have a request waiting for payment",
        body: "Finish paying for that request or withdraw it before you send another. Nothing was sent.",
        link: {
          href: `/client/requests/${state.requestId}`,
          label: "Open that request",
        },
      };
    // CORRECTIONS-SPEC item 4: one open Talk Now per client.
    case "talk-now-open":
      return {
        tone: "warning",
        title: "You already have a Talk Now request open",
        body: "You can have one Talk Now request or consultation at a time. Nothing was sent.",
        link: {
          href: `/client/requests/${state.requestId}`,
          label: "Open that request",
        },
      };
    // CORRECTIONS-SPEC item 12: the client's own time overlaps.
    case "client-overlap":
      return {
        tone: "warning",
        title: "You already have something booked at this time",
        body: "This time overlaps a consultation you have booked or a time held for another of your requests. Nothing was sent. Choose another time.",
      };
    // CORRECTIONS-SPEC item 9: the payment step could not open at Send; the
    // new Request was withdrawn.
    case "payments-unavailable":
      return {
        tone: "warning",
        title: "Payments are temporarily unavailable",
        body: "Try again shortly. Nothing was sent, so choose your time again from the attorney’s profile.",
      };
    case "outcome-unknown":
      return {
        tone: "warning",
        title: "We could not confirm your request",
        body: "Your request may or may not have been made. Check your legal matter before trying again.",
      };
    case "sign-in-required":
      return {
        tone: "error",
        title: "Sign in to continue",
        body: "Sign in to your client account to request a consultation.",
      };
    case "denied":
      return {
        tone: "error",
        title: "Not available for this account",
        body: "Requesting a consultation is available to signed-in client accounts.",
      };
    case "unavailable":
      return {
        tone: "error",
        title: "Something went wrong",
        body: "Your request could not be made right now. Please try again later.",
      };
  }
}

export function withdrawMessage(
  state: WithdrawActionState,
  first: string | null = null,
): {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
} | null {
  switch (state.status) {
    case "idle":
      return null;
    case "withdrawn":
      return {
        tone: "success",
        title: "Request withdrawn",
        body: "Your request is withdrawn.",
      };
    case "expired":
      return {
        tone: "warning",
        title: "Request expired",
        body: "This request had already expired, so there is nothing to withdraw.",
      };
    // DEV-001 release 6 staging fixes (P3, REQ:299): an accepted Request is
    // rescheduled or cancelled from its consultation (the form links it).
    case "not-withdrawable":
      return {
        tone: "warning",
        title: "Cannot be withdrawn",
        body: notWithdrawable(first),
      };
    case "not-found":
      return {
        tone: "error",
        title: "Request not found",
        body: "That request was not found in your workspace.",
      };
    case "invalid":
      return {
        tone: "error",
        title: "Something was wrong with the form",
        body: "Reload the page and try again.",
      };
    case "outcome-unknown":
      return {
        tone: "warning",
        title: "We could not confirm the withdrawal",
        body: "Your request may or may not have been withdrawn. Reload the page to check.",
      };
    case "sign-in-required":
      return {
        tone: "error",
        title: "Sign in to continue",
        body: "Sign in to your client account to manage your request.",
      };
    case "denied":
      return {
        tone: "error",
        title: "Not available for this account",
        body: "Managing a request is available to signed-in client accounts.",
      };
    case "unavailable":
      return {
        tone: "error",
        title: "Something went wrong",
        body: "Your request could not be withdrawn right now. Please try again later.",
      };
  }
}

// DEV-001 release 6 (pass 17b): the notice of a choice that cannot be sent
// as it is, in the reference's words; nothing is ever replaced.
export function noticeText(notice: ReviewNotice): string {
  switch (notice.kind) {
    case "incomplete":
      return "Choose a length, a type and, for a scheduled consultation, a date and time to continue. Nothing has been sent.";
    case "invalid":
      return INVALID_CHOICE;
    case "option-unavailable":
      return "This consultation option is no longer offered. Nothing has been sent. Choose another option.";
    case "slot-unavailable":
      return "This time is no longer available. Nothing has been sent. Your length and type are kept — choose another time.";
    case "unverified":
      return "This time could not be checked right now. Nothing has been sent. Please try again shortly.";
    case "price-changed":
      return `The price for this consultation changed from ${listPriceText(notice.from.minor, notice.from.currency)} to ${listPriceText(notice.to.minor, notice.to.currency)}. Nothing has been sent. Review the new price and choose again.`;
  }
}

// DEV-001 release 6 staging fixes (D-B, the owner's decision: a booking
// needs a legal matter in one of the attorney's approved practice areas in
// the booking's state).
export const MATTER_MISMATCH_TITLE =
  "Your open legal matters don’t match this attorney";
export function matterMismatchText(attorneyName: string): string {
  return `${attorneyName} isn’t approved for the practice area of any of your open legal matters in this state. Nothing has been sent. Start a new legal matter below, or go back and choose an attorney who handles your matter.`;
}
export function matterMatchesOnlyText(attorneyName: string): string {
  return `Only your legal matters in a practice area ${attorneyName} handles in this state are shown.`;
}

// DEV-001 release 6 (pass 18b): the legal matter answered inside the Review.
export const BOOKING_MATTER_PREFILLED =
  "The practice area and state are filled in from your booking. Change them if they don’t fit.";

// Which answers the booking filled in, in words (only those it did fill).
export function bookingMatterPrefilledText(
  prefilled: readonly string[],
): string | null {
  const area = prefilled.includes("practice_area");
  const place = prefilled.includes("jurisdictions");
  return area && place
    ? BOOKING_MATTER_PREFILLED
    : area
      ? "The practice area is filled in from your booking. Change it if it doesn’t fit."
      : place
        ? "The state is filled in from your booking. Change it if it doesn’t fit."
        : null;
}

export const BOOKING_MATTER_INTRO =
  "Answer a few questions about your legal matter. Your answers are saved as your legal matter, which you can review later under Legal matters.";

export const BOOKING_MATTER_RESUMED =
  "We kept the answers you started earlier. Check them and continue.";

export function bookingMatterMessage(state: BookingMatterState): {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
} | null {
  switch (state.status) {
    case "idle":
    case "created":
      return null;
    case "invalid":
      return {
        tone: "error",
        title: "Check your answers",
        body: "Some answers are missing or could not be used. They are marked below.",
      };
    case "incomplete":
      return {
        tone: "error",
        title: "Check your answers",
        body: "Some required answers are missing. Answer every question that isn’t marked optional.",
      };
    case "rate-limited":
      return {
        tone: "warning",
        title: "Please wait a moment",
        body: "Too many legal matters were started or saved recently. Try again later.",
      };
    case "conflict":
      return {
        tone: "warning",
        title: "Your legal matter changed",
        body: "Your legal matter was changed somewhere else. The page now shows it as it is; check it and continue.",
      };
    case "attorney-not-available":
      return {
        tone: "warning",
        title: "This attorney can’t be booked right now",
        body: "Your legal matter is saved, but this attorney is not available for it now. Nothing has been sent.",
      };
    case "not-available":
      return {
        tone: "warning",
        title: "Legal matters can’t be started right now",
        body: "Nothing has been sent. Please try again later.",
      };
    case "sign-in-required":
      return {
        tone: "warning",
        title: "Sign in again",
        body: "Your session ended. Sign in again to continue.",
      };
    case "denied":
      return {
        tone: "error",
        title: "Not available for this account",
        body: "Requesting a consultation is available to signed-in client accounts.",
      };
    case "malformed":
      return {
        tone: "error",
        title: "Choose again",
        body: "Your booking choice could not be read. Go back to the attorney’s profile and choose again.",
      };
    case "outcome-unknown":
    case "unavailable":
      return {
        tone: "error",
        title: "Something went wrong",
        body: "Your answers could not be saved right now. Nothing has been sent. Please try again.",
      };
  }
}
