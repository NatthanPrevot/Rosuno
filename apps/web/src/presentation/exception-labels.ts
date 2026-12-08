// Review exceptions in plain words (DEV-001 release 5, pass 16c; the owner's
// directive: a payment exception card says its state, what happened and the
// next action in plain language).
//
// Presentation only. An exception's type, severity and source are the
// database's own codes; staff read them here as words, and the codes stay
// under "Technical details". The words describe only what the recorded
// exception itself says happened (a disagreement between Rosuno's record and
// the payment provider's, or a provider operation that did not complete) and
// the review step staff take: no legal, disclosure, entitlement or
// settlement statement, and no claim about when funds are taken or a fee is
// earned (G-1 to G-4 stay unresolved). A type with no words here (a future
// one) reads as the family's general description, never as its code.

import type { ExceptionRow } from "../application/finance-workspace.ts";

type Words = { readonly title: string; readonly happened: string };

const PAYMENT_EXCEPTION_WORDS: Readonly<Record<string, Words>> = Object.freeze({
  amount_mismatch: {
    title: "Amount doesn't match",
    happened:
      "The payment provider reported an amount or currency for this payment that differs from the one Rosuno expected.",
  },
  currency_mismatch: {
    title: "Currency doesn't match",
    happened:
      "The payment provider reported a currency for this payment that differs from the one Rosuno recorded.",
  },
  environment_mismatch: {
    title: "Provider environment doesn't match",
    happened:
      "A notice about this payment came from a different payment provider environment than the one this deployment uses.",
  },
  provider_reference_mismatch: {
    title: "Provider reference doesn't match",
    happened:
      "A payment provider notice named a reference that doesn't match the one Rosuno recorded for this payment.",
  },
  provider_state_contradiction: {
    title: "Provider status contradicts Rosuno's record",
    happened:
      "The payment provider reported a status for this payment that contradicts the status Rosuno recorded.",
  },
  reconciliation_mismatch: {
    title: "Reconciliation difference",
    happened:
      "A reconciliation check found that the payment provider's record of this payment and Rosuno's record disagree.",
  },
  unknown_payment_reference: {
    title: "Unknown payment reference",
    happened:
      "The payment provider sent a notice about a payment reference Rosuno has no record of.",
  },
  unexpected_provider_capture: {
    title: "Collection Rosuno didn't ask for",
    happened:
      "The payment provider reported money collected on this payment that Rosuno didn't ask to collect.",
  },
  unexpected_provider_refund: {
    title: "Refund Rosuno didn't ask for",
    happened:
      "The payment provider reported a refund on this payment that Rosuno didn't ask for.",
  },
  authorization_after_terminal: {
    title: "Authorization after the request ended",
    happened:
      "The payment provider confirmed an authorization after the request had already ended.",
  },
  checkout_after_terminal: {
    title: "Checkout finished after the request ended",
    happened:
      "A payment page was completed after the request had already ended.",
  },
  capture_failed: {
    title: "Collection failed",
    happened: "Collecting this payment failed at the payment provider.",
  },
  capture_gate_closed: {
    title: "Collection held back",
    happened:
      "A collection of this payment was asked for while Rosuno's own checks did not allow it, so nothing was collected.",
  },
  capture_unavailable_at_completion: {
    title: "Collection unavailable when the consultation completed",
    happened:
      "The consultation was completed, but this payment couldn't be collected at that point.",
  },
  refund_failed: {
    title: "Refund failed",
    happened: "A refund of this payment failed at the payment provider.",
  },
  provider_operation_exhausted: {
    title: "Provider operation stopped retrying",
    happened:
      "A background operation for this payment at the payment provider failed repeatedly and stopped retrying.",
  },
  ledger_allocation_invalid: {
    title: "Ledger entries couldn't be recorded",
    happened:
      "The collected amount couldn't be recorded as ledger entries from the payment's fee calculation.",
  },
  funds_retained_after_request_end: {
    title: "Payment still held after the request ended",
    happened:
      "The request ended, but its payment still shows money authorized or collected.",
  },
  dispute_opened: {
    title: "Payment dispute opened",
    happened: "The payment provider reported a dispute on this payment.",
  },
  dispute_updated: {
    title: "Payment dispute updated",
    happened:
      "The payment provider reported a change to a dispute on this payment.",
  },
  dispute_closed: {
    title: "Payment dispute closed",
    happened:
      "The payment provider reported that a dispute on this payment closed.",
  },
  cancellation_payment_review: {
    title: "Cancellation needs a payment review",
    happened:
      "A cancellation needs a person to check what happens to its payment.",
  },
  outcome_payment_review: {
    title: "Consultation outcome needs a payment review",
    happened:
      "A recorded consultation outcome needs a person to check what happens to its payment.",
  },
  // DEV-001 release 6 staging fixes (P2): the client's refund review request
  // (recorded only; spec A-5) and the completion the attorney did not declare
  // under capture at completion (spec A-1, A-2).
  refund_review_request: {
    title: "Refund review requested — no outcome decided",
    happened:
      "The client asked for a refund review after the consultation couldn’t start in full or go ahead. Nothing was decided or moved.",
  },
  completion_payment_review: {
    title: "Completion payment review",
    happened:
      "The consultation completed without the attorney declaring the end, so its payment was not captured automatically. A person decides what happens to it.",
  },
});

const GENERAL_PAYMENT_WORDS: Words = Object.freeze({
  title: "Payment exception",
  happened:
    "Rosuno's record and the payment provider's disagree about this payment, or an operation at the provider couldn't be completed.",
});

// The compliance and operations families' review items (consultation
// rooms, undelivered notifications, eligibility and jurisdiction changes).
const REVIEW_ITEM_WORDS: Readonly<Record<string, Words>> = Object.freeze({
  eligibility_change_review: {
    title: "Eligibility change to review",
    happened:
      "An attorney's eligibility changed in a way that touches requests or consultations already made.",
  },
  jurisdiction_change_review: {
    title: "Jurisdiction change to review",
    happened:
      "A jurisdiction's state changed in a way that touches requests or consultations already made.",
  },
  media_session_mismatch: {
    title: "Consultation room doesn't match",
    happened:
      "The video provider reported a room session that doesn't match the consultation Rosuno recorded.",
  },
  media_activity_outside_consultation: {
    title: "Room activity outside the consultation's time",
    happened:
      "The video provider reported activity in a consultation room outside the consultation's time.",
  },
  media_unrecognized_participant: {
    title: "Unrecognised participant in a consultation room",
    happened:
      "The video provider reported a participant Rosuno doesn't recognise in a consultation room.",
  },
  media_room_missing: {
    title: "Consultation room missing",
    happened:
      "The video provider has no room for a consultation that should have one.",
  },
  media_unknown_room: {
    title: "Unknown consultation room",
    happened: "The video provider reported a room Rosuno has no record of.",
  },
  notification_delivery_failed: {
    title: "Email couldn't be delivered",
    happened: "An email notification couldn't be delivered after its retries.",
  },
  // DEV-001 release 6 staging fixes (P2): the automatic consultation timing
  // review (rules "Start not made", "Talk Now not ready", "First join
  // missed"; the rule is in the item's evidence and the staff timeline).
  consultation_timing_review: {
    title: "Consultation timing review",
    happened:
      "A consultation didn’t start in full, couldn’t go ahead or its client didn’t first join in time (Start not made, Talk Now not ready or First join missed). Rosuno flagged it automatically; no outcome was decided.",
  },
});

const GENERAL_REVIEW_WORDS: Words = Object.freeze({
  title: "Review item",
  happened: "Something Rosuno recorded needs a person to look at it.",
});

export function reviewItemWordsOf(exceptionType: string): Words {
  return Object.hasOwn(REVIEW_ITEM_WORDS, exceptionType)
    ? REVIEW_ITEM_WORDS[exceptionType]
    : GENERAL_REVIEW_WORDS;
}

export function paymentExceptionWordsOf(exceptionType: string): Words {
  return Object.hasOwn(PAYMENT_EXCEPTION_WORDS, exceptionType)
    ? PAYMENT_EXCEPTION_WORDS[exceptionType]
    : GENERAL_PAYMENT_WORDS;
}

export const SEVERITY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  low: "Low priority",
  medium: "Medium priority",
  high: "High priority",
  critical: "Critical",
});

export function severityLabelOf(severity: string): string {
  return Object.hasOwn(SEVERITY_LABELS, severity)
    ? SEVERITY_LABELS[severity]
    : "Priority not recorded";
}

// Where the exception was detected, in words.
const SOURCE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  payment_transaction: "The payment itself",
  external_event_receipt: "A notice from the payment provider",
  operational_job: "A background operation",
  consultation_request: "The consultation request",
  consultation: "The consultation",
  observation: "A payment provider check",
  reconciliation: "A reconciliation check",
});

export function sourceLabelOf(sourceType: string): string {
  return Object.hasOwn(SOURCE_LABELS, sourceType)
    ? SOURCE_LABELS[sourceType]
    : "Another Rosuno record";
}

// The exception's state in words: open (and whose it is) or resolved.
export function exceptionStateOf(
  exception: Pick<ExceptionRow, "status" | "assigned" | "assignedToMe">,
): string {
  if (exception.status === "resolved") {
    return "Resolved";
  }
  return exception.assignedToMe
    ? "Open · assigned to you"
    : exception.assigned
      ? "Open · assigned to another staff member"
      : "Open · not assigned yet";
}

// The next action, from its state only (the database decides every change
// again): for a payment exception, comparing the payment with the
// provider's own record; for a review item, looking at the record it
// concerns.
export function exceptionNextStepOf(
  exception: Pick<ExceptionRow, "status" | "assigned" | "assignedToMe">,
  family: "payment" | "review" = "payment",
): string {
  if (exception.status === "resolved") {
    return "Nothing more to do. The resolution and its notes are kept below.";
  }
  if (exception.assigned && !exception.assignedToMe) {
    return "Another staff member is handling it. Assign it to yourself only if you are taking it over.";
  }
  const check =
    family === "payment"
      ? "compare the payment record with the payment provider's own record"
      : "look at the record it concerns";
  return exception.assignedToMe
    ? `${check.charAt(0).toUpperCase()}${check.slice(1)}, then resolve it with a note saying what you found and what you did. Nothing is corrected automatically.`
    : `Assign it to yourself, ${check}, then resolve it with a note saying what you found and what you did. Nothing is corrected automatically.`;
}
