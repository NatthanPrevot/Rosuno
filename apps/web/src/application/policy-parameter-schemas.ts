// Policy parameter schemas (DEV-001 release 4, pass 15b; UX plan package 4,
// HOSTED-UX-AUDIT S3 and S4).
//
// Pure and dependency-free apart from the notification vocabulary. For every
// policy type the database validates before approval
// (policy_parameters_approvable, 20261203050000, and the validators it calls),
// one descriptor per type and scope mirrors that validator: the keys, their
// types, bounds, presence (required, optional or nullable), vocabularies,
// list limits and the rules across keys. parameterProblems answers, for a
// parameters object, what the validator would refuse, each problem at the
// key it concerns; parametersApprovable is true exactly when there is none.
// A type with no validator (payment, cancellation, refund, retention,
// reporting, governance, ...) has no descriptor: the database approves any
// object for it, and the editor says its settings are not defined yet.
//
// The mirror is an aid for the editor and the summaries, never the
// authority: approval still runs the database's own validator, and a parity
// proof (dev-001-policy-parameters-db-proof.mjs) runs the development test
// definitions and their variants through both so the two cannot drift.
// Nothing here holds a policy value: no default, no example, no seed. The
// labels name what each key is; they decide nothing.
//
// The conversions below turn the editor's words into stored values with
// exact string arithmetic (never floating point): an amount in major units
// into minor units using the currency's own number of decimal places, a
// percentage into whole basis points, and a duration into seconds.

import { NOTIFICATION_TYPES } from "./notifications.ts";

export type Presence = "required" | "optional" | "nullable";
export type Unit = "seconds" | "minutes" | "days" | "count" | "characters";

export type SelectOption = { readonly value: string; readonly label: string };

// A path from the parameters object to one key.
export type Path = readonly string[];

type Base = {
  readonly key: string;
  readonly label: string;
  readonly hint?: string;
};

export type FieldNode =
  | (Base & {
      readonly kind: "integer";
      readonly presence: Presence;
      readonly min: number;
      readonly max: number;
      readonly unit: Unit;
      // Read as JSON.parse reads it, as a safe integer (eligibility).
      readonly safe?: true;
      readonly nullLabel?: string;
      // DEV-001 release 6 staging fixes (P4): only these values (a choice).
      readonly choices?: readonly number[];
    })
  | (Base & {
      readonly kind: "money";
      readonly presence: Presence;
      readonly min: number;
      readonly max: number;
      // Where the currency of the amount is, from the parameters' top.
      readonly currency: Path;
      readonly safe?: true;
      readonly nullLabel?: string;
    })
  | (Base & {
      readonly kind: "percent";
      readonly presence: "required";
    })
  | (Base & {
      readonly kind: "boolean";
      readonly presence: "required";
      readonly yes: string;
      readonly no: string;
    })
  | (Base & {
      readonly kind: "select";
      readonly presence: "required";
      readonly options: readonly SelectOption[];
    })
  | (Base & {
      readonly kind: "currency";
      readonly presence: "required" | "nullable";
      readonly nullLabel?: string;
    })
  | (Base & {
      readonly kind: "text";
      readonly presence: "nullable";
      readonly max: number;
      readonly nullLabel?: string;
    })
  | (Base & { readonly kind: "constant"; readonly value: string })
  | (Base & {
      // Codes in the shape of the pattern, entered as names.
      readonly kind: "codes";
      readonly presence: "required" | "optional";
      readonly minItems: number;
      readonly maxItems: number | null;
      readonly pattern: RegExp;
      readonly maxLength: number;
      readonly itemLabel: string;
    })
  | (Base & {
      // Non-blank strings as the source reports them.
      readonly kind: "statuses";
      readonly presence: "required";
      readonly minItems: number;
      readonly itemLabel: string;
    })
  | (Base & {
      // Values of a fixed vocabulary.
      readonly kind: "multi";
      readonly presence: "optional";
      readonly vocabulary: "notification_types";
      readonly options: readonly string[];
    })
  | (Base & {
      readonly kind: "numbers";
      readonly presence: "required" | "optional";
      readonly minItems: number;
      readonly maxItems: number | null;
      readonly itemMin: number;
      readonly itemMax: number;
      readonly unit: Unit;
      readonly itemLabel: string;
    })
  | (Base & {
      readonly kind: "group";
      readonly presence: "required";
      readonly fields: readonly FieldNode[];
      // An amount component (percentage, fixed amount, minimum and maximum): shown on one line in the summary.
      readonly layout?: "component";
    })
  | (Base & {
      // The practice-area request requirements (one custom structure).
      readonly kind: "requests";
    })
  | (Base & {
      // DEV-001 release 6 staging fixes (P4): a weekly schedule of local
      // time spans, {"mon": [["08:00", "20:00"]], ...} (the response hours).
      readonly kind: "weekly_spans";
      readonly presence: "optional";
    });

export type Rule =
  | {
      readonly kind: "order";
      readonly low: Path;
      readonly high: Path;
      readonly message: string;
    }
  | {
      readonly kind: "disjoint";
      readonly a: Path;
      readonly b: Path;
      readonly message: string;
    }
  | {
      readonly kind: "needs";
      readonly when: readonly Path[];
      readonly then: Path;
      readonly message: string;
    };

export type ParameterSchema = {
  readonly typeCode: string;
  // "platform": the jurisdiction-free scope only; "jurisdiction": a
  // jurisdiction's scope only; "any": both.
  readonly scope: "platform" | "jurisdiction" | "any";
  readonly title: string;
  // Other keys are allowed (and kept as they are).
  readonly open: boolean;
  readonly fields: readonly FieldNode[];
  readonly rules: readonly Rule[];
};

export type ProblemKind = "missing" | "invalid" | "extra";

export type Problem = {
  readonly path: Path;
  readonly kind: ProblemKind;
  readonly message: string;
};

// ---------------------------------------------------------------------------
// Vocabularies the validators accept (their own words, never a choice)
// ---------------------------------------------------------------------------

export const ROUNDING_OPTIONS: readonly SelectOption[] = Object.freeze([
  { value: "half_up", label: "Round half up (half away from zero)" },
  { value: "half_even", label: "Round half to even" },
  { value: "down", label: "Round down" },
  { value: "up", label: "Round up" },
]);

export const AUTHORIZATION_OPTIONS: readonly SelectOption[] = Object.freeze([
  { value: "before_attorney_decision", label: "Before the attorney decides" },
  { value: "at_attorney_acceptance", label: "When the attorney accepts" },
]);

export const CAPTURE_OPTIONS: readonly SelectOption[] = Object.freeze([
  { value: "at_authorization", label: "When the payment is authorized" },
  { value: "at_attorney_acceptance", label: "When the attorney accepts" },
  { value: "at_consultation_start", label: "When the consultation starts" },
  {
    value: "at_consultation_completion",
    label: "When the consultation is completed",
  },
]);

export const CONSULTATION_CREATION_OPTIONS: readonly SelectOption[] =
  Object.freeze([
    { value: "attorney_acceptance", label: "When the attorney accepts" },
    {
      value: "attorney_acceptance_and_payment_authorized",
      label: "When the attorney accepts and the payment is authorized",
    },
    {
      value: "attorney_acceptance_and_payment_captured",
      label: "When the attorney accepts and the payment is captured",
    },
    {
      value: "attorney_acceptance_and_engagement_effective",
      label: "When the attorney accepts and the engagement is effective",
    },
  ]);

export const ENGAGEMENT_EFFECTIVE_OPTIONS: readonly SelectOption[] =
  Object.freeze([
    { value: "at_request", label: "When the client sends the request" },
    { value: "at_attorney_acceptance", label: "When the attorney accepts" },
    { value: "at_payment_capture", label: "When the payment is captured" },
    { value: "at_consultation_start", label: "When the consultation starts" },
  ]);

const LOWER_CODE_63 = /^[a-z][a-z0-9_]{1,63}$/;
const LOWER_CODE_31 = /^[a-z][a-z0-9_]{1,31}$/;
export const REQUEST_KEY = /^[a-z][a-z0-9_]{1,39}$/;
const CURRENCY = /^[A-Z]{3}$/;
const MONEY_MAX = 1000000000000;
const SAFE_MAX = Number.MAX_SAFE_INTEGER;

// The practice-area request ceilings (fixed technical bounds of the
// validator, not policy values).
export const REQUEST_LIMITS = Object.freeze({
  questions: 20,
  acknowledgments: 10,
  documents: 5,
  areas: 500,
  labelMax: 200,
  helpMax: 500,
  answerMax: 4000,
  acknowledgmentMax: 1000,
});

export const PRACTICE_AREA_REQUEST_SCHEMA = "rosuno.practice_area_request.v1";
export const ELIGIBILITY_SCHEMA = "rosuno.attorney_eligibility.v1";
export const PROFILE_PHOTO_SCHEMA = "rosuno.profile_photo.v1";

// ---------------------------------------------------------------------------
// The descriptors
// ---------------------------------------------------------------------------

function component(key: string, label: string): FieldNode {
  return {
    kind: "group",
    key,
    label,
    // How pricing_component_minor (20261122020000) combines the four.
    hint: "The percentage of the price, rounded, plus the fixed amount, kept within the minimum and the maximum when they are set.",
    presence: "required",
    layout: "component",
    fields: [
      {
        kind: "percent",
        key: "basis_points",
        label: "Percentage",
        presence: "required",
      },
      {
        kind: "money",
        key: "fixed_minor",
        label: "Fixed amount",
        presence: "required",
        min: 0,
        max: MONEY_MAX,
        currency: ["currency_code"],
      },
      {
        kind: "money",
        key: "minimum_minor",
        label: "Minimum",
        presence: "nullable",
        min: 0,
        max: MONEY_MAX,
        currency: ["currency_code"],
        nullLabel: "No minimum",
      },
      {
        kind: "money",
        key: "maximum_minor",
        label: "Maximum",
        presence: "nullable",
        min: 0,
        max: MONEY_MAX,
        currency: ["currency_code"],
        nullLabel: "No maximum",
      },
    ],
  };
}

function componentOrder(key: string, label: string): Rule {
  return {
    kind: "order",
    low: [key, "minimum_minor"],
    high: [key, "maximum_minor"],
    message: `${label}: the minimum can't be above the maximum.`,
  };
}

const FEE_PLATFORM: ParameterSchema = {
  typeCode: "fee",
  scope: "platform",
  title: "Fee: consultation lengths and formats (all jurisdictions)",
  open: false,
  fields: [
    {
      kind: "numbers",
      key: "permitted_durations_minutes",
      label: "Consultation lengths offered",
      presence: "required",
      minItems: 1,
      maxItems: null,
      itemMin: 1,
      itemMax: 1440,
      unit: "minutes",
      itemLabel: "length",
    },
    {
      kind: "codes",
      key: "permitted_modalities",
      label: "Consultation formats offered",
      presence: "required",
      minItems: 1,
      maxItems: null,
      pattern: LOWER_CODE_31,
      maxLength: 32,
      itemLabel: "format",
    },
  ],
  rules: [],
};

const FEE_JURISDICTION: ParameterSchema = {
  typeCode: "fee",
  scope: "jurisdiction",
  title: "Fee: amounts in this jurisdiction",
  open: false,
  fields: [
    {
      kind: "currency",
      key: "currency_code",
      label: "Currency",
      presence: "required",
    },
    {
      kind: "integer",
      key: "quote_validity_seconds",
      label: "A price quote stays valid for",
      presence: "required",
      min: 60,
      max: 604800,
      unit: "seconds",
    },
    {
      kind: "money",
      key: "listed_price_minimum_minor",
      label: "Lowest price an attorney may list",
      presence: "nullable",
      min: 1,
      max: MONEY_MAX,
      currency: ["currency_code"],
      nullLabel: "No lowest price",
    },
    {
      kind: "money",
      key: "listed_price_maximum_minor",
      label: "Highest price an attorney may list",
      presence: "nullable",
      min: 1,
      max: MONEY_MAX,
      currency: ["currency_code"],
      nullLabel: "No highest price",
    },
    {
      kind: "select",
      key: "rounding",
      label: "Rounding of percentage amounts",
      presence: "required",
      options: ROUNDING_OPTIONS,
    },
    component("platform_fee", "Platform fee"),
    component("client_fee", "Client fee"),
    component("other_required_fee", "Other required fee"),
  ],
  rules: [
    {
      kind: "order",
      low: ["listed_price_minimum_minor"],
      high: ["listed_price_maximum_minor"],
      message: "The lowest listed price can't be above the highest.",
    },
    componentOrder("platform_fee", "Platform fee"),
    componentOrder("client_fee", "Client fee"),
    componentOrder("other_required_fee", "Other required fee"),
  ],
};

const REFERRAL: ParameterSchema = {
  typeCode: "referral",
  scope: "any",
  title: "Referral",
  open: true,
  fields: [
    {
      kind: "codes",
      key: "outcome_codes",
      label: "Referral outcomes",
      presence: "optional",
      minItems: 1,
      maxItems: 100,
      pattern: LOWER_CODE_63,
      maxLength: 64,
      itemLabel: "outcome",
    },
    {
      kind: "integer",
      key: "request_message_maximum_characters",
      label: "Longest request message",
      presence: "optional",
      min: 1,
      max: 20000,
      unit: "characters",
    },
  ],
  rules: [],
};

function paymentPath(key: string, label: string): FieldNode {
  return {
    kind: "group",
    key,
    label,
    presence: "required",
    fields: [
      {
        kind: "select",
        key: "authorization",
        label: "The payment is authorized",
        presence: "required",
        options: AUTHORIZATION_OPTIONS,
      },
      {
        kind: "select",
        key: "capture",
        label: "The payment is captured",
        presence: "required",
        options: CAPTURE_OPTIONS,
      },
    ],
  };
}

const PAYMENT_FLOW: ParameterSchema = {
  typeCode: "payment_flow",
  scope: "any",
  title: "Payment flow",
  open: false,
  fields: [
    paymentPath("instant", "Instant (Talk Now) requests"),
    paymentPath("scheduled", "Scheduled requests"),
  ],
  rules: [],
};

const ENGAGEMENT: ParameterSchema = {
  typeCode: "engagement",
  scope: "any",
  title: "Engagement",
  open: false,
  fields: [
    {
      kind: "select",
      key: "consultation_creation",
      label: "The consultation is created",
      presence: "required",
      options: CONSULTATION_CREATION_OPTIONS,
    },
    {
      kind: "select",
      key: "engagement_effective",
      label: "The engagement takes effect",
      presence: "required",
      options: ENGAGEMENT_EFFECTIVE_OPTIONS,
    },
    {
      kind: "integer",
      key: "post_consultation_message_window_seconds",
      label: "Messages stay open after the consultation for",
      presence: "optional",
      min: 0,
      max: 31536000,
      unit: "seconds",
    },
  ],
  rules: [],
};

function optionalWhole(
  key: string,
  label: string,
  min: number,
  max: number,
  unit: Unit,
): FieldNode {
  return { kind: "integer", key, label, presence: "optional", min, max, unit };
}

// DEV-001 release 6 staging fixes (P4): the Model S group, all or nothing
// (with the minimum response time).
export const MODEL_S_KEYS: readonly string[] = Object.freeze([
  "scheduled_response_hours",
  "model_s_target_share_percent",
  "model_s_overnight_floor_seconds",
  "model_s_overnight_working_cap_seconds",
]);

// DEV-001 release 6 staging fixes (P2): the consultation timing group, all
// or nothing (the database validator's own rule).
// PS-A7: the Talk Now timing keys (each optional at approval).
export const TALK_NOW_TIMING_KEYS: readonly string[] = Object.freeze([
  "talk_now_grace_seconds",
  "talk_now_arrival_seconds",
  "talk_now_second_opportunity_seconds",
  "talk_now_client_cutoff_seconds",
]);

export const CONSULTATION_TIMING_KEYS: readonly string[] = Object.freeze([
  "consultation_auto_start_seconds",
  "consultation_absence_report_seconds",
  "consultation_client_absence_evidence_seconds",
  "consultation_first_join_cutoff_seconds",
  "consultation_waiting_tolerance_seconds",
]);

const SCHEDULING: ParameterSchema = {
  typeCode: "scheduling",
  scope: "any",
  title: "Scheduling",
  open: true,
  fields: [
    optionalWhole(
      "minimum_notice_seconds",
      "Minimum notice before a booked time",
      0,
      31536000,
      "seconds",
    ),
    optionalWhole(
      "instant_request_response_window_seconds",
      "Time an attorney has to answer an instant (Talk Now) request",
      1,
      2592000,
      "seconds",
    ),
    optionalWhole(
      "scheduled_request_response_window_seconds",
      "Time an attorney has to answer a scheduled request",
      1,
      2592000,
      "seconds",
    ),
    optionalWhole(
      "hold_response_window_seconds",
      "Time to answer a held time",
      1,
      2592000,
      "seconds",
    ),
    optionalWhole(
      "hold_pre_slot_interval_seconds",
      "Interval kept before a held time",
      0,
      2592000,
      "seconds",
    ),
    optionalWhole(
      "pending_hold_cap",
      "Most held times waiting at once",
      1,
      10000,
      "count",
    ),
    optionalWhole(
      "consultation_join_window_seconds",
      "Joining opens before the start by",
      0,
      86400,
      "seconds",
    ),
    // DEV-001 release 6 staging fixes (P3, rescheduling; RS-T07): the least
    // time an attorney is given to answer a client's time change.
    // Configuration only, no default: unset, rescheduling is unavailable.
    {
      ...optionalWhole(
        "reschedule_minimum_response_seconds",
        "Least time an attorney is given to answer a time change",
        1,
        86400,
        "seconds",
      ),
      hint: "A client's time change is refused when the attorney would have less than this to answer it. Needs the join window and the time kept before a held time. Unset: rescheduling is unavailable.",
    },
    // DEV-001 release 6 staging fixes (owner decision of 2026-12-07): a
    // room-closing grace, not time a consultation may run over (0 is
    // accepted: the room closes at the booked end).
    {
      ...optionalWhole(
        "consultation_overrun_seconds",
        "Room stays open after the booked end",
        0,
        86400,
        "seconds",
      ),
      hint: "How long the consultation room stays open after the booked end before it closes. It is a closing grace, not extra consultation time, and it is not counted as busy time. 0 closes the room at the booked end.",
    },
    // DEV-001 release 6 staging fixes (P2, consultation timing): the reference
    // model's five values, all five or none (unset: today's consultation
    // timing). Configuration only; no default.
    {
      ...optionalWhole(
        "consultation_auto_start_seconds",
        "Automatic full start possible until, after the start",
        1,
        86400,
        "seconds",
      ),
      hint: "When the attorney joins within this time after the scheduled start, the full consultation starts automatically. Needs all five consultation timing values. Unset: today's consultation timing.",
    },
    {
      ...optionalWhole(
        "consultation_absence_report_seconds",
        "Client may report a missing attorney from, after the start",
        0,
        86400,
        "seconds",
      ),
      hint: "From this time after the scheduled start the client can report that the attorney hasn't joined (recorded only). Not later than the automatic start limit.",
    },
    {
      ...optionalWhole(
        "consultation_client_absence_evidence_seconds",
        "Client absence is recorded at, after the paid start",
        0,
        86400,
        "seconds",
      ),
      hint: "If the client hasn't joined this long after the paid time starts, their absence is recorded. Not later than the first-join cut-off.",
    },
    {
      ...optionalWhole(
        "consultation_first_join_cutoff_seconds",
        "The client's first join is possible until, after the paid start",
        1,
        86400,
        "seconds",
      ),
      hint: "A client who hasn't joined by this time after the paid start can no longer join; the consultation is flagged for review.",
    },
    {
      ...optionalWhole(
        "consultation_waiting_tolerance_seconds",
        "A waiting client stays protected after disconnecting for",
        0,
        86400,
        "seconds",
      ),
      hint: "While a client waits for a late attorney, the attorney's time after the booking stays protected this long after the client's connection is lost.",
    },
    // PS-A7 (the consultation timing configuration, section 2.3): the Talk
    // Now joining terms, each optional here (a jurisdiction offers
    // consultations only when its whole timing configuration is present), the
    // grace no later than the arrival deadline. Capture verification is
    // capture_verification_seconds below.
    {
      ...optionalWhole(
        "talk_now_grace_seconds",
        "Talk Now: grace the client's room check shows from the moment the room opens",
        0,
        3600,
        "seconds",
      ),
      hint: "The time remaining to join that the client sees when the room opens. Not later than the arrival deadline.",
    },
    {
      ...optionalWhole(
        "talk_now_arrival_seconds",
        "Talk Now: arrival deadline after the room opens",
        1,
        86400,
        "seconds",
      ),
      hint: "The attorney and client must both arrive by this time after the room opens, or the Talk Now ends without a paid start.",
    },
    {
      ...optionalWhole(
        "talk_now_second_opportunity_seconds",
        "Talk Now: length of a second opportunity",
        0,
        3600,
        "seconds",
      ),
      hint: "How long a second opportunity to join lasts after the grace.",
    },
    {
      ...optionalWhole(
        "talk_now_client_cutoff_seconds",
        "Talk Now: the client may first join until, after readiness",
        1,
        86400,
        "seconds",
      ),
      hint: "A client who hasn't joined by this time after readiness can no longer join.",
    },
    // DEV-001 release 6 staging fixes (the UI/UX reconciliation corrections;
    // each optional: unset keeps today's behaviour).
    {
      ...optionalWhole(
        "scheduled_payment_reservation_seconds",
        "Time a client has to complete payment for a scheduled request",
        1,
        2592000,
        "seconds",
      ),
      hint: "The unpaid scheduled request and its held time are kept this long while the client completes payment; the attorney's response window starts once the payment is checked. Unset: the scheduled response window.",
    },
    {
      ...optionalWhole(
        "instant_payment_reservation_seconds",
        "Time a client has to complete payment for a Talk Now request",
        1,
        2592000,
        "seconds",
      ),
      hint: "The unpaid Talk Now request is kept this long while the client completes payment. Unset: the instant response window.",
    },
    {
      ...optionalWhole(
        "scheduled_minimum_response_seconds",
        "Least time an attorney must have to answer a scheduled request",
        1,
        2592000,
        "seconds",
      ),
      hint: "A scheduled request that would leave the attorney less than this once its payment is checked is not sent and its payment hold is released; times that cannot leave it are not offered. Unset: no minimum.",
    },
    {
      ...optionalWhole(
        "booking_horizon_days",
        "Booking horizon",
        1,
        56,
        "days",
      ),
      hint: "Clients can book up to the end of the attorney's local day this many days ahead. Unset: 14 days from now.",
    },
    // DEV-001 release 6 staging fixes (P4, the scheduling model; each
    // optional: unset keeps today's behaviour).
    {
      ...optionalWhole(
        "preparation_buffer_seconds",
        "Preparation before each consultation",
        0,
        3600,
        "seconds",
      ),
      hint: "Time kept free before every booking, held time and Talk Now consultation. Clients can't book into it. An attorney's own choice applies when it is one of the attorney options below. Unset: none.",
    },
    {
      ...optionalWhole(
        "recovery_buffer_seconds",
        "Recovery after each consultation",
        0,
        3600,
        "seconds",
      ),
      hint: "Time kept free after every consultation (and after an early end). Unset: none.",
    },
    {
      kind: "integer",
      key: "start_grid_minutes",
      label: "Start times every",
      presence: "optional",
      min: 15,
      max: 60,
      unit: "minutes",
      choices: [15, 30, 60],
      hint: "Start times are offered on this grid of the attorney's local clock. Unset: every half hour in UTC.",
    },
    {
      ...optionalWhole(
        "capture_verification_seconds",
        "Time allowed to confirm a payment capture",
        60,
        3600,
        "seconds",
      ),
      hint: "Counted in the Talk Now fit before the next commitment, and the Talk Now capture verification term (PS-A7); a capture not confirmed in this time opens a payment review. Unset: the earlier 10 minutes, not counted in the fit, no review.",
    },
    {
      kind: "weekly_spans",
      key: "scheduled_response_hours",
      label: "Response hours",
      presence: "optional",
      hint: "When attorneys answer scheduled requests, on their local clock; the suggestion an attorney confirms or changes. Needs every Model S value. Unset: a fixed response window.",
    },
    optionalWhole(
      "model_s_target_share_percent",
      "Share of working time before the cut-off given to respond",
      1,
      100,
      "count",
    ),
    optionalWhole(
      "model_s_overnight_floor_seconds",
      "Overnight cap: at least",
      0,
      86400,
      "seconds",
    ),
    optionalWhole(
      "model_s_overnight_working_cap_seconds",
      "Overnight cap: working time",
      60,
      86400,
      "seconds",
    ),
    {
      kind: "numbers",
      key: "attorney_preparation_buffer_options_seconds",
      label: "Preparation an attorney may choose",
      presence: "optional",
      minItems: 1,
      maxItems: 10,
      itemMin: 0,
      itemMax: 3600,
      unit: "seconds",
      itemLabel: "choice",
    },
    {
      kind: "numbers",
      key: "attorney_recovery_buffer_options_seconds",
      label: "Recovery an attorney may choose",
      presence: "optional",
      minItems: 1,
      maxItems: 10,
      itemMin: 0,
      itemMax: 3600,
      unit: "seconds",
      itemLabel: "choice",
    },
    {
      kind: "numbers",
      key: "attorney_minimum_notice_options_seconds",
      label: "Minimum notice an attorney may choose",
      presence: "optional",
      minItems: 1,
      maxItems: 10,
      itemMin: 0,
      itemMax: 31536000,
      unit: "seconds",
      itemLabel: "choice",
    },
  ],
  rules: [
    {
      kind: "order",
      low: ["hold_pre_slot_interval_seconds"],
      high: ["minimum_notice_seconds"],
      message:
        "The time kept before a held time can't be longer than the minimum notice.",
    },
    // DEV-001 release 6 staging fixes (P2): the consultation timing values,
    // all five or none, the report not after the automatic start limit and
    // the absence evidence not after the first-join cut-off.
    ...CONSULTATION_TIMING_KEYS.flatMap((key): Rule[] =>
      CONSULTATION_TIMING_KEYS.filter((then) => then !== key).map(
        (then): Rule => ({
          kind: "needs",
          when: [[key]],
          then: [then],
          message:
            "The consultation timing values are set all together or not at all.",
        }),
      ),
    ),
    {
      kind: "order",
      low: ["consultation_absence_report_seconds"],
      high: ["consultation_auto_start_seconds"],
      message:
        "The client can't report a missing attorney later than the automatic full start limit.",
    },
    {
      kind: "order",
      low: ["consultation_client_absence_evidence_seconds"],
      high: ["consultation_first_join_cutoff_seconds"],
      message:
        "The client's absence can't be recorded later than the first-join cut-off.",
    },
    // PS-A7: the Talk Now grace is not longer than the arrival deadline.
    {
      kind: "order",
      low: ["talk_now_grace_seconds"],
      high: ["talk_now_arrival_seconds"],
      message: "The Talk Now grace can't be longer than the arrival deadline.",
    },
    ...MODEL_S_KEYS.flatMap((key): Rule[] =>
      [...MODEL_S_KEYS, "scheduled_minimum_response_seconds"]
        .filter((then) => then !== key)
        .map((then): Rule => ({
          kind: "needs",
          when: [[key]],
          then: [then],
          message: "Response hours need every Model S value.",
        })),
    ),
  ],
};

const NOTIFICATION: ParameterSchema = {
  typeCode: "notification",
  scope: "any",
  title: "Notification",
  open: true,
  fields: [
    {
      kind: "multi",
      key: "critical_notification_types",
      label: "Critical notifications",
      presence: "optional",
      vocabulary: "notification_types",
      options: NOTIFICATION_TYPES,
    },
    {
      kind: "multi",
      key: "acknowledgement_required_types",
      label: "Notifications that must be acknowledged",
      presence: "optional",
      vocabulary: "notification_types",
      options: NOTIFICATION_TYPES,
    },
    // DEV-001 release 6 staging fixes (P4): optional; unset sends none.
    {
      kind: "numbers",
      key: "consultation_reminder_offsets_seconds",
      label: "Reminders before a scheduled consultation",
      hint: "Each reminder is sent this long before the start (the latest one due only). Unset: no reminders.",
      presence: "optional",
      minItems: 1,
      maxItems: 4,
      itemMin: 60,
      itemMax: 604800,
      unit: "seconds",
      itemLabel: "reminder",
    },
  ],
  rules: [],
};

const ELIGIBILITY: ParameterSchema = {
  typeCode: "eligibility",
  scope: "any",
  title: "Eligibility",
  open: false,
  fields: [
    {
      kind: "constant",
      key: "schema",
      label: "Format",
      value: ELIGIBILITY_SCHEMA,
    },
    {
      kind: "group",
      key: "license",
      label: "License",
      presence: "required",
      fields: [
        {
          kind: "statuses",
          key: "qualifying_reported_statuses",
          label: "License statuses that qualify",
          presence: "required",
          minItems: 1,
          itemLabel: "status",
        },
        {
          kind: "integer",
          key: "evidence_max_age_days",
          label: "License evidence no older than",
          presence: "required",
          min: 1,
          max: SAFE_MAX,
          unit: "days",
          safe: true,
        },
      ],
    },
    {
      kind: "group",
      key: "insurance",
      label: "Insurance",
      presence: "required",
      fields: [
        {
          kind: "boolean",
          key: "required",
          label: "Insurance is required",
          presence: "required",
          yes: "Required",
          no: "Not required",
        },
        {
          kind: "integer",
          key: "evidence_max_age_days",
          label: "Insurance evidence no older than",
          presence: "nullable",
          min: 1,
          max: SAFE_MAX,
          unit: "days",
          safe: true,
          nullLabel: "No age limit",
        },
        {
          kind: "currency",
          key: "currency_code",
          label: "Currency of the minimum limits",
          presence: "nullable",
          nullLabel: "No currency",
        },
        {
          kind: "money",
          key: "minimum_per_occurrence_minor",
          label: "Minimum per-occurrence limit",
          presence: "nullable",
          min: 0,
          max: SAFE_MAX,
          currency: ["insurance", "currency_code"],
          safe: true,
          nullLabel: "No minimum",
        },
        {
          kind: "money",
          key: "minimum_aggregate_minor",
          label: "Minimum aggregate limit",
          presence: "nullable",
          min: 0,
          max: SAFE_MAX,
          currency: ["insurance", "currency_code"],
          safe: true,
          nullLabel: "No minimum",
        },
      ],
    },
    {
      kind: "group",
      key: "discipline",
      label: "Discipline",
      presence: "required",
      fields: [
        {
          kind: "statuses",
          key: "disqualifying_statuses",
          label: "Discipline statuses that disqualify",
          presence: "required",
          minItems: 0,
          itemLabel: "status",
        },
        {
          kind: "statuses",
          key: "cleared_statuses",
          label: "Discipline statuses that count as cleared",
          presence: "required",
          minItems: 0,
          itemLabel: "status",
        },
      ],
    },
    {
      kind: "group",
      key: "practice_area",
      label: "Practice areas",
      presence: "required",
      fields: [
        {
          kind: "boolean",
          key: "authorisation_required",
          label: "A practice-area authorisation is required",
          presence: "required",
          yes: "Required",
          no: "Not required",
        },
      ],
    },
  ],
  rules: [
    {
      kind: "disjoint",
      a: ["discipline", "disqualifying_statuses"],
      b: ["discipline", "cleared_statuses"],
      message:
        "A discipline status can't both disqualify and count as cleared.",
    },
    {
      kind: "needs",
      when: [
        ["insurance", "minimum_per_occurrence_minor"],
        ["insurance", "minimum_aggregate_minor"],
      ],
      then: ["insurance", "currency_code"],
      message: "A minimum limit needs its currency.",
    },
  ],
};

const BOOKABILITY: ParameterSchema = {
  typeCode: "bookability",
  scope: "any",
  title: "Bookability",
  open: true,
  fields: [
    {
      kind: "integer",
      key: "presence_window_seconds",
      label: "An attorney counts as present for, after their last signal",
      presence: "required",
      min: 1,
      max: 86400,
      unit: "seconds",
    },
  ],
  rules: [],
};

const COMPLAINT: ParameterSchema = {
  typeCode: "complaint",
  scope: "any",
  title: "Complaint",
  open: false,
  fields: [
    {
      kind: "codes",
      key: "category_codes",
      label: "Complaint categories",
      presence: "required",
      minItems: 1,
      maxItems: 500,
      pattern: LOWER_CODE_63,
      maxLength: 64,
      itemLabel: "category",
    },
    {
      kind: "codes",
      key: "resolution_codes",
      label: "Resolutions",
      presence: "required",
      minItems: 1,
      maxItems: 500,
      pattern: LOWER_CODE_63,
      maxLength: 64,
      itemLabel: "resolution",
    },
  ],
  rules: [],
};

const PRACTICE_AREA_REQUEST: ParameterSchema = {
  typeCode: "practice_area_request",
  scope: "any",
  title: "Practice-area request requirements",
  open: false,
  fields: [{ kind: "requests", key: "requests", label: "Requirements" }],
  rules: [],
};

const PROFILE_PHOTO: ParameterSchema = {
  typeCode: "profile_photo",
  scope: "any",
  title: "Attorney profile photo",
  open: false,
  fields: [
    {
      kind: "constant",
      key: "schema",
      label: "Format",
      value: PROFILE_PHOTO_SCHEMA,
    },
    {
      kind: "boolean",
      key: "review_required",
      label: "Staff review every photo before it is shown",
      presence: "required",
      yes: "Review required",
      no: "No review",
    },
    {
      kind: "text",
      key: "acknowledgment_text",
      label: "Acknowledgment the attorney accepts when adding a photo",
      presence: "nullable",
      max: 1000,
      nullLabel: "No acknowledgment",
    },
  ],
  rules: [],
};

export const PARAMETER_SCHEMAS: readonly ParameterSchema[] = Object.freeze([
  FEE_PLATFORM,
  FEE_JURISDICTION,
  REFERRAL,
  PAYMENT_FLOW,
  ENGAGEMENT,
  SCHEDULING,
  NOTIFICATION,
  ELIGIBILITY,
  BOOKABILITY,
  COMPLAINT,
  PRACTICE_AREA_REQUEST,
  PROFILE_PHOTO,
]);

// The policy types the database validates before approval.
export const VALIDATED_POLICY_TYPES: readonly string[] = Object.freeze([
  ...new Set(PARAMETER_SCHEMAS.map((schema) => schema.typeCode)),
]);

// The descriptor for a type and scope, or null when the database approves
// any object for that type (its settings are not defined yet).
export function parameterSchemaOf(
  typeCode: string,
  jurisdictionScoped: boolean,
): ParameterSchema | null {
  return (
    PARAMETER_SCHEMAS.find(
      (schema) =>
        schema.typeCode === typeCode &&
        (schema.scope === "any" ||
          schema.scope === (jurisdictionScoped ? "jurisdiction" : "platform")),
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Value rules, as the database's helpers apply them
// ---------------------------------------------------------------------------

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

// pricing_integer_within: a JSON number with no fraction, within bounds.
function wholeWithin(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

// eligibility_safe_integer: a JSON number JSON.parse reads as a safe
// integer of at least the minimum.
function safeWithin(value: unknown, min: number): boolean {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= min
  );
}

// The number of Unicode code points, as PostgreSQL's char_length counts.
export function codePoints(text: string): number {
  return [...text].length;
}

// professional_text_within for a string: 1 to max characters, no leading or
// trailing whitespace, no control character other than tab, line feed and
// carriage return (and never NUL, which PostgreSQL text cannot hold).
export function professionalText(value: unknown, max: number): boolean {
  return (
    typeof value === "string" &&
    codePoints(value) >= 1 &&
    codePoints(value) <= max &&
    !/^\s/.test(value) &&
    !/\s$/.test(value) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  );
}

// DEV-001 release 6 staging fixes (P4): the weekly schedule shape the
// database checks (scheduling_response_hours_valid): an object with at least
// one of the keys mon..sun, each an ordered array of at most four
// ["HH:MM", "HH:MM"] spans, start before end, end at most "24:00", spans
// not overlapping.
export const WEEKDAY_KEYS: readonly string[] = Object.freeze([
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
]);
const SPAN_START = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function weeklySpansValid(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  const days = Object.keys(value);
  if (days.length === 0) {
    return false;
  }
  for (const day of days) {
    if (!WEEKDAY_KEYS.includes(day)) {
      return false;
    }
    const spans = value[day];
    if (!Array.isArray(spans) || spans.length > 4) {
      return false;
    }
    let previous: string | null = null;
    for (const span of spans) {
      if (
        !Array.isArray(span) ||
        span.length !== 2 ||
        typeof span[0] !== "string" ||
        typeof span[1] !== "string"
      ) {
        return false;
      }
      const [start, end] = span as [string, string];
      if (
        !SPAN_START.test(start) ||
        !(SPAN_START.test(end) || end === "24:00") ||
        start >= end ||
        (previous !== null && start < previous)
      ) {
        return false;
      }
      previous = end;
    }
  }
  return true;
}

// DEV-001 release 6 staging fixes (P4): the weekly-schedule editor's
// helpers (the quarter-hour times, a day's spans, and the schedule with one
// day replaced; null when no day is left, which is Not set).
export const QUARTER_HOURS: readonly string[] = Object.freeze(
  Array.from({ length: 97 }, (_, i) => {
    const h = Math.floor(i / 4);
    const m = (i % 4) * 15;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }),
);

export type Span = readonly [string, string];

export function spansOf(value: unknown, day: string): readonly Span[] {
  if (!isPlainRecord(value)) {
    return [];
  }
  const list = value[day];
  return Array.isArray(list)
    ? list.filter(
        (span): span is Span =>
          Array.isArray(span) &&
          span.length === 2 &&
          typeof span[0] === "string" &&
          typeof span[1] === "string",
      )
    : [];
}

export function weeklyWithDay(
  value: unknown,
  day: string,
  spans: readonly Span[],
): Record<string, unknown> | null {
  const next: Record<string, unknown> = isPlainRecord(value)
    ? { ...value }
    : {};
  if (spans.length === 0) {
    delete next[day];
  } else {
    next[day] = spans.map((span) => [span[0], span[1]]);
  }
  const ordered: Record<string, unknown> = {};
  for (const key of WEEKDAY_KEYS) {
    if (key in next) {
      ordered[key] = next[key];
    }
  }
  for (const key of Object.keys(next)) {
    if (!(key in ordered)) {
      ordered[key] = next[key];
    }
  }
  return Object.keys(ordered).length === 0 ? null : ordered;
}

// DEV-001 release 6 staging fixes (P4, RA C6): non-blocking warnings on a
// scheduling version (the staff policy page); each names a combination that
// is accepted but hides or shortens something. The quote validity is the
// jurisdiction's fee version's, when known.
export function schedulingPolicyWarnings(
  parameters: unknown,
  quoteValiditySeconds: number | null = null,
): readonly string[] {
  if (!isPlainRecord(parameters)) {
    return [];
  }
  const n = (key: string): number | null => {
    const v = parameters[key];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const warnings: string[] = [];
  const reservation = n("scheduled_payment_reservation_seconds");
  const ceiling = n("scheduled_request_response_window_seconds");
  if (
    quoteValiditySeconds !== null &&
    ceiling !== null &&
    quoteValiditySeconds < (reservation ?? 0) + ceiling
  ) {
    warnings.push(
      "The quote stays valid for less than the payment time plus the scheduled response window, so some response deadlines end early.",
    );
  }
  const join = n("consultation_join_window_seconds");
  const preSlot = n("hold_pre_slot_interval_seconds");
  if (join !== null && preSlot !== null && join > preSlot) {
    warnings.push(
      "Joining opens earlier than the time kept before a held time, so an attorney's decision could land after the room opens.",
    );
  }
  // DEV-001 release 6 staging fixes (P2): the consultation timing values
  // that must line up (the hard rules refuse the reverse; these warn on the
  // combinations accepted but surprising).
  const autoStart = n("consultation_auto_start_seconds");
  const report = n("consultation_absence_report_seconds");
  if (autoStart !== null && report !== null && report === autoStart) {
    warnings.push(
      "The client can report a missing attorney only at the automatic full start limit itself, so the report is never useful before it.",
    );
  }
  const evidence = n("consultation_client_absence_evidence_seconds");
  const cutoff = n("consultation_first_join_cutoff_seconds");
  if (evidence !== null && cutoff !== null && evidence === cutoff) {
    warnings.push(
      "The client's absence is recorded only at the first-join cut-off itself, so the attorney sees no recorded absence before it.",
    );
  }
  if (
    autoStart !== null &&
    join !== null &&
    preSlot !== null &&
    join === preSlot
  ) {
    warnings.push(
      "Joining opens exactly when the time kept before a held time begins; with consultation timing set it should open later.",
    );
  }
  // DEV-001 release 6 staging fixes (P3): the rescheduling minimum against
  // the values the time-change deadline is built from.
  const rescheduleMinimum = n("reschedule_minimum_response_seconds");
  if (rescheduleMinimum !== null) {
    if (join === null || preSlot === null) {
      warnings.push(
        "The least time to answer a time change is set, but rescheduling stays unavailable until the join window and the time kept before a held time are set too.",
      );
    }
    const holdWindow = n("hold_response_window_seconds");
    const shortest = [ceiling, holdWindow].filter(
      (value): value is number => value !== null,
    );
    if (shortest.some((value) => value < rescheduleMinimum)) {
      warnings.push(
        "The least time to answer a time change is longer than the scheduled response window or the time to answer a held time, so every time change will be refused.",
      );
    }
  }
  const notice = n("minimum_notice_seconds");
  const minimum = n("scheduled_minimum_response_seconds");
  if (notice !== null && preSlot !== null) {
    const needed =
      preSlot +
      (n("preparation_buffer_seconds") ?? 0) +
      (reservation ?? 0) +
      (minimum ?? 0);
    if (notice < needed) {
      warnings.push(
        "The minimum notice is shorter than the time kept before a held time, the preparation, the payment time and the minimum response time together, so near-term start times will be hidden.",
      );
    }
  }
  return warnings;
}

function distinct(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

function grouped(n: number): string {
  return n.toLocaleString("en-US");
}

const UNIT_WORDS: Readonly<Record<Unit, string>> = {
  seconds: "seconds",
  minutes: "minutes",
  days: "days",
  count: "",
  characters: "characters",
};

function rangeText(min: number, max: number, unit: Unit): string {
  const words = UNIT_WORDS[unit];
  const tail = words === "" ? "" : ` ${words}`;
  return max >= SAFE_MAX
    ? `a whole number of at least ${grouped(min)}${tail}`
    : `a whole number from ${grouped(min)} to ${grouped(max)}${tail}`;
}

// ---------------------------------------------------------------------------
// The checker
// ---------------------------------------------------------------------------

type Sink = Problem[];

function add(sink: Sink, path: Path, kind: ProblemKind, message: string): void {
  sink.push(Object.freeze({ path: Object.freeze([...path]), kind, message }));
}

function labelled(labels: readonly string[]): string {
  return labels.join(" › ");
}

function missingMessage(node: FieldNode): string {
  switch (node.kind) {
    case "select":
    case "boolean":
    case "currency":
      return "choose one";
    case "codes":
    case "statuses":
    case "numbers":
      return node.minItems > 0 ? "add at least one" : "not set";
    case "money":
    case "integer":
    case "percent":
      return node.presence === "nullable" ? "choose one" : "enter a value";
    case "text":
      return "choose one";
    default:
      return "not set";
  }
}

function checkNode(
  sink: Sink,
  node: FieldNode,
  container: Record<string, unknown>,
  path: Path,
  labels: readonly string[],
): void {
  const here = [...path, node.key];
  const name = labelled([...labels, node.label]);
  if (node.kind === "requests") {
    return;
  }
  if (!has(container, node.key)) {
    if (node.kind === "constant") {
      add(sink, here, "missing", `${name}: missing`);
      return;
    }
    if (node.kind === "group") {
      // A missing group lists what it holds, each as missing.
      const before = sink.length;
      checkFields(sink, node.fields, {}, here, [...labels, node.label], true);
      if (sink.length === before) {
        add(sink, here, "missing", `${name}: not set`);
      }
      return;
    }
    if (node.presence !== "optional") {
      add(sink, here, "missing", `${name}: ${missingMessage(node)}`);
    }
    return;
  }
  const value = container[node.key];
  if (
    value === null &&
    node.kind !== "constant" &&
    node.presence === "nullable"
  ) {
    return;
  }
  switch (node.kind) {
    case "integer": {
      const ok = node.safe
        ? safeWithin(value, node.min)
        : wholeWithin(value, node.min, node.max);
      if (!ok) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be ${rangeText(node.min, node.max, node.unit)}`,
        );
        return;
      }
      if (
        node.choices !== undefined &&
        !node.choices.includes(value as number)
      ) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be one of ${node.choices.join(", ")} ${node.unit}`,
        );
      }
      return;
    }
    case "weekly_spans": {
      if (!weeklySpansValid(value)) {
        add(
          sink,
          here,
          "invalid",
          `${name}: each day lists at most four spans, each start before its end, in order and not overlapping`,
        );
      }
      return;
    }
    case "money": {
      const ok = node.safe
        ? safeWithin(value, node.min)
        : wholeWithin(value, node.min, node.max);
      if (!ok) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be an amount of ${node.min === 0 ? "zero or more" : "more than zero"}${
            node.safe ? "" : ` and at most ${grouped(node.max)} in minor units`
          }`,
        );
      }
      return;
    }
    case "percent":
      if (!wholeWithin(value, 0, 10000)) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be from 0% to 100% in whole basis points`,
        );
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        add(sink, here, "invalid", `${name}: choose one`);
      }
      return;
    case "select":
      if (
        typeof value !== "string" ||
        !node.options.some((option) => option.value === value)
      ) {
        add(sink, here, "invalid", `${name}: choose one of the listed options`);
      }
      return;
    case "currency":
      if (typeof value !== "string" || !CURRENCY.test(value)) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be a three-letter currency code`,
        );
      }
      return;
    case "text":
      if (!professionalText(value, node.max)) {
        add(
          sink,
          here,
          "invalid",
          `${name}: must be 1 to ${grouped(node.max)} characters, without spaces at either end or control characters`,
        );
      }
      return;
    case "constant":
      if (value !== node.value) {
        add(sink, here, "invalid", `${name}: must be ${node.value}`);
      }
      return;
    case "codes": {
      const list = Array.isArray(value) ? value : null;
      if (
        list === null ||
        list.length < node.minItems ||
        (node.maxItems !== null && list.length > node.maxItems)
      ) {
        add(
          sink,
          here,
          list !== null && list.length === 0 ? "missing" : "invalid",
          list !== null && list.length === 0
            ? `${name}: add at least one`
            : `${name}: must list ${node.minItems} to ${node.maxItems === null ? "any number of" : grouped(node.maxItems)} entries`,
        );
        return;
      }
      if (
        !list.every(
          (entry) => typeof entry === "string" && node.pattern.test(entry),
        )
      ) {
        add(
          sink,
          here,
          "invalid",
          `${name}: each entry must start with a letter and use only lowercase letters, digits and underscores (2 to ${node.maxLength} characters)`,
        );
        return;
      }
      if (!distinct(list)) {
        add(sink, here, "invalid", `${name}: an entry is listed twice`);
      }
      return;
    }
    case "statuses": {
      const list = Array.isArray(value) ? value : null;
      if (list === null) {
        add(sink, here, "invalid", `${name}: must be a list`);
        return;
      }
      if (
        !list.every((entry) => typeof entry === "string" && entry.trim() !== "")
      ) {
        add(sink, here, "invalid", `${name}: an entry is empty`);
        return;
      }
      if (!distinct(list)) {
        add(sink, here, "invalid", `${name}: an entry is listed twice`);
        return;
      }
      if (list.length < node.minItems) {
        add(sink, here, "missing", `${name}: add at least one`);
      }
      return;
    }
    case "multi": {
      const list = Array.isArray(value) ? value : null;
      if (
        list === null ||
        list.length > node.options.length ||
        !list.every(
          (entry) => typeof entry === "string" && node.options.includes(entry),
        ) ||
        !distinct(list)
      ) {
        add(
          sink,
          here,
          "invalid",
          `${name}: choose from the listed notifications`,
        );
      }
      return;
    }
    case "numbers": {
      const list = Array.isArray(value) ? value : null;
      if (
        list === null ||
        list.length < node.minItems ||
        (node.maxItems !== null && list.length > node.maxItems)
      ) {
        add(
          sink,
          here,
          list !== null && list.length === 0 ? "missing" : "invalid",
          list !== null && list.length === 0
            ? `${name}: add at least one`
            : `${name}: must list at least ${node.minItems}`,
        );
        return;
      }
      if (
        !list.every((entry) => wholeWithin(entry, node.itemMin, node.itemMax))
      ) {
        add(
          sink,
          here,
          "invalid",
          `${name}: each must be ${rangeText(node.itemMin, node.itemMax, node.unit)}`,
        );
        return;
      }
      if (!distinct(list)) {
        add(sink, here, "invalid", `${name}: a value is listed twice`);
      }
      return;
    }
    case "group": {
      if (!isPlainRecord(value)) {
        add(sink, here, "invalid", `${name}: must be a group of settings`);
        return;
      }
      checkFields(
        sink,
        node.fields,
        value,
        here,
        [...labels, node.label],
        false,
      );
      return;
    }
  }
}

function checkFields(
  sink: Sink,
  fields: readonly FieldNode[],
  container: Record<string, unknown>,
  path: Path,
  labels: readonly string[],
  open: boolean,
): void {
  for (const node of fields) {
    checkNode(sink, node, container, path, labels);
  }
  if (!open) {
    const known = new Set(fields.map((node) => node.key));
    for (const key of Object.keys(container)) {
      if (!known.has(key)) {
        add(
          sink,
          [...path, key],
          "extra",
          `${labelled([...labels, key])}: this setting isn't accepted here`,
        );
      }
    }
  }
}

function at(value: unknown, path: Path): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (!isPlainRecord(current) || !has(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

export function valueAt(value: unknown, path: Path): unknown {
  return at(value, path);
}

function checkRules(
  sink: Sink,
  schema: ParameterSchema,
  value: Record<string, unknown>,
): void {
  for (const rule of schema.rules) {
    switch (rule.kind) {
      case "order": {
        const low = at(value, rule.low);
        const high = at(value, rule.high);
        if (typeof low === "number" && typeof high === "number" && low > high) {
          add(sink, rule.high, "invalid", rule.message);
        }
        break;
      }
      case "disjoint": {
        const a = at(value, rule.a);
        const b = at(value, rule.b);
        if (
          Array.isArray(a) &&
          Array.isArray(b) &&
          a.some((entry) => b.includes(entry))
        ) {
          add(sink, rule.b, "invalid", rule.message);
        }
        break;
      }
      case "needs": {
        const any = rule.when.some((path) => {
          const v = at(value, path);
          return v !== null && v !== undefined;
        });
        const then = at(value, rule.then);
        if (any && (then === null || then === undefined)) {
          add(sink, rule.then, "invalid", rule.message);
        }
        break;
      }
    }
  }
}

// --- The practice-area request requirements --------------------------------

function checkRequirementList(
  sink: Sink,
  value: unknown,
  path: Path,
  name: string,
): void {
  if (value === null) {
    return;
  }
  if (!isPlainRecord(value)) {
    add(sink, path, "invalid", `${name}: must be a set of requirements`);
    return;
  }
  const keys = Object.keys(value);
  for (const key of keys) {
    if (
      ![
        "statement_required",
        "questions",
        "documents",
        "acknowledgments",
      ].includes(key)
    ) {
      add(
        sink,
        [...path, key],
        "extra",
        `${name} › ${key}: this setting isn't accepted here`,
      );
    }
  }
  if (!has(value, "statement_required")) {
    add(
      sink,
      [...path, "statement_required"],
      "missing",
      `${name} › Statement: choose one`,
    );
  } else if (typeof value.statement_required !== "boolean") {
    add(
      sink,
      [...path, "statement_required"],
      "invalid",
      `${name} › Statement: choose one`,
    );
  }
  if (!has(value, "questions")) {
    add(
      sink,
      [...path, "questions"],
      "missing",
      `${name} › Questions: missing`,
    );
  } else if (!Array.isArray(value.questions)) {
    add(
      sink,
      [...path, "questions"],
      "invalid",
      `${name} › Questions: must be a list`,
    );
  } else {
    if (value.questions.length > REQUEST_LIMITS.questions) {
      add(
        sink,
        [...path, "questions"],
        "invalid",
        `${name} › Questions: at most ${REQUEST_LIMITS.questions}`,
      );
    }
    const seen = new Set<string>();
    value.questions.forEach((question, index) => {
      const here = [...path, "questions", String(index)];
      const label = `${name} › Question ${index + 1}`;
      if (!isPlainRecord(question)) {
        add(sink, here, "invalid", `${label}: must be a question`);
        return;
      }
      for (const key of Object.keys(question)) {
        if (!["key", "label", "help", "required", "max_length"].includes(key)) {
          add(
            sink,
            [...here, key],
            "extra",
            `${label} › ${key}: this setting isn't accepted here`,
          );
        }
      }
      const key = question.key;
      if (typeof key !== "string" || !REQUEST_KEY.test(key)) {
        add(
          sink,
          [...here, "key"],
          has(question, "key") ? "invalid" : "missing",
          `${label}: needs its key (made from the question's words)`,
        );
      } else if (seen.has(key)) {
        add(
          sink,
          [...here, "key"],
          "invalid",
          `${label}: its key is used twice`,
        );
      } else {
        seen.add(key);
      }
      if (!has(question, "label") || question.label === "") {
        add(
          sink,
          [...here, "label"],
          "missing",
          `${label}: enter the question`,
        );
      } else if (!professionalText(question.label, REQUEST_LIMITS.labelMax)) {
        add(
          sink,
          [...here, "label"],
          "invalid",
          `${label}: the question must be 1 to ${REQUEST_LIMITS.labelMax} characters, without spaces at either end`,
        );
      }
      if (!has(question, "help")) {
        add(
          sink,
          [...here, "help"],
          "missing",
          `${label}: help text is missing (empty is allowed)`,
        );
      } else if (
        question.help !== null &&
        !professionalText(question.help, REQUEST_LIMITS.helpMax)
      ) {
        add(
          sink,
          [...here, "help"],
          "invalid",
          `${label}: help text must be 1 to ${REQUEST_LIMITS.helpMax} characters, without spaces at either end`,
        );
      }
      if (!has(question, "required")) {
        add(
          sink,
          [...here, "required"],
          "missing",
          `${label}: say whether an answer is required`,
        );
      } else if (typeof question.required !== "boolean") {
        add(
          sink,
          [...here, "required"],
          "invalid",
          `${label}: say whether an answer is required`,
        );
      }
      if (!has(question, "max_length")) {
        add(
          sink,
          [...here, "max_length"],
          "missing",
          `${label}: enter the longest answer`,
        );
      } else if (
        !wholeWithin(question.max_length, 1, REQUEST_LIMITS.answerMax)
      ) {
        add(
          sink,
          [...here, "max_length"],
          "invalid",
          `${label}: the longest answer must be a whole number from 1 to ${grouped(REQUEST_LIMITS.answerMax)} characters`,
        );
      }
    });
  }
  if (!has(value, "documents")) {
    add(
      sink,
      [...path, "documents"],
      "missing",
      `${name} › Documents: missing`,
    );
  } else if (!isPlainRecord(value.documents)) {
    add(
      sink,
      [...path, "documents"],
      "invalid",
      `${name} › Documents: must be a group of settings`,
    );
  } else {
    const documents = value.documents;
    for (const key of Object.keys(documents)) {
      if (!["required", "max_count"].includes(key)) {
        add(
          sink,
          [...path, "documents", key],
          "extra",
          `${name} › Documents › ${key}: this setting isn't accepted here`,
        );
      }
    }
    if (
      !has(documents, "required") ||
      typeof documents.required !== "boolean"
    ) {
      add(
        sink,
        [...path, "documents", "required"],
        has(documents, "required") ? "invalid" : "missing",
        `${name} › Documents: say whether documents are required`,
      );
    }
    if (
      !has(documents, "max_count") ||
      !wholeWithin(documents.max_count, 0, REQUEST_LIMITS.documents)
    ) {
      add(
        sink,
        [...path, "documents", "max_count"],
        has(documents, "max_count") ? "invalid" : "missing",
        `${name} › Documents: choose the most documents (0 to ${REQUEST_LIMITS.documents})`,
      );
    } else if (
      documents.required === true &&
      (documents.max_count as number) < 1
    ) {
      add(
        sink,
        [...path, "documents", "max_count"],
        "invalid",
        `${name} › Documents: required documents need room for at least one`,
      );
    }
  }
  if (!has(value, "acknowledgments")) {
    add(
      sink,
      [...path, "acknowledgments"],
      "missing",
      `${name} › Acknowledgments: missing`,
    );
  } else if (!Array.isArray(value.acknowledgments)) {
    add(
      sink,
      [...path, "acknowledgments"],
      "invalid",
      `${name} › Acknowledgments: must be a list`,
    );
  } else {
    if (value.acknowledgments.length > REQUEST_LIMITS.acknowledgments) {
      add(
        sink,
        [...path, "acknowledgments"],
        "invalid",
        `${name} › Acknowledgments: at most ${REQUEST_LIMITS.acknowledgments}`,
      );
    }
    const seen = new Set<string>();
    value.acknowledgments.forEach((acknowledgment, index) => {
      const here = [...path, "acknowledgments", String(index)];
      const label = `${name} › Acknowledgment ${index + 1}`;
      if (!isPlainRecord(acknowledgment)) {
        add(sink, here, "invalid", `${label}: must be an acknowledgment`);
        return;
      }
      for (const key of Object.keys(acknowledgment)) {
        if (!["key", "text"].includes(key)) {
          add(
            sink,
            [...here, key],
            "extra",
            `${label} › ${key}: this setting isn't accepted here`,
          );
        }
      }
      const key = acknowledgment.key;
      if (typeof key !== "string" || !REQUEST_KEY.test(key)) {
        add(
          sink,
          [...here, "key"],
          has(acknowledgment, "key") ? "invalid" : "missing",
          `${label}: needs its key (made from its words)`,
        );
      } else if (seen.has(key)) {
        add(
          sink,
          [...here, "key"],
          "invalid",
          `${label}: its key is used twice`,
        );
      } else {
        seen.add(key);
      }
      if (!has(acknowledgment, "text") || acknowledgment.text === "") {
        add(sink, [...here, "text"], "missing", `${label}: enter its words`);
      } else if (
        !professionalText(acknowledgment.text, REQUEST_LIMITS.acknowledgmentMax)
      ) {
        add(
          sink,
          [...here, "text"],
          "invalid",
          `${label}: must be 1 to ${grouped(REQUEST_LIMITS.acknowledgmentMax)} characters, without spaces at either end`,
        );
      }
    });
  }
}

function checkRequirementSet(
  sink: Sink,
  value: unknown,
  path: Path,
  name: string,
  nullAllowed: boolean,
): void {
  if (value === null) {
    if (!nullAllowed) {
      add(sink, path, "invalid", `${name}: must hold requirements`);
    }
    return;
  }
  if (!isPlainRecord(value)) {
    add(sink, path, "invalid", `${name}: must be a set of requirements`);
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== "area" && key !== "subcategories") {
      add(
        sink,
        [...path, key],
        "extra",
        `${name} › ${key}: this setting isn't accepted here`,
      );
    }
  }
  for (const [kind, words] of [
    ["area", "Offering the practice area"],
    ["subcategories", "Adding focus items"],
  ] as const) {
    if (!has(value, kind)) {
      add(sink, [...path, kind], "missing", `${name} › ${words}: choose one`);
    } else {
      checkRequirementList(
        sink,
        value[kind],
        [...path, kind],
        `${name} › ${words}`,
      );
    }
  }
}

function checkRequests(sink: Sink, value: Record<string, unknown>): void {
  for (const key of Object.keys(value)) {
    if (!["schema", "default", "areas"].includes(key)) {
      add(sink, [key], "extra", `${key}: this setting isn't accepted here`);
    }
  }
  if (!has(value, "schema")) {
    add(sink, ["schema"], "missing", "Format: missing");
  } else if (value.schema !== PRACTICE_AREA_REQUEST_SCHEMA) {
    add(
      sink,
      ["schema"],
      "invalid",
      `Format: must be ${PRACTICE_AREA_REQUEST_SCHEMA}`,
    );
  }
  if (!has(value, "default")) {
    add(sink, ["default"], "missing", "Every practice area: choose one");
  } else {
    checkRequirementSet(
      sink,
      value.default,
      ["default"],
      "Every practice area",
      true,
    );
  }
  if (has(value, "areas")) {
    const areas = value.areas;
    if (!isPlainRecord(areas)) {
      add(
        sink,
        ["areas"],
        "invalid",
        "Specific practice areas: must be a group",
      );
      return;
    }
    const codes = Object.keys(areas);
    if (codes.length > REQUEST_LIMITS.areas) {
      add(
        sink,
        ["areas"],
        "invalid",
        `Specific practice areas: at most ${REQUEST_LIMITS.areas}`,
      );
    }
    for (const code of codes) {
      if (!LOWER_CODE_63.test(code)) {
        add(
          sink,
          ["areas", code],
          "invalid",
          `Practice area ${code}: not a practice-area code`,
        );
        continue;
      }
      checkRequirementSet(
        sink,
        areas[code],
        ["areas", code],
        `Practice area ${code}`,
        false,
      );
    }
  }
}

// What the database's validator would refuse in these parameters, each at
// the key it concerns (an empty list when it would approve them). A type
// with no validator answers an empty list for any object.
export function parameterProblems(
  typeCode: string,
  jurisdictionScoped: boolean,
  value: unknown,
): readonly Problem[] {
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  if (schema === null) {
    return Object.freeze([]);
  }
  const sink: Sink = [];
  if (!isPlainRecord(value)) {
    add(sink, [], "invalid", "The settings must be a group of settings.");
    return Object.freeze(sink);
  }
  if (schema.fields.length === 1 && schema.fields[0].kind === "requests") {
    checkRequests(sink, value);
  } else {
    checkFields(sink, schema.fields, value, [], [], schema.open);
    checkRules(sink, schema, value);
  }
  return Object.freeze(sink);
}

// Whether the database's validator would approve these parameters.
export function parametersApprovable(
  typeCode: string,
  jurisdictionScoped: boolean,
  value: unknown,
): boolean {
  return parameterProblems(typeCode, jurisdictionScoped, value).length === 0;
}

// The node at a path of a schema (the requirements structure has none), or
// null for a key the schema does not describe.
export function nodeAt(schema: ParameterSchema, path: Path): FieldNode | null {
  let fields: readonly FieldNode[] = schema.fields;
  let found: FieldNode | null = null;
  for (const key of path) {
    found = fields.find((node) => node.key === key) ?? null;
    if (found === null) {
      return null;
    }
    fields = found.kind === "group" ? found.fields : [];
  }
  return found;
}

// The labels along a path ("Client fee", "Minimum"), or null.
export function labelsAt(
  schema: ParameterSchema,
  path: Path,
): readonly string[] | null {
  let fields: readonly FieldNode[] = schema.fields;
  const labels: string[] = [];
  for (const key of path) {
    const found = fields.find((node) => node.key === key);
    if (found === undefined) {
      return null;
    }
    labels.push(found.label);
    fields = found.kind === "group" ? found.fields : [];
  }
  return labels;
}

// ---------------------------------------------------------------------------
// Conversions (exact string arithmetic)
// ---------------------------------------------------------------------------

// The currency's own number of decimal places (the rule the app's amounts
// use: Intl's maximum fraction digits), or null for a code that is not a
// three-letter currency.
export function currencyDigits(code: unknown): number | null {
  if (typeof code !== "string" || !CURRENCY.test(code)) {
    return null;
  }
  try {
    const digits = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).resolvedOptions().maximumFractionDigits;
    return typeof digits === "number" && digits >= 0 && digits <= 4
      ? digits
      : null;
  } catch {
    return null;
  }
}

export type Parsed =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string };

const MAX_DIGITS = 15;

function plainNumber(text: string): string {
  const trimmed = text.trim();
  return /^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(trimmed)
    ? trimmed.replaceAll(",", "")
    : trimmed;
}

// An amount in major units ("12.50") as minor units (1250), with the
// currency's decimal places; never more decimals than the currency has.
export function minorFromMajor(text: string, digits: number): Parsed {
  const plain = plainNumber(text);
  const match = /^(\d*)(?:\.(\d*))?$/.exec(plain);
  if (
    match === null ||
    (match[1] === "" && (match[2] === undefined || match[2] === ""))
  ) {
    return {
      ok: false,
      message: "Enter an amount, for example in the form 12.50.",
    };
  }
  const whole = match[1];
  const fraction = match[2] ?? "";
  if (fraction.length > digits) {
    return {
      ok: false,
      message:
        digits === 0
          ? "This currency has no decimal places."
          : `Use at most ${digits} decimal ${digits === 1 ? "place" : "places"}.`,
    };
  }
  const minor = `${whole}${fraction.padEnd(digits, "0")}`.replace(
    /^0+(?=\d)/,
    "",
  );
  if (minor.length > MAX_DIGITS) {
    return { ok: false, message: "This amount is too large." };
  }
  return { ok: true, value: Number(minor) };
}

// Minor units (1250) as major units ("12.50").
export function majorFromMinor(minor: number, digits: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return String(minor);
  }
  const text = String(minor);
  if (digits === 0) {
    return text;
  }
  const padded = text.padStart(digits + 1, "0");
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

// A percentage ("2.5") as whole basis points (250), at most 100%.
export function basisPointsFromPercent(text: string): Parsed {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (
    match === null ||
    (match[1] === "" && (match[2] === undefined || match[2] === ""))
  ) {
    return {
      ok: false,
      message: "Enter a percentage, for example in the form 2.5.",
    };
  }
  const fraction = match[2] ?? "";
  if (fraction.length > 2) {
    return {
      ok: false,
      message: "Use at most two decimal places (whole basis points).",
    };
  }
  const points = Number(
    `${match[1] === "" ? "0" : match[1]}${fraction.padEnd(2, "0")}`,
  );
  if (points > 10000) {
    return { ok: false, message: "A percentage can't be above 100%." };
  }
  return { ok: true, value: points };
}

// Whole basis points (250) as a percentage ("2.5").
export function percentFromBasisPoints(points: number): string {
  if (!Number.isSafeInteger(points) || points < 0) {
    return String(points);
  }
  const whole = Math.trunc(points / 100);
  const rest = points % 100;
  return rest === 0
    ? String(whole)
    : `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}`;
}

// A whole number as typed ("1,800" or "1800").
export function wholeFromText(text: string): Parsed {
  const plain = plainNumber(text);
  if (!/^\d+$/.test(plain)) {
    return { ok: false, message: "Enter a whole number." };
  }
  const trimmed = plain.replace(/^0+(?=\d)/, "");
  if (trimmed.length > MAX_DIGITS) {
    return { ok: false, message: "This number is too large." };
  }
  return { ok: true, value: Number(trimmed) };
}

export type DurationUnit = "seconds" | "minutes" | "hours" | "days";

export const DURATION_SECONDS: Readonly<Record<DurationUnit, number>> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
};

export const DURATION_UNITS: readonly DurationUnit[] = Object.freeze([
  "seconds",
  "minutes",
  "hours",
  "days",
]);

// A stored number of seconds as the largest unit that divides it exactly.
export function durationOf(seconds: number): {
  readonly amount: number;
  readonly unit: DurationUnit;
} {
  for (const unit of ["days", "hours", "minutes"] as const) {
    if (seconds > 0 && seconds % DURATION_SECONDS[unit] === 0) {
      return { amount: seconds / DURATION_SECONDS[unit], unit };
    }
  }
  return { amount: seconds, unit: "seconds" };
}

// An amount of a unit as seconds.
export function secondsFrom(text: string, unit: DurationUnit): Parsed {
  const whole = wholeFromText(text);
  if (!whole.ok) {
    return whole;
  }
  const seconds = whole.value * DURATION_SECONDS[unit];
  return Number.isSafeInteger(seconds) && String(seconds).length <= MAX_DIGITS
    ? { ok: true, value: seconds }
    : { ok: false, message: "This duration is too long." };
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

// A deep copy of a JSON value (objects keep their key order).
export function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// The keys of a parameters object the schema does not describe (kept as
// they are by the editor).
export function otherKeys(
  schema: ParameterSchema,
  value: Record<string, unknown>,
): readonly string[] {
  if (schema.fields.length === 1 && schema.fields[0].kind === "requests") {
    return Object.keys(value).filter(
      (key) => !["schema", "default", "areas"].includes(key),
    );
  }
  const known = new Set(schema.fields.map((node) => node.key));
  return Object.keys(value).filter((key) => !known.has(key));
}
