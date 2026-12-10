// DEV-001: the development test configuration (owner request).
//
// Pure and dependency-free: the thirteen development policy versions the
// owner's staging runbook (section A10) creates by hand, and (DEV-001 pass 6)
// two more for the pass 5 features, as frozen constants,
// so one staff action can create them through the existing policy creation
// use case. They are development-only test values: they decide no product,
// legal, regulatory, payment or eligibility policy, they are created only as
// development configuration (never approved, never selected in production,
// refused there by the application and by the database), and every label
// starts with the fixed prefix below. No id is written here: "jurisdiction"
// names the jurisdiction the development regulatory mode maps to, resolved
// at run time from the caller's own reads, and "global" names the
// jurisdiction-free scope.

export const DEVELOPMENT_TEST_LABEL_PREFIX = "DEV TEST";

// The one value the confirmation posts (the server action refuses any other).
export const DEVELOPMENT_TEST_CONFIRMATION = "create";

export type DevelopmentTestScope = "jurisdiction" | "global";

export type DevelopmentTestDefinition = {
  readonly key: string;
  readonly policyTypeCode: string;
  // The policy type as the confirmation names it.
  readonly title: string;
  readonly scope: DevelopmentTestScope;
  // True for the versions created with the development regulatory mode.
  readonly regulatoryMode: boolean;
  readonly versionLabel: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) {
      frozen(entry);
    }
    Object.freeze(value);
  }
  return value;
}

// DEV-001 pass 6: the placeholder every development acknowledgment carries
// (never final wording).
export const DEVELOPMENT_PLACEHOLDER_TEXT = "[final text pending counsel]";

function developmentRequestRequirements(): Record<string, unknown> {
  return {
    statement_required: true,
    questions: [
      {
        key: "dev_test_question",
        label: "DEV TEST question",
        help: null,
        required: true,
        max_length: 500,
      },
    ],
    documents: { required: false, max_count: 2 },
    acknowledgments: [
      { key: "dev_test_acknowledgment", text: DEVELOPMENT_PLACEHOLDER_TEXT },
    ],
  };
}

function definition(
  key: string,
  policyTypeCode: string,
  title: string,
  scope: DevelopmentTestScope,
  regulatoryMode: boolean,
  parameters: Record<string, unknown>,
): DevelopmentTestDefinition {
  return {
    key,
    policyTypeCode,
    title,
    scope,
    regulatoryMode,
    versionLabel: `${DEVELOPMENT_TEST_LABEL_PREFIX} ${key.replaceAll("-", " ")} v1`,
    parameters,
  };
}

// Exactly the runbook's types, scopes, regulatory mode use and JSON
// parameters (OWNER-STAGING-RUNBOOK.md, A10.1 to A10.13), in its order.
export const DEVELOPMENT_TEST_DEFINITIONS: readonly DevelopmentTestDefinition[] =
  frozen([
    definition(
      "eligibility",
      "eligibility",
      "Eligibility",
      "jurisdiction",
      false,
      {
        schema: "rosuno.attorney_eligibility.v1",
        license: {
          qualifying_reported_statuses: ["synthetic-active"],
          evidence_max_age_days: 30,
        },
        insurance: {
          required: false,
          evidence_max_age_days: null,
          minimum_per_occurrence_minor: null,
          minimum_aggregate_minor: null,
          currency_code: null,
        },
        discipline: {
          disqualifying_statuses: ["synthetic-revoked"],
          cleared_statuses: ["synthetic-cleared"],
        },
        practice_area: {
          authorisation_required: true,
        },
      },
    ),
    definition(
      "scheduling",
      "scheduling",
      "Scheduling",
      "global",
      false,
      // DEV-001 platform defaults: this is the platform operational default
      // (the version for all jurisdictions): every jurisdiction without a
      // scheduling version of its own inherits it (policy_select_version), so
      // no per-jurisdiction copy is created.
      // DEV-001 release 6 staging fixes (P4): the scheduling model's
      // reference values (spec section 7; the owner adopted them as Staging
      // configuration on 2026-12-07; development values only, never code
      // defaults): buffers 5 / 10 minutes, a 15-minute local grid, response
      // hours Monday to Friday 8 AM to 8 PM with every Model S value, a
      // ceiling of one day, minimum notice 45 minutes (preparation + kept
      // time + payment time + minimum response), 21 days ahead and no
      // room-closing grace. DEV-001 release 6 staging fixes (P2): the
      // consultation timing reference values (P2 spec section 7: automatic
      // start 10 minutes, report from 5, absence recorded at 10, first-join
      // cut-off 15, waiting tolerance 2; development values only).
      // DEV-001 release 6 staging fixes (P3): the rescheduling minimum's
      // reference value (P3 spec section 7: 5 minutes; development only).
      {
        minimum_notice_seconds: 2700,
        instant_request_response_window_seconds: 300,
        scheduled_request_response_window_seconds: 86400,
        hold_response_window_seconds: 3600,
        hold_pre_slot_interval_seconds: 900,
        pending_hold_cap: 50,
        consultation_join_window_seconds: 600,
        consultation_overrun_seconds: 0,
        scheduled_payment_reservation_seconds: 900,
        instant_payment_reservation_seconds: 300,
        scheduled_minimum_response_seconds: 600,
        booking_horizon_days: 21,
        preparation_buffer_seconds: 300,
        recovery_buffer_seconds: 600,
        start_grid_minutes: 15,
        capture_verification_seconds: 600,
        consultation_auto_start_seconds: 600,
        consultation_absence_report_seconds: 300,
        consultation_client_absence_evidence_seconds: 600,
        consultation_first_join_cutoff_seconds: 900,
        consultation_waiting_tolerance_seconds: 120,
        talk_now_grace_seconds: 120,
        talk_now_arrival_seconds: 600,
        talk_now_second_opportunity_seconds: 120,
        talk_now_client_cutoff_seconds: 600,
        reschedule_minimum_response_seconds: 300,
        scheduled_response_hours: {
          mon: [["08:00", "20:00"]],
          tue: [["08:00", "20:00"]],
          wed: [["08:00", "20:00"]],
          thu: [["08:00", "20:00"]],
          fri: [["08:00", "20:00"]],
        },
        model_s_target_share_percent: 50,
        model_s_overnight_floor_seconds: 43200,
        model_s_overnight_working_cap_seconds: 3600,
        attorney_preparation_buffer_options_seconds: [0, 300, 600],
        attorney_recovery_buffer_options_seconds: [300, 600],
        attorney_minimum_notice_options_seconds: [2700, 3600, 7200, 86400],
      },
    ),
    // DEV-001 pass 5 (the owner's decision of 2026-11-29: Talk Now stays on
    // in a background tab while presence stays reliable): 180 seconds, so a
    // background tab the browser slows to about one heartbeat a minute
    // survives one late beat (PASS5 recommendation; development value only).
    definition("bookability", "bookability", "Bookability", "global", false, {
      presence_window_seconds: 180,
    }),
    definition("referral", "referral", "Referral", "jurisdiction", false, {
      outcome_codes: ["synthetic_closed"],
      request_message_maximum_characters: 200,
    }),
    definition(
      "fee",
      "fee",
      "Fee (jurisdiction amounts)",
      "jurisdiction",
      false,
      {
        currency_code: "USD",
        // DEV-001 release 6 staging fixes (P4): at least the scheduled
        // payment time plus the response ceiling (900 + 86400), so the quote
        // never shortens a response deadline.
        quote_validity_seconds: 87300,
        listed_price_minimum_minor: 1000,
        listed_price_maximum_minor: 100000,
        rounding: "half_up",
        platform_fee: {
          basis_points: 1000,
          fixed_minor: 0,
          minimum_minor: null,
          maximum_minor: null,
        },
        client_fee: {
          basis_points: 250,
          fixed_minor: 50,
          minimum_minor: 100,
          maximum_minor: 2000,
        },
        other_required_fee: {
          basis_points: 100,
          fixed_minor: 0,
          minimum_minor: null,
          maximum_minor: null,
        },
      },
    ),
    definition(
      "fee-options",
      "fee",
      "Fee (platform options)",
      "global",
      false,
      {
        permitted_durations_minutes: [30, 60, 90],
        permitted_modalities: ["video"],
      },
    ),
    definition(
      "notification",
      "notification",
      "Notification",
      "global",
      false,
      {
        critical_notification_types: ["request_accepted"],
        acknowledgement_required_types: ["consultation_ready"],
        // DEV-001 release 6 staging fixes (P4): reminders 24 hours and 15
        // minutes before a scheduled consultation (development values).
        consultation_reminder_offsets_seconds: [86400, 900],
      },
    ),
    definition("complaint", "complaint", "Complaint", "jurisdiction", false, {
      category_codes: ["synthetic_category", "synthetic_other_category"],
      resolution_codes: ["synthetic_resolution"],
    }),
    definition(
      "payment-flow",
      "payment_flow",
      "Payment flow",
      "jurisdiction",
      true,
      {
        instant: {
          authorization: "before_attorney_decision",
          capture: "at_attorney_acceptance",
        },
        scheduled: {
          authorization: "before_attorney_decision",
          capture: "at_attorney_acceptance",
        },
      },
    ),
    definition("payment", "payment", "Payment", "jurisdiction", true, {}),
    definition(
      "cancellation",
      "cancellation",
      "Cancellation",
      "jurisdiction",
      true,
      {},
    ),
    definition("refund", "refund", "Refund", "jurisdiction", true, {}),
    definition("engagement", "engagement", "Engagement", "jurisdiction", true, {
      consultation_creation: "attorney_acceptance",
      engagement_effective: "at_consultation_start",
      post_consultation_message_window_seconds: 86400,
    }),
    // DEV-001 pass 6 (PASS5-SPEC I-6): test requirements for practice-area
    // requests at platform scope (every jurisdiction falls back to it), so
    // Staging can exercise the request, its statement, one test question,
    // supporting documents and one acknowledgment. The question and the
    // acknowledgment are test placeholders, not counsel's wording; the real
    // requirements are the owner's or counsel's (PASS5 §6.4).
    definition(
      "practice-area-request",
      "practice_area_request",
      "Practice-area request requirements",
      "global",
      false,
      {
        schema: "rosuno.practice_area_request.v1",
        default: {
          area: developmentRequestRequirements(),
          subcategories: developmentRequestRequirements(),
        },
      },
    ),
    // DEV-001 pass 6 (PASS5-SPEC I-6): test photo settings at platform scope:
    // staff review every photo, and the acknowledgment is the placeholder,
    // not consent wording (PASS5 §6.6).
    definition(
      "profile-photo",
      "profile_photo",
      "Attorney profile photo",
      "global",
      false,
      {
        schema: "rosuno.profile_photo.v1",
        review_required: true,
        acknowledgment_text: DEVELOPMENT_PLACEHOLDER_TEXT,
      },
    ),
  ]);
