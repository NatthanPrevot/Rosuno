// Consultation Request review, creation, withdrawal and the client's request
// reads (MVP-001 S6; MBS section 11; DM sections 2.5, 2.6 and 9; TA sections
// 6 and 58; Packet section 2 rules 7, 11 and 13).
//
// Provider-neutral and injectable: each request hands in its own ports.
//
// The database decides everything: the caller's own Referral, the fresh
// eligibility and Bookability, the price (the attorney's offer under the Fee
// Policy), the Hold, the deadlines and every expiry. This module reads its
// answers strictly (an unexpected column or value makes the whole answer
// unavailable, never partly shown), offers only the options and slot starts
// the database derived, and reports only fixed outcomes. The browser never
// decides an expiry: a Request whose server deadline or quote has passed is
// shown as expired from the database's own expired_due flag, and is not
// withdrawable. Before a Request is created or withdrawn the environment
// binding is checked (PS-A2 section 6; Packet rule 7), and a mismatched or
// unrecorded environment refuses. Modalities are configuration: their codes
// come from the database and are never enumerated here. No price is ever
// shown that the database did not derive, and none is a default.
//
// MVP-001 S6 PS-A3: the options come from the attorney's current offers (the
// database prices them), a Request records its duration, and the client may
// add an optional plain-text message (PS-A3 sections 3.3 and 5). The review
// carries the message maximum the database would apply now (none: no message
// can be added). The server action checks a message against that maximum
// itself, independently of the browser's count and before anything is
// written, and the database checks it again against the referral policy the
// Request records. A message is counted in Unicode code points, as the
// database counts characters; the line breaks a browser submits as CRLF are
// read back as the single line feed the client typed. The Request shows the
// client's own message as plain text, never as markup.

import {
  bindEnvironment,
  type EnvironmentConfiguration,
} from "./environment-binding.ts";
import {
  verifiedClientIntakeOf,
  verifiedClientOf,
  type ClientIntakeSources,
} from "./client-intake.ts";
import {
  bookingStartOffered,
  REQUEST_PATHS,
  type BookingStartsInput,
  type RequestPath,
} from "./discovery.ts";
import {
  priceOf,
  slotInstantOf,
  type PriceSnapshot,
} from "./sign-in-continuation.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import type { JobScope } from "./job-worker.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import { resolveSession, type ServerSessionSource } from "./session.ts";
import { isTimeZone } from "./attorney-schedule.ts";

export { REQUEST_PATHS, type RequestPath } from "./discovery.ts";

// ---------------------------------------------------------------------------
// Vocabulary and ports
// ---------------------------------------------------------------------------

// The Request lifecycle (DM section 9) plus the withdrawal outcome.
export const REQUEST_STATES = Object.freeze([
  "created",
  "payment_authorized",
  "slot_held",
  "awaiting_attorney",
  "accepted",
  "declined",
  "expired",
  "cancelled",
] as const);
export type RequestState = (typeof REQUEST_STATES)[number];

// The states before the attorney's decision, from which a Request can be
// withdrawn.
const UNDECIDED_STATES = Object.freeze([
  "created",
  "payment_authorized",
  "slot_held",
  "awaiting_attorney",
] as const);

export const REVIEW_COLUMNS = Object.freeze([
  "referral_id",
  "attorney_display_name",
  "request_path",
  "request_id",
  "requestable",
  // MVP-001 S6 PS-A3: the message maximum the Request would record now.
  "message_maximum_characters",
]);
export const OPTION_COLUMNS = Object.freeze(["modality", "duration_minutes"]);
// DEV-001 release 6 (pass 17b): client_referral_booking, the caller's own
// Referral's attorney and jurisdiction.
export const BOOKING_COLUMNS = Object.freeze([
  "referral_id",
  "attorney_id",
  "jurisdiction_id",
  "request_path",
  "requestable",
]);
export const PREVIEW_COLUMNS = Object.freeze([
  "outcome",
  "attorney_listed_price_minor",
  "client_fee_minor",
  "tax_or_other_required_fee_minor",
  "total_client_amount_minor",
  "currency_code",
  "quote_validity_seconds",
]);
export const REQUEST_COLUMNS = Object.freeze([
  "request_id",
  "state",
  "expired_due",
  "request_path",
  "attorney_display_name",
  "requested_modality",
  "duration_minutes",
  "slot_start_at",
  "slot_end_at",
  "response_deadline_at",
  "created_at",
  "attorney_listed_price_minor",
  "client_fee_minor",
  "tax_or_other_required_fee_minor",
  "total_client_amount_minor",
  "currency_code",
  "quote_valid_until",
  // MVP-001 S6 PS-A3: the client's own message.
  "client_message",
]);
export const INTAKE_REQUEST_COLUMNS = Object.freeze([
  "attempt_ordinal",
  "referral_id",
  "request_id",
  "state",
  "expired_due",
  "requestable",
]);

// The database's own fixed outcomes.
export const PREVIEW_OUTCOMES = Object.freeze([
  "priced",
  "invalid",
  "not_found",
  "already_requested",
  "not_available",
  "policy_unavailable",
  "price_unavailable",
  "modality_not_permitted",
  "duration_not_permitted",
  "price_not_permitted",
] as const);
export const CREATE_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "not_found",
  "intake_not_ready",
  "already_requested",
  "not_available",
  "price_unavailable",
  "price_not_permitted",
  "duration_not_permitted",
  "modality_not_permitted",
  "policy_unavailable",
  // MVP-001 S6 PS-A3: the message refusals.
  "message_not_permitted",
  "message_too_long",
  "cap_reached",
  "too_late",
  // DEV-001 release 6 staging fixes (20261220110000, CORRECTIONS-SPEC items
  // 3 and 4): the client already has an unpaid Request, or an open Talk Now;
  // the answer names that Request.
  "payment_pending",
  "talk_now_open",
] as const);
export const WITHDRAW_OUTCOMES = Object.freeze([
  "withdrawn",
  "invalid",
  "not_found",
  "expired",
  "not_withdrawable",
] as const);

// The slot problems the database reports for a time that cannot be held.
const SLOT_PROBLEMS = Object.freeze([
  "notice",
  "outside_availability",
  "blackout",
  "booking_conflict",
  "hold_conflict",
  // DEV-001 release 6 staging fixes (20261220120000, CORRECTIONS-SPEC item
  // 11): the attorney's running or accepted Talk Now covers the time.
  "consultation_conflict",
  // DEV-001 release 6 staging fixes (P4; the same "no longer available"
  // copy): the start is off the attorney's start grid, no offered response
  // time remains for it, or the attorney is not receiving scheduled requests.
  "not_on_grid",
  "not_offered",
  "not_receiving",
]);

// DEV-001 release 6 staging fixes (20261220110000, CORRECTIONS-SPEC item
// 12): the time overlaps one of the client's own confirmed Bookings or held
// times.
const CLIENT_OVERLAP_PROBLEM = "client_overlap";

// DEV-001 release 6 staging fixes (D-B): the problem request_create reports
// for a legal matter outside the attorney's approved practice areas there.
const MATTER_MISMATCH_PROBLEM = "practice_area_mismatch";

// DEV-001 release 6 staging fixes (P4): the Talk Now length no longer fits
// before the attorney's next commitment (the instant_fit factor).
const LENGTH_FIT_PROBLEM = "no_length_fits";

// The most options and attempts the database answers. DEV-001 release 6
// (pass 17b; hosted E2E r119 D1): the Review no longer lists the first 20
// start times of request_slot_starts; it checks exactly the start chosen.
const MAX_OPTIONS = 50;
const MAX_ATTEMPTS = 50;
// A modality code (configuration) and the duration bounds.
const MODALITY = /^[a-z][a-z0-9_]{1,31}$/;
const OPTION = /^([a-z][a-z0-9_]{1,31})-([1-9][0-9]{0,3})$/;
// The largest amount, in minor units, the database can derive.
const MAX_AMOUNT = 4_000_000_000_000;
// The client free-text ceiling (PS-A1), the most any configured message
// maximum can be (PS-A3 section 2).
export const MESSAGE_CEILING = 20000;

// A message's length as the database counts it: Unicode code points.
export function messageLength(message: string): number {
  return [...message].length;
}

export type QuoteInput = {
  readonly referralId: string;
  readonly path: RequestPath;
  readonly modality: string;
  readonly durationMinutes: number;
  readonly slotStart: string | null;
};

export type RequestReads = {
  // client_request_review(referral)
  readonly review: (referralId: string) => Promise<RowsResult>;
  // request_options(referral)
  readonly options: (referralId: string) => Promise<RowsResult>;
  // DEV-001 release 6 (pass 17b): client_referral_booking(referral) and
  // public_attorney_booking_starts(...), with which the Review and the
  // confirmation check exactly the start chosen.
  readonly booking?: (referralId: string) => Promise<RowsResult>;
  readonly bookingStarts?: (input: BookingStartsInput) => Promise<RowsResult>;
  // request_quote_preview(...)
  readonly preview: (input: QuoteInput) => Promise<RowsResult>;
  // client_request(request)
  readonly request: (requestId: string) => Promise<RowsResult>;
  // client_intake_requests(intake)
  readonly intakeRequests: (intakeId: string) => Promise<RowsResult>;
  // deployment_environment_identity()
  readonly environmentIdentity: () => Promise<RowsResult>;
  // MVP-001 S8: client_request_decision(request)
  readonly decision: (requestId: string) => Promise<RowsResult>;
  // DEV-001 pass 3 (C-REQ-3): client_referral_matter(referral)
  readonly matter?: (referralId: string) => Promise<RowsResult>;
  // DEV-001 release 6 (pass 18b): client_referral_response_window(referral)
  readonly responseWindow?: (referralId: string) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4):
  // client_referral_deadline_preview(referral, slot)
  readonly deadlinePreview?: (
    referralId: string,
    slotStart: string,
  ) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4):
  // client_request_response_preview(request)
  readonly responsePreview?: (requestId: string) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4, 4.6):
  // client_counterpart_time_zone(request, referral), exactly one given
  readonly counterpartZone?: (target: CounterpartTarget) => Promise<RowsResult>;
  // DEV-001 release 6 staging fixes (P4 completion, 4.5): why the client's
  // own Request ended before it reached the attorney.
  readonly notSentReason?: (requestId: string) => Promise<RowsResult>;
};

// The client's own Request or Referral whose attorney's zone is read.
export type CounterpartTarget =
  { readonly requestId: string } | { readonly referralId: string };

export type CreateAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly requestId: string | null;
      readonly problem: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type WithdrawAnswer =
  | { readonly kind: "answer"; readonly outcome: string }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

// A Request to create: the quote's choice and the client's optional message.
export type RequestInput = QuoteInput & { readonly message: string | null };

export type RequestWrites = {
  readonly createRequest: (input: RequestInput) => Promise<CreateAnswer>;
  readonly withdrawRequest: (requestId: string) => Promise<WithdrawAnswer>;
};

export type RequestSources = {
  readonly session: ServerSessionSource;
  // The client intake sources decide the verified client and its Intakes.
  readonly clientIntake: ClientIntakeSources;
  readonly reads: () => Promise<RequestReads | null>;
  readonly writes: () => Promise<RequestWrites | null>;
  // The server-side environment setting compared with the database's own
  // record before a write (PS-A2 section 6).
  readonly environment: () => EnvironmentConfiguration;
  // DEV-001 (immediate processing): runs the due operational jobs inline
  // after a committed creation or withdrawal (its notifications and any
  // payment step it started); nothing depends on it. DEV-001 pass 5: the
  // jobs of that Request only (its matter).
  readonly drain?: (scope: JobScope) => Promise<void>;
};

// DEV-001: the inline run never changes or delays an answer beyond its own
// short deadlines, and never throws.
async function drained(
  sources: { readonly drain?: (scope: JobScope) => Promise<void> },
  requestId: string,
) {
  try {
    await sources.drain?.({ kind: "consultation_request", id: requestId });
  } catch {
    // What did not run stays queued for the next run or the worker route.
  }
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

function isName(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim() !== "" && value.length <= 200
  );
}

function isAmount(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= MAX_AMOUNT
  );
}

function isDuration(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= 1440
  );
}

function isCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

export type ConsultationOption = {
  readonly modality: string;
  readonly durationMinutes: number;
};

function readOption(row: unknown): ConsultationOption | null {
  const fields = readExact(row, OPTION_COLUMNS);
  const modality = fields?.get("modality");
  const duration = fields?.get("duration_minutes");
  if (
    typeof modality !== "string" ||
    !MODALITY.test(modality) ||
    !isDuration(duration)
  ) {
    return null;
  }
  return Object.freeze({ modality, durationMinutes: duration });
}

// DEV-001 release 6 (pass 17b): the caller's own Referral's attorney and
// jurisdiction, read strictly, or null.
export type ReferralBooking = {
  readonly attorneyId: string;
  readonly jurisdictionId: string;
};

async function referralBookingOf(
  reads: RequestReads,
  referralId: string,
): Promise<ReferralBooking | null> {
  const read = reads.booking;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(referralId)));
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const fields = readExact(rows[0], BOOKING_COLUMNS);
  const attorneyId = fields?.get("attorney_id");
  const jurisdictionId = fields?.get("jurisdiction_id");
  if (
    fields === null ||
    fields.get("referral_id") !== referralId ||
    !isUuid(attorneyId) ||
    !isUuid(jurisdictionId) ||
    typeof fields.get("requestable") !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({ attorneyId, jurisdictionId });
}

// Whether exactly this start is bookable now for the Referral's attorney
// (the public start times of the option: DEV-001 release 6, pass 17b2,
// every refusal of request creation that does not depend on the client):
// true, false, or null when it cannot be told.
async function startOfferedFor(
  reads: RequestReads,
  booking: ReferralBooking | null,
  option: ConsultationOption,
  slotStart: string,
): Promise<boolean | null> {
  if (booking === null) {
    return null;
  }
  return bookingStartOffered(
    reads.bookingStarts,
    booking.attorneyId,
    booking.jurisdictionId,
    optionValueOf(option),
    slotStart,
  );
}

export type QuoteAmounts = {
  readonly listedPriceMinor: number;
  readonly clientFeeMinor: number;
  readonly otherFeeMinor: number;
  readonly totalMinor: number;
  readonly currency: string;
};

export type QuoteView =
  | ({
      readonly status: "priced";
      readonly validitySeconds: number;
    } & QuoteAmounts)
  | {
      readonly status:
        | "pricing-unavailable"
        | "option-unavailable"
        | "configuration-unavailable"
        | "not-available"
        | "unavailable";
    };

function amountsOf(fields: ReadonlyMap<string, unknown>): QuoteAmounts | null {
  const listed = fields.get("attorney_listed_price_minor");
  const client = fields.get("client_fee_minor");
  const other = fields.get("tax_or_other_required_fee_minor");
  const total = fields.get("total_client_amount_minor");
  const currency = fields.get("currency_code");
  if (
    !isAmount(listed) ||
    listed <= 0 ||
    !isAmount(client) ||
    !isAmount(other) ||
    !isAmount(total) ||
    total < listed ||
    !isCurrency(currency)
  ) {
    return null;
  }
  return {
    listedPriceMinor: listed,
    clientFeeMinor: client,
    otherFeeMinor: other,
    totalMinor: total,
    currency,
  };
}

function readPreview(rows: readonly unknown[] | null): QuoteView {
  if (rows === null || rows.length !== 1) {
    return Object.freeze({ status: "unavailable" });
  }
  const fields = readExact(rows[0], PREVIEW_COLUMNS);
  const outcome = fields?.get("outcome");
  if (fields === null || !isOneOf(PREVIEW_OUTCOMES, outcome)) {
    return Object.freeze({ status: "unavailable" });
  }
  if (outcome !== "priced") {
    if (
      PREVIEW_COLUMNS.slice(1).some((column) => fields.get(column) !== null)
    ) {
      return Object.freeze({ status: "unavailable" });
    }
    switch (outcome) {
      case "price_unavailable":
        return Object.freeze({ status: "pricing-unavailable" });
      case "modality_not_permitted":
      case "duration_not_permitted":
      case "price_not_permitted":
        return Object.freeze({ status: "option-unavailable" });
      case "policy_unavailable":
        return Object.freeze({ status: "configuration-unavailable" });
      case "not_available":
        return Object.freeze({ status: "not-available" });
      default:
        return Object.freeze({ status: "unavailable" });
    }
  }
  const amounts = amountsOf(fields);
  const validity = fields.get("quote_validity_seconds");
  if (
    amounts === null ||
    !Number.isSafeInteger(validity) ||
    (validity as number) < 60 ||
    (validity as number) > 604800
  ) {
    return Object.freeze({ status: "unavailable" });
  }
  return Object.freeze({
    status: "priced",
    validitySeconds: validity as number,
    ...amounts,
  });
}

// ---------------------------------------------------------------------------
// The review page
// ---------------------------------------------------------------------------

type QueryValue = string | readonly string[] | undefined;

function single(value: QueryValue): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    return value;
  }
  return null;
}

export type RequestReviewQuery = {
  readonly referralId: string | null;
  // The chosen option ("modality-duration") and slot start; absent is null,
  // malformed is "invalid" (reported, never broadened).
  readonly option: ConsultationOption | "invalid" | null;
  readonly slotStart: string | "invalid" | null;
  // DEV-001 release 6 (pass 17b): the listed price shown with the choice
  // ("<minor>-<currency>"); absent is null, malformed is "invalid".
  readonly price: PriceSnapshot | "invalid" | null;
};

// The review page's own query values, checked: the Referral (required), the
// chosen option and, for a scheduled Request, the chosen slot start (DEV-001
// release 6, pass 17b: an ISO instant or the panel's UTC minute,
// "YYYYMMDDHHMM"), and the listed price shown with the choice.
export function requestReviewQueryOf(values: {
  readonly referral?: QueryValue;
  readonly option?: QueryValue;
  readonly slot?: QueryValue;
  readonly price?: QueryValue;
}): RequestReviewQuery {
  const referral = single(values.referral);
  const option = single(values.option);
  const slot = single(values.slot);
  const shown = single(values.price);
  let chosen: RequestReviewQuery["option"] = null;
  if (option !== undefined && option !== "") {
    const match = option === null ? null : OPTION.exec(option);
    chosen =
      match === null
        ? "invalid"
        : Object.freeze({
            modality: match[1],
            durationMinutes: Number(match[2]),
          });
    if (chosen !== "invalid" && !isDuration(chosen.durationMinutes)) {
      chosen = "invalid";
    }
  }
  let slotStart: RequestReviewQuery["slotStart"] = null;
  if (slot !== undefined && slot !== "") {
    slotStart =
      slot !== null && isTimestamp(slot)
        ? slot
        : (slotInstantOf(slot) ?? "invalid");
  }
  let price: RequestReviewQuery["price"] = null;
  if (shown !== undefined && shown !== "") {
    price = priceOf(shown) ?? "invalid";
  }
  return Object.freeze({
    referralId: isUuid(referral) ? referral : null,
    option: chosen,
    slotStart,
    price,
  });
}

// DEV-001 release 6 (pass 17b; decision register row 39): why the Review
// cannot send exactly the choice it was given. Nothing is ever substituted:
// the client is told and chooses again.
export type ReviewNotice =
  // No option, or a scheduled Request without its start.
  | { readonly kind: "incomplete" }
  // A malformed value in the address.
  | { readonly kind: "invalid" }
  // The option chosen is not one the database prices for the Referral now.
  | { readonly kind: "option-unavailable" }
  // The start chosen is no longer bookable.
  | { readonly kind: "slot-unavailable" }
  // The start could not be checked right now.
  | { readonly kind: "unverified" }
  // The listed price changed since it was shown.
  | {
      readonly kind: "price-changed";
      readonly from: PriceSnapshot;
      readonly to: PriceSnapshot;
    };

// DEV-001 pass 10 (PASS3 N-C12, C-PROF-1): the calendar date the Review
// page's slot calendar opens on (the profile's optional choice, "day"), a
// plain calendar date or null. It is only a view of the start times: it is
// never sent with a request, and the calendar uses it only when that date
// holds one of the start times the database answered.
export function reviewDayOf(values: {
  readonly day?: QueryValue;
}): string | null {
  const day = single(values.day);
  if (typeof day !== "string") {
    return null;
  }
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(day);
  if (match === null) {
    return null;
  }
  const [year, month, date] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const civil = new Date(Date.UTC(year, month - 1, date));
  return civil.getUTCFullYear() === year &&
    civil.getUTCMonth() === month - 1 &&
    civil.getUTCDate() === date
    ? day
    : null;
}

// The option's own query value.
export function optionValueOf(option: ConsultationOption): string {
  return `${option.modality}-${option.durationMinutes}`;
}

// One review row, read strictly, or null.
type ReviewRecord = {
  readonly name: string | null;
  readonly path: RequestPath | null;
  readonly requestId: string | null;
  readonly requestable: boolean;
  readonly messageMaximum: number | null;
};

function isMessageMaximum(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= MESSAGE_CEILING
  );
}

function readReviewRow(row: unknown, referralId: string): ReviewRecord | null {
  const review = readExact(row, REVIEW_COLUMNS);
  const name = review?.get("attorney_display_name");
  const path = review?.get("request_path");
  const requestId = review?.get("request_id");
  const requestable = review?.get("requestable");
  const maximum = review?.get("message_maximum_characters");
  if (
    review === null ||
    review.get("referral_id") !== referralId ||
    !(name === null || isName(name)) ||
    !(path === null || isOneOf(REQUEST_PATHS, path)) ||
    !(requestId === null || isUuid(requestId)) ||
    typeof requestable !== "boolean" ||
    (requestable && (requestId !== null || path === null)) ||
    !(maximum === null || isMessageMaximum(maximum))
  ) {
    return null;
  }
  return Object.freeze({
    name: name as string | null,
    path: path as RequestPath | null,
    requestId: requestId as string | null,
    requestable,
    messageMaximum: maximum as number | null,
  });
}

export type RequestReviewView =
  | { readonly status: "not-found" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | { readonly status: "requested"; readonly requestHref: string }
  | { readonly status: "not-requestable" }
  | {
      readonly status: "ready";
      readonly referralId: string;
      readonly attorneyName: string | null;
      readonly path: RequestPath;
      readonly options: readonly ConsultationOption[];
      // MVP-001 S6 PS-A3: the message maximum the database would apply now;
      // null: no message can be added.
      readonly messageMaximum: number | null;
      // DEV-001 release 6 (pass 17b): the Referral's attorney and
      // jurisdiction (client_referral_booking; null when unreadable).
      readonly booking: ReferralBooking | null;
      // The choice exactly as given: the option (when it is one the database
      // prices now), the start and the price shown with it.
      readonly option: ConsultationOption | null;
      readonly slotStart: string | null;
      readonly price: PriceSnapshot | null;
      // Why it cannot be sent as it is, or null when it can.
      readonly notice: ReviewNotice | null;
      // The database's quote for exactly that choice (null with a notice
      // that leaves nothing to price).
      readonly quote: QuoteView | null;
    };

const UNAVAILABLE_VIEW = Object.freeze({ status: "unavailable" } as const);
const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

function refusalOf(refusal: Refusal) {
  return refusal.status === "sign-in-required"
    ? Object.freeze({ status: "sign-in-required" } as const)
    : refusal.status === "denied"
      ? Object.freeze({ status: "denied" } as const)
      : UNAVAILABLE_VIEW;
}

// DEV-001 pass 3 (C-REQ-3; the design's "Your legal matter" panel): the
// client's own legal matter for one of their Referrals, the practice area of
// their latest revision of its Intake (client_referral_matter, under the
// review's own authorization), read after the review. Null whenever it
// cannot be read or says nothing; the review is shown without it. It never
// throws.
export const MATTER_COLUMNS = Object.freeze([
  "referral_id",
  "intake_id",
  "practice_area_name",
]);

export type ReferralMatter = {
  readonly intakeId: string;
  readonly practiceArea: string | null;
};

export async function resolveReviewMatter(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  referralId: unknown,
): Promise<ReferralMatter | null> {
  try {
    if (!isUuid(referralId)) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const matter = reads?.matter;
    if (matter === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => matter(referralId)));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const fields = readExact(rows[0], MATTER_COLUMNS);
    const intakeId = fields?.get("intake_id");
    const area = fields?.get("practice_area_name");
    if (
      fields === null ||
      fields.get("referral_id") !== referralId ||
      !isUuid(intakeId) ||
      !(
        area === null ||
        (typeof area === "string" && area.trim() !== "" && area.length <= 200)
      )
    ) {
      return null;
    }
    return Object.freeze({ intakeId, practiceArea: area as string | null });
  } catch {
    return null;
  }
}

// DEV-001 release 6 (pass 18b; AUDIT-journey-finance section 4 item 5): the
// response window a Request made now from one of the client's own Referrals
// would get (client_referral_response_window: the scheduling policy's
// instant_ or scheduled_request_response_window_seconds for the Referral's
// jurisdiction and path), read after the review under its own authorization,
// for the Review's "held while the attorney reviews" line. Null whenever it
// cannot be read, names another Referral or path, or no complete policy is
// selected: the Review then keeps its marked placeholder. Never a default.
// It never throws.
// DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 1 and 5): the read
// also answers the unpaid reservation (when the Referral's payment flow
// authorizes before the attorney decision: the path's reservation key, or the
// response window when that is unset; otherwise null) and the scheduled
// pre-slot interval (null on the instant path or when unset), for the
// Review's "Complete payment within" and "ending no later than" lines. Each
// is read strictly: a value out of its bounds refuses the whole read.
export const RESPONSE_WINDOW_COLUMNS = Object.freeze([
  "referral_id",
  "request_path",
  "response_window_seconds",
  "payment_reservation_seconds",
  "hold_pre_slot_interval_seconds",
]);

// The database's own bounds for a response window and a reservation
// (request_response_window, scheduling_optional_parameter: 1 second to 30
// days) and for the pre-slot interval (policy_parameters_approvable: 0 to 30
// days).
const RESPONSE_WINDOW_MAXIMUM = 2_592_000;

export type ReviewTiming = {
  readonly responseWindowSeconds: number;
  readonly reservationSeconds: number | null;
  readonly preSlotSeconds: number | null;
};

function boundedSeconds(value: unknown, minimum: number): number | null {
  return Number.isSafeInteger(value) &&
    (value as number) >= minimum &&
    (value as number) <= RESPONSE_WINDOW_MAXIMUM
    ? (value as number)
    : null;
}

export async function resolveReviewTiming(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  referralId: unknown,
  path: RequestPath,
): Promise<ReviewTiming | null> {
  try {
    if (!isUuid(referralId) || !isOneOf(REQUEST_PATHS, path)) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const responseWindow = reads?.responseWindow;
    if (responseWindow === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => responseWindow(referralId)));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const fields = readExact(rows[0], RESPONSE_WINDOW_COLUMNS);
    if (
      fields === null ||
      fields.get("referral_id") !== referralId ||
      fields.get("request_path") !== path
    ) {
      return null;
    }
    const seconds = boundedSeconds(fields.get("response_window_seconds"), 1);
    const reservation = fields.get("payment_reservation_seconds");
    const preSlot = fields.get("hold_pre_slot_interval_seconds");
    const reservationSeconds =
      reservation === null ? null : boundedSeconds(reservation, 1);
    const preSlotSeconds = preSlot === null ? null : boundedSeconds(preSlot, 0);
    if (
      seconds === null ||
      (reservation !== null && reservationSeconds === null) ||
      (preSlot !== null && preSlotSeconds === null) ||
      (path === "instant" && preSlot !== null)
    ) {
      return null;
    }
    return Object.freeze({
      responseWindowSeconds: seconds,
      reservationSeconds,
      preSlotSeconds,
    });
  } catch {
    return null;
  }
}

// DEV-001 release 6 staging fixes (P4, Model S): the latest response deadline
// a Request paid now for one of the client's own scheduled Referrals and the
// chosen start can get (client_referral_deadline_preview: the model at the
// listing reach), read under its own authorization for the Review's "They'll
// respond by … at the latest" line. The outcome is the model's (disabled
// when the jurisdiction does not configure it); the instant only when
// offered. Null whenever it cannot be read or names another Referral. It
// never throws.
export const DEADLINE_PREVIEW_COLUMNS = Object.freeze([
  "referral_id",
  "outcome",
  "model_s_latest",
]);

export const DEADLINE_PREVIEW_OUTCOMES = Object.freeze([
  "disabled",
  "policy_unavailable",
  "not_receiving",
  "not_offered",
  "offered",
] as const);

export type DeadlinePreview = {
  readonly outcome: (typeof DEADLINE_PREVIEW_OUTCOMES)[number];
  readonly latest: string | null;
};

export async function resolveDeadlinePreview(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  referralId: unknown,
  slotStart: unknown,
): Promise<DeadlinePreview | null> {
  try {
    if (
      !isUuid(referralId) ||
      typeof slotStart !== "string" ||
      !Number.isFinite(Date.parse(slotStart))
    ) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const deadlinePreview = reads?.deadlinePreview;
    if (deadlinePreview === undefined) {
      return null;
    }
    const rows = rowsOf(
      await attempt(() => deadlinePreview(referralId, slotStart)),
    );
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const fields = readExact(rows[0], DEADLINE_PREVIEW_COLUMNS);
    if (fields === null || fields.get("referral_id") !== referralId) {
      return null;
    }
    const outcome = fields.get("outcome");
    const latest = fields.get("model_s_latest");
    if (
      !isOneOf(DEADLINE_PREVIEW_OUTCOMES, outcome) ||
      (latest !== null &&
        (typeof latest !== "string" || !Number.isFinite(Date.parse(latest)))) ||
      (outcome === "offered") !== (latest !== null)
    ) {
      return null;
    }
    return Object.freeze({
      outcome,
      latest: latest === null ? null : new Date(latest).toISOString(),
    });
  } catch {
    return null;
  }
}

// DEV-001 release 6 staging fixes (P4; batch-1 gap b): for one of the
// client's own scheduled Requests still in the payment step, the response
// window and pre-slot interval a confirmation now would use and, under Model
// S, the latest deadline its attorney can get
// (client_request_response_preview), for the request page's "then they have
// up to … to respond, ending no later than …" line. Null whenever it cannot
// be read or names another Request. It never throws.
export const RESPONSE_PREVIEW_COLUMNS = Object.freeze([
  "request_id",
  "response_window_seconds",
  "hold_pre_slot_interval_seconds",
  "model_s_latest",
]);

export type RequestResponsePreview = {
  readonly responseWindowSeconds: number;
  readonly preSlotSeconds: number | null;
  readonly modelSLatest: string | null;
};

export async function resolveRequestResponsePreview(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  requestId: unknown,
): Promise<RequestResponsePreview | null> {
  try {
    if (!isUuid(requestId)) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const responsePreview = reads?.responsePreview;
    if (responsePreview === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => responsePreview(requestId)));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const fields = readExact(rows[0], RESPONSE_PREVIEW_COLUMNS);
    if (fields === null || fields.get("request_id") !== requestId) {
      return null;
    }
    const seconds = boundedSeconds(fields.get("response_window_seconds"), 1);
    const preSlot = fields.get("hold_pre_slot_interval_seconds");
    const preSlotSeconds = preSlot === null ? null : boundedSeconds(preSlot, 0);
    const latest = fields.get("model_s_latest");
    if (
      seconds === null ||
      (preSlot !== null && preSlotSeconds === null) ||
      (latest !== null &&
        (typeof latest !== "string" || !Number.isFinite(Date.parse(latest))))
    ) {
      return null;
    }
    return Object.freeze({
      responseWindowSeconds: seconds,
      preSlotSeconds,
      modelSLatest: latest === null ? null : new Date(latest).toISOString(),
    });
  } catch {
    return null;
  }
}

// DEV-001 release 6 staging fixes (P4, 4.6; the dual-zone line): the
// effective time zone of the attorney of the client's own Request or
// Referral (client_counterpart_time_zone), for the "(your time) · … for
// {first}" line. Null whenever it cannot be read, is not one zone or names
// no attorney. Display only; it never throws.
export async function resolveCounterpartZone(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  target: CounterpartTarget,
): Promise<string | null> {
  try {
    const id = "requestId" in target ? target.requestId : target.referralId;
    if (!isUuid(id)) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const counterpartZone = reads?.counterpartZone;
    if (counterpartZone === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => counterpartZone(target)));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const fields = readExact(rows[0], ["timezone_name"]);
    const zone = fields?.get("timezone_name");
    return isTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

// DEV-001 release 6 staging fixes (P4 completion, 4.5): why the client's own
// paid Request was not sent (client_request_not_sent_reason): not_offered (the
// scheduled start is no longer offered), no_length_fits (no full Talk Now
// fits) or other; null whenever it cannot be read. Display only; it never
// throws.
export const NOT_SENT_REASONS = Object.freeze([
  "not_offered",
  "no_length_fits",
  "other",
] as const);
export type NotSentReason = (typeof NOT_SENT_REASONS)[number];

export async function resolveNotSentReason(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  requestId: unknown,
): Promise<NotSentReason | null> {
  try {
    if (!isUuid(requestId)) {
      return null;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return null;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const notSentReason = reads?.notSentReason;
    if (notSentReason === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => notSentReason(requestId)));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const reason = readExact(rows[0], ["reason"])?.get("reason");
    return NOT_SENT_REASONS.find((entry) => entry === reason) ?? null;
  } catch {
    return null;
  }
}

export async function resolveReviewResponseWindow(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  referralId: unknown,
  path: RequestPath,
): Promise<number | null> {
  return (
    (await resolveReviewTiming(sources, referralId, path))
      ?.responseWindowSeconds ?? null
  );
}

export function requestPathFor(requestId: string): string {
  return `/client/requests/${requestId}`;
}

// The review of one of the verified client's own Referrals: the attorney,
// the path, the options the database prices now, the slot starts for a
// scheduled choice, and the derived quote for a complete choice.
export async function resolveRequestReview(
  sources: RequestSources,
  query: RequestReviewQuery,
): Promise<RequestReviewView> {
  try {
    if (query.referralId === null) {
      return NOT_FOUND;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return Object.freeze({ status: "sign-in-required" });
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return refusalOf(client);
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const referralId = query.referralId;
    const reviewRows = rowsOf(await attempt(() => reads.review(referralId)));
    if (reviewRows === null || reviewRows.length > 1) {
      return UNAVAILABLE_VIEW;
    }
    if (reviewRows.length === 0) {
      return NOT_FOUND;
    }
    const review = readReviewRow(reviewRows[0], referralId);
    if (review === null) {
      return UNAVAILABLE_VIEW;
    }
    const { name, path, requestId, requestable } = review;
    if (requestId !== null) {
      return Object.freeze({
        status: "requested",
        requestHref: requestPathFor(requestId),
      });
    }
    if (!requestable || path === null) {
      return Object.freeze({ status: "not-requestable" });
    }
    const optionRows = rowsOf(await attempt(() => reads.options(referralId)));
    if (optionRows === null || optionRows.length > MAX_OPTIONS) {
      return UNAVAILABLE_VIEW;
    }
    const options = readRows(optionRows, readOption);
    if (options === null) {
      return UNAVAILABLE_VIEW;
    }
    const booking = await referralBookingOf(reads, referralId);
    const base = {
      status: "ready" as const,
      referralId,
      attorneyName: name,
      path,
      options,
      messageMaximum: review.messageMaximum,
      booking,
    };
    const ready = (
      fields: {
        readonly option: ConsultationOption | null;
        readonly slotStart: string | null;
        readonly notice: ReviewNotice | null;
        readonly quote: QuoteView | null;
      },
      price: PriceSnapshot | null = null,
    ): RequestReviewView => Object.freeze({ ...base, ...fields, price });
    // DEV-001 release 6 (pass 17b): a malformed value is reported, never
    // broadened or replaced.
    if (
      query.option === "invalid" ||
      query.slotStart === "invalid" ||
      query.price === "invalid"
    ) {
      return ready({
        option: null,
        slotStart: null,
        notice: Object.freeze({ kind: "invalid" }),
        quote: null,
      });
    }
    const shownPrice = query.price;
    if (query.option === null) {
      return ready(
        {
          option: null,
          slotStart: null,
          notice: Object.freeze({ kind: "incomplete" }),
          quote: null,
        },
        shownPrice,
      );
    }
    const asked = query.option;
    const chosen =
      options.find(
        (entry) =>
          entry.modality === asked.modality &&
          entry.durationMinutes === asked.durationMinutes,
      ) ?? null;
    if (chosen === null) {
      return ready(
        {
          option: null,
          slotStart: query.slotStart,
          notice: Object.freeze({ kind: "option-unavailable" }),
          quote: null,
        },
        shownPrice,
      );
    }
    if (path === "instant" && query.slotStart !== null) {
      return ready({
        option: chosen,
        slotStart: null,
        notice: Object.freeze({ kind: "invalid" }),
        quote: null,
      });
    }
    let slotStart: string | null = null;
    if (path === "scheduled") {
      if (query.slotStart === null) {
        return ready(
          {
            option: chosen,
            slotStart: null,
            notice: Object.freeze({ kind: "incomplete" }),
            quote: null,
          },
          shownPrice,
        );
      }
      slotStart = new Date(query.slotStart).toISOString();
      const offered = await startOfferedFor(reads, booking, chosen, slotStart);
      if (offered !== true) {
        return ready(
          {
            option: chosen,
            slotStart,
            notice: Object.freeze({
              kind: offered === false ? "slot-unavailable" : "unverified",
            }),
            quote: null,
          },
          shownPrice,
        );
      }
    }
    const quote = readPreview(
      rowsOf(
        await attempt(() =>
          reads.preview({
            referralId,
            path,
            modality: chosen.modality,
            durationMinutes: chosen.durationMinutes,
            slotStart,
          }),
        ),
      ),
    );
    // The listed price shown with the choice must still be the price.
    if (
      shownPrice !== null &&
      quote.status === "priced" &&
      (quote.listedPriceMinor !== shownPrice.minor ||
        quote.currency !== shownPrice.currency)
    ) {
      return ready(
        {
          option: chosen,
          slotStart,
          notice: Object.freeze({
            kind: "price-changed",
            from: shownPrice,
            to: Object.freeze({
              minor: quote.listedPriceMinor,
              currency: quote.currency,
            }),
          }),
          quote,
        },
        shownPrice,
      );
    }
    return ready(
      { option: chosen, slotStart, notice: null, quote },
      shownPrice ??
        (quote.status === "priced"
          ? Object.freeze({
              minor: quote.listedPriceMinor,
              currency: quote.currency,
            })
          : null),
    );
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// ---------------------------------------------------------------------------
// Request creation (server action)
// ---------------------------------------------------------------------------

export type RequestActionState =
  | { readonly status: "idle" }
  | { readonly status: "created"; readonly requestId: string }
  | { readonly status: "invalid" }
  | { readonly status: "not-found" }
  | { readonly status: "intake-not-ready" }
  | { readonly status: "already-requested" }
  | { readonly status: "slot-unavailable" }
  // DEV-001 release 6 staging fixes (P4): the Talk Now length chosen no
  // longer fits before the attorney's next commitment; nothing was sent.
  | { readonly status: "length-unavailable"; readonly durationMinutes: number }
  // DEV-001 release 6 (pass 17b; decision register row 39): the price shown
  // is no longer the price; nothing was sent.
  | { readonly status: "price-changed" }
  | { readonly status: "not-available" }
  // DEV-001 release 6 staging fixes (D-B): the legal matter is not in a
  // practice area the attorney is approved for here; nothing was sent.
  | { readonly status: "matter-mismatch" }
  | { readonly status: "option-unavailable" }
  | { readonly status: "pricing-unavailable" }
  | { readonly status: "configuration-unavailable" }
  | { readonly status: "message-not-permitted" }
  | { readonly status: "message-too-long" }
  | { readonly status: "cap-reached" }
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 3, 4, 9 and 12):
  // the client's own unpaid Request or open Talk Now (named, so the copy
  // links to it), an overlap with the client's own time, and payments that
  // could not open at Send (the new Request was withdrawn).
  | { readonly status: "payment-pending"; readonly requestId: string }
  | { readonly status: "talk-now-open"; readonly requestId: string }
  | { readonly status: "client-overlap" }
  | { readonly status: "payments-unavailable" }
  | { readonly status: "outcome-unknown" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export const INITIAL_REQUEST_STATE: RequestActionState = Object.freeze({
  status: "idle",
});

type PlainStatus = Exclude<
  RequestActionState["status"],
  "created" | "payment-pending" | "talk-now-open"
>;

const STATE = (status: PlainStatus) =>
  Object.freeze({ status }) as RequestActionState;

// Each named field at most once and as text; optional fields may be absent.
// A repeated or non-text field answers null. Other names are not read.
function strictFields(
  formData: FormData,
  required: readonly string[],
  optional: readonly string[],
): ReadonlyMap<string, string> | null {
  const fields = new Map<string, string>();
  for (const name of [...required, ...optional]) {
    const values = formData.getAll(name);
    if (values.length === 0 && optional.includes(name)) {
      continue;
    }
    const [value] = values;
    if (values.length !== 1 || typeof value !== "string") {
      return null;
    }
    fields.set(name, value);
  }
  return fields;
}

function createAnswerOf(answer: unknown): CreateAnswer {
  const kind = readExact(answer, ["kind"])?.get("kind");
  if (kind === "rejected" || kind === "unreadable") {
    return Object.freeze({ kind });
  }
  const fields = readExact(answer, ["kind", "outcome", "requestId", "problem"]);
  const outcome = fields?.get("outcome");
  const requestId = fields?.get("requestId");
  const problem = fields?.get("problem");
  if (
    fields?.get("kind") !== "answer" ||
    !isOneOf(CREATE_OUTCOMES, outcome) ||
    !(requestId === null || typeof requestId === "string") ||
    !(problem === null || typeof problem === "string")
  ) {
    return Object.freeze({ kind: "unreadable" });
  }
  return Object.freeze({ kind: "answer", outcome, requestId, problem });
}

// The environment binding before a write: true when the database's own
// record matches the server-side setting.
async function environmentBound(
  sources: RequestSources,
  reads: RequestReads,
): Promise<boolean> {
  const binding = bindEnvironment(
    rowsOf(await attempt(() => reads.environmentIdentity())),
    sources.environment(),
  );
  return binding !== "unrecorded" && binding !== "mismatch";
}

// The optional message as the client typed it: a browser submits a
// textarea's line breaks as CRLF, read back as LF; an empty or blank entry is
// no message. Null for a message the form did not send.
export function submittedMessage(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const message = value.replaceAll("\r\n", "\n");
  return message.trim() === "" ? null : message;
}

// Creates a Consultation Request from one of the client's own Referrals
// through the database's own function and reports only its fixed outcome.
// The submitted values are checked first (each once, of its own form); the
// database decides everything again, the price included. A message is
// checked here against the maximum the database reports for the Referral
// now, before anything is written (MVP-001 S6 PS-A3).
export async function createConsultationRequest(
  sources: RequestSources,
  formData: unknown,
): Promise<RequestActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return STATE("unavailable");
    }
    // DEV-001 release 6 (pass 17b): and the listed price and the total the
    // Review showed ("<minor>-<currency>"), which must still be the
    // database's quote when the request is made.
    const fields = strictFields(
      formData,
      ["referral", "path", "modality", "duration", "price", "total"],
      ["slot", "message"],
    );
    if (fields === null) {
      return STATE("invalid");
    }
    const referralId = fields.get("referral");
    const path = fields.get("path");
    const modality = fields.get("modality");
    const duration = fields.get("duration");
    const slot = fields.get("slot") ?? null;
    const message = submittedMessage(fields.get("message"));
    const shownPrice = priceOf(fields.get("price"));
    const shownTotal = priceOf(fields.get("total"));
    const durationMinutes =
      duration !== undefined && /^[1-9][0-9]{0,3}$/.test(duration)
        ? Number(duration)
        : null;
    if (
      !isUuid(referralId) ||
      !isOneOf(REQUEST_PATHS, path) ||
      typeof modality !== "string" ||
      !MODALITY.test(modality) ||
      durationMinutes === null ||
      !isDuration(durationMinutes) ||
      (path === "scheduled" && (slot === null || !isTimestamp(slot))) ||
      (path === "instant" && slot !== null) ||
      shownPrice === null ||
      shownTotal === null ||
      shownPrice.currency !== shownTotal.currency
    ) {
      return STATE("invalid");
    }
    if (message !== null && messageLength(message) > MESSAGE_CEILING) {
      return STATE("message-too-long");
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return STATE(client.status);
    }
    const reads = await portFrom(sources.reads);
    const writes = await portFrom(sources.writes);
    if (reads === null || writes === null) {
      return STATE("unavailable");
    }
    if (message !== null) {
      const reviewRows = rowsOf(await attempt(() => reads.review(referralId)));
      if (reviewRows === null || reviewRows.length > 1) {
        return STATE("unavailable");
      }
      if (reviewRows.length === 0) {
        return STATE("not-found");
      }
      const review = readReviewRow(reviewRows[0], referralId);
      if (review === null) {
        return STATE("unavailable");
      }
      if (review.messageMaximum === null) {
        return STATE("message-not-permitted");
      }
      if (messageLength(message) > review.messageMaximum) {
        return STATE("message-too-long");
      }
    }
    // DEV-001 release 6 (pass 17b; decision register row 39): exactly the
    // start chosen must still be bookable, and the price shown still the
    // price, or nothing is sent (the client is told and chooses again; no
    // other time or price is ever substituted). The database decides
    // everything again when the Request is created.
    if (path === "scheduled" && slot !== null) {
      const offered = await startOfferedFor(
        reads,
        await referralBookingOf(reads, referralId),
        { modality, durationMinutes },
        slot,
      );
      if (offered === false) {
        return STATE("slot-unavailable");
      }
      if (offered === null) {
        return STATE("unavailable");
      }
    }
    const current = readPreview(
      rowsOf(
        await attempt(() =>
          reads.preview({
            referralId,
            path,
            modality,
            durationMinutes,
            slotStart: slot,
          }),
        ),
      ),
    );
    if (current.status !== "priced") {
      return current.status === "pricing-unavailable"
        ? STATE("pricing-unavailable")
        : current.status === "option-unavailable"
          ? STATE("option-unavailable")
          : current.status === "configuration-unavailable"
            ? STATE("configuration-unavailable")
            : current.status === "not-available"
              ? STATE("not-available")
              : STATE("unavailable");
    }
    if (
      current.listedPriceMinor !== shownPrice.minor ||
      current.totalMinor !== shownTotal.minor ||
      current.currency !== shownPrice.currency
    ) {
      return STATE("price-changed");
    }
    if (!(await environmentBound(sources, reads))) {
      return STATE("unavailable");
    }
    const answer = createAnswerOf(
      await attempt(() =>
        writes.createRequest({
          referralId,
          path,
          modality,
          durationMinutes,
          slotStart: slot,
          message,
        }),
      ),
    );
    if (answer.kind === "rejected") {
      return STATE("unavailable");
    }
    if (answer.kind === "unreadable") {
      return STATE("outcome-unknown");
    }
    switch (answer.outcome) {
      case "created":
        if (!isUuid(answer.requestId)) {
          return STATE("outcome-unknown");
        }
        await drained(sources, answer.requestId);
        return Object.freeze({
          status: "created",
          requestId: answer.requestId,
        });
      case "invalid":
        return STATE("invalid");
      case "not_found":
        return STATE("not-found");
      case "intake_not_ready":
        return STATE("intake-not-ready");
      case "already_requested":
        return STATE("already-requested");
      case "not_available":
        if (answer.problem === LENGTH_FIT_PROBLEM && path === "instant") {
          return Object.freeze({
            status: "length-unavailable",
            durationMinutes,
          });
        }
        return answer.problem !== null && SLOT_PROBLEMS.includes(answer.problem)
          ? STATE("slot-unavailable")
          : answer.problem === MATTER_MISMATCH_PROBLEM
            ? STATE("matter-mismatch")
            : answer.problem === CLIENT_OVERLAP_PROBLEM
              ? STATE("client-overlap")
              : STATE("not-available");
      case "payment_pending":
      case "talk_now_open":
        return isUuid(answer.requestId)
          ? Object.freeze({
              status:
                answer.outcome === "payment_pending"
                  ? "payment-pending"
                  : "talk-now-open",
              requestId: answer.requestId,
            })
          : STATE("outcome-unknown");
      case "too_late":
        return STATE("slot-unavailable");
      case "price_unavailable":
        return STATE("pricing-unavailable");
      case "price_not_permitted":
      case "duration_not_permitted":
      case "modality_not_permitted":
        return STATE("option-unavailable");
      case "policy_unavailable":
        return STATE("configuration-unavailable");
      case "message_not_permitted":
        return STATE("message-not-permitted");
      case "message_too_long":
        return STATE("message-too-long");
      case "cap_reached":
        return STATE("cap-reached");
      default:
        return STATE("outcome-unknown");
    }
  } catch {
    return STATE("unavailable");
  }
}

// ---------------------------------------------------------------------------
// One Request
// ---------------------------------------------------------------------------

export type ConsultationRequestRecord = {
  readonly id: string;
  readonly state: RequestState;
  // The database's own flag: an undecided Request whose deadline, quote or
  // Hold expiry has passed (the expiry has not been recorded yet).
  readonly expiredDue: boolean;
  readonly path: RequestPath;
  readonly attorneyName: string | null;
  readonly modality: string;
  readonly durationMinutes: number | null;
  readonly slotStart: string | null;
  readonly slotEnd: string | null;
  readonly responseDeadline: string | null;
  readonly createdAt: string;
  readonly amounts: QuoteAmounts | null;
  readonly quoteValidUntil: string | null;
  // MVP-001 S6 PS-A3: the client's own message, plain text.
  readonly message: string | null;
};

function readRequest(row: unknown): ConsultationRequestRecord | null {
  const fields = readExact(row, REQUEST_COLUMNS);
  if (fields === null) {
    return null;
  }
  const id = fields.get("request_id");
  const state = fields.get("state");
  const expiredDue = fields.get("expired_due");
  const path = fields.get("request_path");
  const name = fields.get("attorney_display_name");
  const modality = fields.get("requested_modality");
  const duration = fields.get("duration_minutes");
  const slotStart = fields.get("slot_start_at");
  const slotEnd = fields.get("slot_end_at");
  const deadline = fields.get("response_deadline_at");
  const createdAt = fields.get("created_at");
  const quoteValidUntil = fields.get("quote_valid_until");
  const message = fields.get("client_message");
  const amountFields = [
    "attorney_listed_price_minor",
    "client_fee_minor",
    "tax_or_other_required_fee_minor",
    "total_client_amount_minor",
    "currency_code",
  ];
  const noQuote = amountFields.every((column) => fields.get(column) === null);
  const amounts = noQuote ? null : amountsOf(fields);
  if (
    !isUuid(id) ||
    !isOneOf(REQUEST_STATES, state) ||
    typeof expiredDue !== "boolean" ||
    (expiredDue && !isOneOf(UNDECIDED_STATES, state)) ||
    !isOneOf(REQUEST_PATHS, path) ||
    !(name === null || isName(name)) ||
    typeof modality !== "string" ||
    !MODALITY.test(modality) ||
    !(duration === null || isDuration(duration)) ||
    !(slotStart === null || isTimestamp(slotStart)) ||
    !(slotEnd === null || isTimestamp(slotEnd)) ||
    (slotStart === null) !== (slotEnd === null) ||
    (path === "instant" && slotStart !== null) ||
    !(deadline === null || isTimestamp(deadline)) ||
    !isTimestamp(createdAt) ||
    !(quoteValidUntil === null || isTimestamp(quoteValidUntil)) ||
    (!noQuote && amounts === null) ||
    !(
      message === null ||
      (typeof message === "string" &&
        message.trim() !== "" &&
        messageLength(message) <= MESSAGE_CEILING)
    )
  ) {
    return null;
  }
  return Object.freeze({
    id,
    state,
    expiredDue,
    path,
    attorneyName: name,
    modality,
    durationMinutes: duration,
    slotStart,
    slotEnd,
    responseDeadline: deadline,
    createdAt,
    amounts: amounts === null ? null : Object.freeze(amounts),
    quoteValidUntil,
    message: message as string | null,
  });
}

// The state to show: an undecided Request the database reports as past its
// deadline is shown expired (the browser never decides this).
export type DisplayState = RequestState;

export type RequestView =
  | { readonly status: "not-found" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly request: ConsultationRequestRecord;
      readonly displayState: DisplayState;
      readonly withdrawable: boolean;
    };

export async function resolveConsultationRequest(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  requestId: unknown,
): Promise<RequestView> {
  try {
    if (!isUuid(requestId)) {
      return NOT_FOUND;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return Object.freeze({ status: "sign-in-required" });
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return refusalOf(client);
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(await attempt(() => reads.request(requestId)));
    if (rows === null || rows.length > 1) {
      return UNAVAILABLE_VIEW;
    }
    if (rows.length === 0) {
      return NOT_FOUND;
    }
    const request = readRequest(rows[0]);
    if (request === null || request.id !== requestId) {
      return UNAVAILABLE_VIEW;
    }
    return Object.freeze({
      status: "ready",
      request,
      displayState: request.expiredDue ? "expired" : request.state,
      withdrawable:
        !request.expiredDue && isOneOf(UNDECIDED_STATES, request.state),
    });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// ---------------------------------------------------------------------------
// The attorney's decision, as the client sees it (MVP-001 S8)
// ---------------------------------------------------------------------------

export const DECISION_COLUMNS = Object.freeze([
  "request_id",
  "state",
  "decided_at",
  "ended_reason",
  "consultation_id",
  "consultation_state",
  "booking_starts_at",
  "booking_ends_at",
  "intake_id",
]);

// How a Request ended, for the client: declined by the attorney, expired at
// its server deadline, withdrawn by the client, could not go ahead (the
// attorney could not take it at the decision point; PM row 38) or not sent
// (it expired before it reached the attorney).
export const ENDED_REASONS = Object.freeze([
  "declined",
  "expired",
  "withdrawn",
  "could_not_proceed",
  // DEV-001 release 6 staging fixes (20261220110000, CORRECTIONS-SPEC item
  // 6): an expired Request that never reached the attorney (its payment was
  // not confirmed in time, or it was ended not sent at the confirmation).
  "not_sent",
] as const);
export type EndedReason = (typeof ENDED_REASONS)[number];

// The Consultation lifecycle (DM section 2.4).
export const CONSULTATION_STATES = Object.freeze([
  "created",
  "scheduled",
  "ready",
  "live",
  "completed",
  "cancelled",
  "no_show",
  "technical_failure",
] as const);
export type ConsultationState = (typeof CONSULTATION_STATES)[number];

export type RequestDecision = {
  readonly id: string;
  readonly state: RequestState;
  readonly decidedAt: string | null;
  readonly endedReason: EndedReason | null;
  // MVP-001 S9: the Consultation, to open the client's consultation page.
  readonly consultationId: string | null;
  readonly consultationState: ConsultationState | null;
  readonly bookingStart: string | null;
  readonly bookingEnd: string | null;
  // The client's own Intake, to select an attorney again after a decline.
  readonly intakeId: string;
};

function readDecision(row: unknown): RequestDecision | null {
  const fields = readExact(row, DECISION_COLUMNS);
  if (fields === null) {
    return null;
  }
  const id = fields.get("request_id");
  const state = fields.get("state");
  const decidedAt = fields.get("decided_at");
  const endedReason = fields.get("ended_reason");
  const consultationId = fields.get("consultation_id");
  const consultationState = fields.get("consultation_state");
  const bookingStart = fields.get("booking_starts_at");
  const bookingEnd = fields.get("booking_ends_at");
  const intakeId = fields.get("intake_id");
  if (
    !isUuid(id) ||
    !isOneOf(REQUEST_STATES, state) ||
    !(decidedAt === null || isTimestamp(decidedAt)) ||
    (decidedAt !== null) !== (state === "accepted" || state === "declined") ||
    !(endedReason === null || isOneOf(ENDED_REASONS, endedReason)) ||
    (endedReason !== null) !==
      (state === "declined" || state === "expired" || state === "cancelled") ||
    !(consultationId === null || isUuid(consultationId)) ||
    (consultationId !== null && state !== "accepted") ||
    !(
      consultationState === null ||
      isOneOf(CONSULTATION_STATES, consultationState)
    ) ||
    (consultationState === null) !== (consultationId === null) ||
    !(bookingStart === null || isTimestamp(bookingStart)) ||
    !(bookingEnd === null || isTimestamp(bookingEnd)) ||
    (bookingStart === null) !== (bookingEnd === null) ||
    (bookingStart !== null && consultationId === null) ||
    !isUuid(intakeId)
  ) {
    return null;
  }
  return Object.freeze({
    id,
    state,
    decidedAt,
    endedReason: endedReason as EndedReason | null,
    consultationId: consultationId as string | null,
    consultationState: consultationState as ConsultationState | null,
    bookingStart,
    bookingEnd,
    intakeId,
  });
}

export type RequestDecisionView =
  | { readonly status: "ready"; readonly decision: RequestDecision }
  | { readonly status: "not-found" }
  | { readonly status: "unavailable" };

// The decision on one of the client's own Requests. Called after the Request
// itself was shown, for the same request id; another client's or an unknown
// Request is not found.
export async function resolveRequestDecision(
  sources: Pick<RequestSources, "session" | "clientIntake" | "reads">,
  requestId: unknown,
): Promise<RequestDecisionView> {
  try {
    if (!isUuid(requestId)) {
      return NOT_FOUND;
    }
    const session = await resolveSession(sources.session);
    if (session.status !== "authenticated") {
      return UNAVAILABLE_VIEW;
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return UNAVAILABLE_VIEW;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(await attempt(() => reads.decision(requestId)));
    if (rows === null || rows.length > 1) {
      return UNAVAILABLE_VIEW;
    }
    if (rows.length === 0) {
      return NOT_FOUND;
    }
    const decision = readDecision(rows[0]);
    if (decision === null || decision.id !== requestId) {
      return UNAVAILABLE_VIEW;
    }
    return Object.freeze({ status: "ready", decision });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// ---------------------------------------------------------------------------
// Withdrawal (server action)
// ---------------------------------------------------------------------------

export type WithdrawActionState =
  | { readonly status: "idle" }
  | { readonly status: "withdrawn" }
  | { readonly status: "expired" }
  | { readonly status: "not-withdrawable" }
  | { readonly status: "not-found" }
  | { readonly status: "invalid" }
  | { readonly status: "outcome-unknown" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export const INITIAL_WITHDRAW_STATE: WithdrawActionState = Object.freeze({
  status: "idle",
});

const WITHDRAW_STATE = (status: WithdrawActionState["status"]) =>
  Object.freeze({ status }) as WithdrawActionState;

function withdrawAnswerOf(answer: unknown): WithdrawAnswer {
  const kind = readExact(answer, ["kind"])?.get("kind");
  if (kind === "rejected" || kind === "unreadable") {
    return Object.freeze({ kind });
  }
  const fields = readExact(answer, ["kind", "outcome"]);
  const outcome = fields?.get("outcome");
  if (
    fields?.get("kind") !== "answer" ||
    !isOneOf(WITHDRAW_OUTCOMES, outcome)
  ) {
    return Object.freeze({ kind: "unreadable" });
  }
  return Object.freeze({ kind: "answer", outcome });
}

export async function withdrawConsultationRequest(
  sources: RequestSources,
  formData: unknown,
): Promise<WithdrawActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return WITHDRAW_STATE("unavailable");
    }
    const fields = strictFields(formData, ["request"], []);
    const requestId = fields?.get("request");
    if (fields === null || !isUuid(requestId)) {
      return WITHDRAW_STATE("invalid");
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return WITHDRAW_STATE(client.status);
    }
    const reads = await portFrom(sources.reads);
    const writes = await portFrom(sources.writes);
    if (reads === null || writes === null) {
      return WITHDRAW_STATE("unavailable");
    }
    if (!(await environmentBound(sources, reads))) {
      return WITHDRAW_STATE("unavailable");
    }
    const answer = withdrawAnswerOf(
      await attempt(() => writes.withdrawRequest(requestId)),
    );
    if (answer.kind === "rejected") {
      return WITHDRAW_STATE("unavailable");
    }
    if (answer.kind === "unreadable") {
      return WITHDRAW_STATE("outcome-unknown");
    }
    switch (answer.outcome) {
      case "withdrawn":
        await drained(sources, requestId);
        return WITHDRAW_STATE("withdrawn");
      case "expired":
        return WITHDRAW_STATE("expired");
      case "not_withdrawable":
        return WITHDRAW_STATE("not-withdrawable");
      case "not_found":
        return WITHDRAW_STATE("not-found");
      case "invalid":
        return WITHDRAW_STATE("invalid");
      default:
        return WITHDRAW_STATE("outcome-unknown");
    }
  } catch {
    return WITHDRAW_STATE("unavailable");
  }
}

// ---------------------------------------------------------------------------
// The Requests of one Intake
// ---------------------------------------------------------------------------

export type IntakeRequestAttempt = {
  readonly ordinal: number;
  readonly referralId: string;
  readonly requestId: string | null;
  // The state to show (expired when the database reports it due), or null
  // when no Request was made.
  readonly displayState: RequestState | null;
  readonly requestable: boolean;
};

export type IntakeRequestsView =
  | { readonly status: "unavailable" }
  | { readonly status: "not-found" }
  | {
      readonly status: "ready";
      readonly attempts: readonly IntakeRequestAttempt[];
    };

function readIntakeRequest(row: unknown): IntakeRequestAttempt | null {
  const fields = readExact(row, INTAKE_REQUEST_COLUMNS);
  if (fields === null) {
    return null;
  }
  const ordinal = fields.get("attempt_ordinal");
  const referralId = fields.get("referral_id");
  const requestId = fields.get("request_id");
  const state = fields.get("state");
  const expiredDue = fields.get("expired_due");
  const requestable = fields.get("requestable");
  const none = requestId === null;
  if (
    !Number.isSafeInteger(ordinal) ||
    (ordinal as number) < 1 ||
    !isUuid(referralId) ||
    !(none || isUuid(requestId)) ||
    (none
      ? state !== null || expiredDue !== null
      : !isOneOf(REQUEST_STATES, state) || typeof expiredDue !== "boolean") ||
    typeof requestable !== "boolean" ||
    (requestable && !none)
  ) {
    return null;
  }
  return Object.freeze({
    ordinal: ordinal as number,
    referralId,
    requestId: none ? null : (requestId as string),
    displayState: none
      ? null
      : expiredDue === true
        ? "expired"
        : (state as RequestState),
    requestable,
  });
}

// The attempts of one of the verified client's own Intakes with the Request
// made from each, in order.
export async function resolveIntakeRequests(
  sources: Pick<RequestSources, "clientIntake" | "reads">,
  intakeId: unknown,
): Promise<IntakeRequestsView> {
  try {
    const intake = await verifiedClientIntakeOf(sources.clientIntake, intakeId);
    if (!("client" in intake)) {
      return intake.status === "not-found" ? NOT_FOUND : UNAVAILABLE_VIEW;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE_VIEW;
    }
    const rows = rowsOf(
      await attempt(() => reads.intakeRequests(intake.intakeId)),
    );
    if (rows === null || rows.length > MAX_ATTEMPTS) {
      return UNAVAILABLE_VIEW;
    }
    const attempts = readRows(rows, readIntakeRequest);
    if (
      attempts === null ||
      attempts.some((entry, index) => entry.ordinal !== index + 1)
    ) {
      return UNAVAILABLE_VIEW;
    }
    return Object.freeze({ status: "ready", attempts });
  } catch {
    return UNAVAILABLE_VIEW;
  }
}

// The review page address for a Referral.
export function requestReviewPathFor(referralId: string): string {
  return `/client/requests/new?referral=${referralId}`;
}
