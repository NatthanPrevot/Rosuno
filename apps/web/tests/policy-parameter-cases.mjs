// DEV-001 release 4 (pass 15b): policy parameter cases shared by the
// mirror's unit test (dev-001-release4-policy-schemas.test.mjs) and the
// disposable PostgreSQL parity proof (dev-001-policy-parameters-db-proof.mjs).
//
// Every value is synthetic test data built from the development test
// definitions (themselves development-only test values): the hand cases
// state what the database's approval check answers, read from its text
// (policy_parameters_approvable and the validators it calls); the generated
// variants change one key at a time, and the proof checks that the database
// and the mirror answer each the same.

import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";

const copy = (value) => JSON.parse(JSON.stringify(value));

export const definitionOf = (key) =>
  DEVELOPMENT_TEST_DEFINITIONS.find((d) => d.key === key);

// One case: the policy type, whether the scope is a jurisdiction's, the
// parameters, and (hand cases only) what the database answers.
function hand(name, type, scoped, parameters, expected) {
  return { name, type, scoped, parameters, expected };
}

function edit(key, change) {
  const d = definitionOf(key);
  const parameters = copy(d.parameters);
  change(parameters);
  return {
    type: d.policyTypeCode,
    scoped: d.scope === "jurisdiction",
    parameters,
  };
}

function editCase(name, key, change, expected) {
  const { type, scoped, parameters } = edit(key, change);
  return hand(name, type, scoped, parameters, expected);
}

export const HAND_CASES = Object.freeze([
  ...DEVELOPMENT_TEST_DEFINITIONS.map((d) =>
    hand(
      `development definition ${d.key}`,
      d.policyTypeCode,
      d.scope === "jurisdiction",
      copy(d.parameters),
      true,
    ),
  ),
  // Fee, a jurisdiction's amounts.
  editCase(
    "fee: client minimum above its maximum",
    "fee",
    (p) => {
      p.client_fee.minimum_minor = 3000;
    },
    false,
  ),
  editCase(
    "fee: client minimum equal to its maximum",
    "fee",
    (p) => {
      p.client_fee.minimum_minor = 2000;
    },
    true,
  ),
  editCase(
    "fee: lowest listed price above the highest",
    "fee",
    (p) => {
      p.listed_price_minimum_minor = 200000;
    },
    false,
  ),
  editCase(
    "fee: no lowest and no highest listed price",
    "fee",
    (p) => {
      p.listed_price_minimum_minor = null;
      p.listed_price_maximum_minor = null;
    },
    true,
  ),
  editCase(
    "fee: a listed price of zero",
    "fee",
    (p) => {
      p.listed_price_minimum_minor = 0;
    },
    false,
  ),
  editCase(
    "fee: 100% exactly",
    "fee",
    (p) => {
      p.platform_fee.basis_points = 10000;
    },
    true,
  ),
  editCase(
    "fee: above 100%",
    "fee",
    (p) => {
      p.platform_fee.basis_points = 10001;
    },
    false,
  ),
  editCase(
    "fee: quote validity under a minute",
    "fee",
    (p) => {
      p.quote_validity_seconds = 59;
    },
    false,
  ),
  editCase(
    "fee: quote validity of seven days",
    "fee",
    (p) => {
      p.quote_validity_seconds = 604800;
    },
    true,
  ),
  editCase(
    "fee: lowercase currency",
    "fee",
    (p) => {
      p.currency_code = "usd";
    },
    false,
  ),
  editCase(
    "fee: unknown rounding",
    "fee",
    (p) => {
      p.rounding = "nearest";
    },
    false,
  ),
  editCase(
    "fee: the platform options inside a jurisdiction's amounts",
    "fee",
    (p) => {
      p.permitted_durations_minutes = [30];
    },
    false,
  ),
  editCase(
    "fee: a fractional fixed amount",
    "fee",
    (p) => {
      p.client_fee.fixed_minor = 50.5;
    },
    false,
  ),
  editCase(
    "fee: a component without its maximum key",
    "fee",
    (p) => {
      delete p.other_required_fee.maximum_minor;
    },
    false,
  ),
  // Fee, the platform options.
  editCase(
    "fee options: a repeated length",
    "fee-options",
    (p) => {
      p.permitted_durations_minutes = [30, 30];
    },
    false,
  ),
  editCase(
    "fee options: a length of a day",
    "fee-options",
    (p) => {
      p.permitted_durations_minutes = [1440];
    },
    true,
  ),
  editCase(
    "fee options: a length over a day",
    "fee-options",
    (p) => {
      p.permitted_durations_minutes = [1441];
    },
    false,
  ),
  editCase(
    "fee options: no lengths",
    "fee-options",
    (p) => {
      p.permitted_durations_minutes = [];
    },
    false,
  ),
  editCase(
    "fee options: a format code with a capital",
    "fee-options",
    (p) => {
      p.permitted_modalities = ["Video"];
    },
    false,
  ),
  editCase(
    "fee options: two formats",
    "fee-options",
    (p) => {
      p.permitted_modalities = ["video", "phone_call"];
    },
    true,
  ),
  // Scheduling: optional keys; "Not set" is not 0.
  editCase(
    "scheduling: nothing set",
    "scheduling",
    (p) => {
      for (const key of Object.keys(p)) delete p[key];
    },
    true,
  ),
  editCase(
    "scheduling: a zero interval before a hold",
    "scheduling",
    (p) => {
      p.hold_pre_slot_interval_seconds = 0;
    },
    true,
  ),
  editCase(
    "scheduling: a zero hold cap",
    "scheduling",
    (p) => {
      p.pending_hold_cap = 0;
    },
    false,
  ),
  editCase(
    "scheduling: a null minimum notice",
    "scheduling",
    (p) => {
      p.minimum_notice_seconds = null;
    },
    false,
  ),
  editCase(
    "scheduling: an unknown key is left alone",
    "scheduling",
    (p) => {
      p.synthetic_other_key = { any: "value" };
    },
    true,
  ),
  editCase(
    "scheduling: a join window over a day",
    "scheduling",
    (p) => {
      p.consultation_join_window_seconds = 86401;
    },
    false,
  ),
  // DEV-001 release 6 staging fixes (20261220110000): the four optional
  // keys of the reconciliation corrections, and a Room closing at the booked
  // end (overrun 0).
  editCase(
    "scheduling: the Room closes at the booked end",
    "scheduling",
    (p) => {
      p.consultation_overrun_seconds = 0;
    },
    true,
  ),
  editCase(
    "scheduling: both payment reservations and a minimum response time",
    "scheduling",
    (p) => {
      p.scheduled_payment_reservation_seconds = 900;
      p.instant_payment_reservation_seconds = 300;
      p.scheduled_minimum_response_seconds = 600;
    },
    true,
  ),
  editCase(
    "scheduling: a zero payment reservation",
    "scheduling",
    (p) => {
      p.scheduled_payment_reservation_seconds = 0;
    },
    false,
  ),
  editCase(
    "scheduling: a payment reservation over thirty days",
    "scheduling",
    (p) => {
      p.instant_payment_reservation_seconds = 2592001;
    },
    false,
  ),
  editCase(
    "scheduling: a minimum response time as text",
    "scheduling",
    (p) => {
      p.scheduled_minimum_response_seconds = "600";
    },
    false,
  ),
  editCase(
    "scheduling: a 56-day booking horizon",
    "scheduling",
    (p) => {
      p.booking_horizon_days = 56;
    },
    true,
  ),
  editCase(
    "scheduling: a 57-day booking horizon",
    "scheduling",
    (p) => {
      p.booking_horizon_days = 57;
    },
    false,
  ),
  // DEV-001 release 6 staging fixes (P4, 20261221010000): the scheduling
  // model's optional keys and two hard cross-field rules.
  editCase(
    "scheduling: no P4 key at all",
    "scheduling",
    (p) => {
      for (const key of Object.keys(p)) {
        if (
          /^(preparation|recovery|start_grid|capture|scheduled_response_hours|model_s|attorney_)/.test(
            key,
          )
        ) {
          delete p[key];
        }
      }
    },
    true,
  ),
  editCase(
    "scheduling: zero buffers",
    "scheduling",
    (p) => {
      p.preparation_buffer_seconds = 0;
      p.recovery_buffer_seconds = 0;
    },
    true,
  ),
  editCase(
    "scheduling: a buffer over an hour",
    "scheduling",
    (p) => {
      p.recovery_buffer_seconds = 3601;
    },
    false,
  ),
  editCase(
    "scheduling: a 30-minute grid",
    "scheduling",
    (p) => {
      p.start_grid_minutes = 30;
    },
    true,
  ),
  editCase(
    "scheduling: a 20-minute grid",
    "scheduling",
    (p) => {
      p.start_grid_minutes = 20;
    },
    false,
  ),
  editCase(
    "scheduling: a capture verification under a minute",
    "scheduling",
    (p) => {
      p.capture_verification_seconds = 59;
    },
    false,
  ),
  // DEV-001 release 6 staging fixes (P2): the consultation timing values.
  editCase(
    "scheduling: the consultation timing values removed together",
    "scheduling",
    (p) => {
      delete p.consultation_auto_start_seconds;
      delete p.consultation_absence_report_seconds;
      delete p.consultation_client_absence_evidence_seconds;
      delete p.consultation_first_join_cutoff_seconds;
      delete p.consultation_waiting_tolerance_seconds;
    },
    true,
  ),
  editCase(
    "scheduling: one consultation timing value missing",
    "scheduling",
    (p) => {
      delete p.consultation_waiting_tolerance_seconds;
    },
    false,
  ),
  editCase(
    "scheduling: the absence report after the automatic start limit",
    "scheduling",
    (p) => {
      p.consultation_absence_report_seconds = 601;
    },
    false,
  ),
  editCase(
    "scheduling: the absence report at the automatic start limit",
    "scheduling",
    (p) => {
      p.consultation_absence_report_seconds = 600;
    },
    true,
  ),
  editCase(
    "scheduling: the absence evidence after the first-join cut-off",
    "scheduling",
    (p) => {
      p.consultation_client_absence_evidence_seconds = 901;
    },
    false,
  ),
  editCase(
    "scheduling: a zero automatic start",
    "scheduling",
    (p) => {
      p.consultation_auto_start_seconds = 0;
    },
    false,
  ),
  editCase(
    "scheduling: a first-join cut-off as text",
    "scheduling",
    (p) => {
      p.consultation_first_join_cutoff_seconds = "900";
    },
    false,
  ),
  editCase(
    "scheduling: response hours with an empty day and a day to midnight",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = {
        mon: [
          ["08:00", "12:00"],
          ["13:00", "24:00"],
        ],
        sun: [],
      };
    },
    true,
  ),
  editCase(
    "scheduling: response hours overlapping",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = {
        mon: [
          ["08:00", "12:00"],
          ["11:00", "14:00"],
        ],
      };
    },
    false,
  ),
  editCase(
    "scheduling: response hours ending before they start",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = { tue: [["20:00", "08:00"]] };
    },
    false,
  ),
  editCase(
    "scheduling: response hours with five spans",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = {
        wed: [
          ["01:00", "02:00"],
          ["03:00", "04:00"],
          ["05:00", "06:00"],
          ["07:00", "08:00"],
          ["09:00", "10:00"],
        ],
      };
    },
    false,
  ),
  editCase(
    "scheduling: response hours on an unknown day",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = { monday: [["08:00", "20:00"]] };
    },
    false,
  ),
  editCase(
    "scheduling: response hours with no day",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = {};
    },
    false,
  ),
  editCase(
    "scheduling: response hours at 24:30",
    "scheduling",
    (p) => {
      p.scheduled_response_hours = { thu: [["08:00", "24:30"]] };
    },
    false,
  ),
  editCase(
    "scheduling: a partial Model S group",
    "scheduling",
    (p) => {
      delete p.model_s_overnight_floor_seconds;
    },
    false,
  ),
  editCase(
    "scheduling: Model S without a minimum response time",
    "scheduling",
    (p) => {
      delete p.scheduled_minimum_response_seconds;
    },
    false,
  ),
  editCase(
    "scheduling: no Model S, with a minimum response time",
    "scheduling",
    (p) => {
      for (const key of [
        "scheduled_response_hours",
        "model_s_target_share_percent",
        "model_s_overnight_floor_seconds",
        "model_s_overnight_working_cap_seconds",
      ]) {
        delete p[key];
      }
    },
    true,
  ),
  editCase(
    "scheduling: a share of 0 percent",
    "scheduling",
    (p) => {
      p.model_s_target_share_percent = 0;
    },
    false,
  ),
  editCase(
    "scheduling: an overnight working cap under a minute",
    "scheduling",
    (p) => {
      p.model_s_overnight_working_cap_seconds = 59;
    },
    false,
  ),
  editCase(
    "scheduling: time kept before a hold longer than the notice",
    "scheduling",
    (p) => {
      p.hold_pre_slot_interval_seconds = 2701;
    },
    false,
  ),
  editCase(
    "scheduling: time kept before a hold equal to the notice",
    "scheduling",
    (p) => {
      p.hold_pre_slot_interval_seconds = 2700;
    },
    true,
  ),
  editCase(
    "scheduling: an attorney option listed twice",
    "scheduling",
    (p) => {
      p.attorney_recovery_buffer_options_seconds = [300, 300];
    },
    false,
  ),
  editCase(
    "scheduling: no attorney option",
    "scheduling",
    (p) => {
      p.attorney_preparation_buffer_options_seconds = [];
    },
    false,
  ),
  editCase(
    "scheduling: eleven attorney notice options",
    "scheduling",
    (p) => {
      p.attorney_minimum_notice_options_seconds = [
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
      ];
    },
    false,
  ),
  editCase(
    "notification: no reminders",
    "notification",
    (p) => {
      delete p.consultation_reminder_offsets_seconds;
    },
    true,
  ),
  editCase(
    "notification: a reminder under a minute",
    "notification",
    (p) => {
      p.consultation_reminder_offsets_seconds = [59];
    },
    false,
  ),
  editCase(
    "notification: five reminders",
    "notification",
    (p) => {
      p.consultation_reminder_offsets_seconds = [60, 120, 180, 240, 300];
    },
    false,
  ),
  editCase(
    "notification: a reminder over a week",
    "notification",
    (p) => {
      p.consultation_reminder_offsets_seconds = [604801];
    },
    false,
  ),
  // Bookability.
  editCase(
    "bookability: no presence window",
    "bookability",
    (p) => {
      delete p.presence_window_seconds;
    },
    false,
  ),
  editCase(
    "bookability: an unknown key is left alone",
    "bookability",
    (p) => {
      p.synthetic_other_key = 1;
    },
    true,
  ),
  // Referral.
  editCase(
    "referral: no keys",
    "referral",
    (p) => {
      delete p.outcome_codes;
      delete p.request_message_maximum_characters;
    },
    true,
  ),
  editCase(
    "referral: an empty outcome list",
    "referral",
    (p) => {
      p.outcome_codes = [];
    },
    false,
  ),
  editCase(
    "referral: a repeated outcome",
    "referral",
    (p) => {
      p.outcome_codes = ["synthetic_closed", "synthetic_closed"];
    },
    false,
  ),
  editCase(
    "referral: a one-letter outcome",
    "referral",
    (p) => {
      p.outcome_codes = ["a"];
    },
    false,
  ),
  // Payment flow.
  editCase(
    "payment flow: an unknown capture",
    "payment-flow",
    (p) => {
      p.instant.capture = "later";
    },
    false,
  ),
  editCase(
    "payment flow: a third path",
    "payment-flow",
    (p) => {
      p.other = {
        authorization: "at_attorney_acceptance",
        capture: "at_authorization",
      };
    },
    false,
  ),
  // Engagement.
  editCase(
    "engagement: no message window",
    "engagement",
    (p) => {
      delete p.post_consultation_message_window_seconds;
    },
    true,
  ),
  editCase(
    "engagement: a zero message window",
    "engagement",
    (p) => {
      p.post_consultation_message_window_seconds = 0;
    },
    true,
  ),
  editCase(
    "engagement: an extra key",
    "engagement",
    (p) => {
      p.extra = true;
    },
    false,
  ),
  // Notification.
  editCase(
    "notification: an unknown type",
    "notification",
    (p) => {
      p.critical_notification_types = ["synthetic_type"];
    },
    false,
  ),
  editCase(
    "notification: empty lists",
    "notification",
    (p) => {
      p.critical_notification_types = [];
      p.acknowledgement_required_types = [];
    },
    true,
  ),
  editCase(
    "notification: a repeated type",
    "notification",
    (p) => {
      p.critical_notification_types = ["request_accepted", "request_accepted"];
    },
    false,
  ),
  editCase(
    "notification: a pass 7 type",
    "notification",
    (p) => {
      p.critical_notification_types = ["application_status_changed"];
    },
    true,
  ),
  // Complaint.
  editCase(
    "complaint: an empty resolution list",
    "complaint",
    (p) => {
      p.resolution_codes = [];
    },
    false,
  ),
  editCase(
    "complaint: an extra key",
    "complaint",
    (p) => {
      p.extra = [];
    },
    false,
  ),
  // Eligibility.
  editCase(
    "eligibility: a status both disqualifying and cleared",
    "eligibility",
    (p) => {
      p.discipline.cleared_statuses = ["synthetic-revoked"];
    },
    false,
  ),
  editCase(
    "eligibility: no qualifying status",
    "eligibility",
    (p) => {
      p.license.qualifying_reported_statuses = [];
    },
    false,
  ),
  editCase(
    "eligibility: a blank status",
    "eligibility",
    (p) => {
      p.license.qualifying_reported_statuses = ["  "];
    },
    false,
  ),
  editCase(
    "eligibility: empty discipline lists",
    "eligibility",
    (p) => {
      p.discipline.disqualifying_statuses = [];
      p.discipline.cleared_statuses = [];
    },
    true,
  ),
  editCase(
    "eligibility: a minimum without its currency",
    "eligibility",
    (p) => {
      p.insurance.minimum_per_occurrence_minor = 100000;
    },
    false,
  ),
  editCase(
    "eligibility: a minimum with its currency",
    "eligibility",
    (p) => {
      p.insurance.minimum_per_occurrence_minor = 100000;
      p.insurance.currency_code = "USD";
    },
    true,
  ),
  editCase(
    "eligibility: a zero-day evidence age",
    "eligibility",
    (p) => {
      p.license.evidence_max_age_days = 0;
    },
    false,
  ),
  editCase(
    "eligibility: a missing insurance key",
    "eligibility",
    (p) => {
      delete p.insurance.evidence_max_age_days;
    },
    false,
  ),
  editCase(
    "eligibility: another schema",
    "eligibility",
    (p) => {
      p.schema = "rosuno.attorney_eligibility.v2";
    },
    false,
  ),
  // Practice-area request requirements.
  editCase(
    "requests: no default",
    "practice-area-request",
    (p) => {
      p.default = null;
    },
    true,
  ),
  editCase(
    "requests: required documents with room for none",
    "practice-area-request",
    (p) => {
      p.default.area.documents = { required: true, max_count: 0 };
    },
    false,
  ),
  editCase(
    "requests: six documents",
    "practice-area-request",
    (p) => {
      p.default.area.documents.max_count = 6;
    },
    false,
  ),
  editCase(
    "requests: a question with an empty label",
    "practice-area-request",
    (p) => {
      p.default.area.questions[0].label = "";
    },
    false,
  ),
  editCase(
    "requests: a label with a trailing space",
    "practice-area-request",
    (p) => {
      p.default.area.questions[0].label = "DEV TEST question ";
    },
    false,
  ),
  editCase(
    "requests: two questions with one key",
    "practice-area-request",
    (p) => {
      p.default.area.questions.push({ ...p.default.area.questions[0] });
    },
    false,
  ),
  editCase(
    "requests: an answer of 4000 characters",
    "practice-area-request",
    (p) => {
      p.default.area.questions[0].max_length = 4000;
    },
    true,
  ),
  editCase(
    "requests: an answer of 4001 characters",
    "practice-area-request",
    (p) => {
      p.default.area.questions[0].max_length = 4001;
    },
    false,
  ),
  editCase(
    "requests: one practice area's own requirements",
    "practice-area-request",
    (p) => {
      p.areas = { synthetic_area: { area: null, subcategories: null } };
    },
    true,
  ),
  editCase(
    "requests: a practice area with null requirements",
    "practice-area-request",
    (p) => {
      p.areas = { synthetic_area: null };
    },
    false,
  ),
  editCase(
    "requests: a practice area code with a capital",
    "practice-area-request",
    (p) => {
      p.areas = { Synthetic: { area: null, subcategories: null } };
    },
    false,
  ),
  editCase(
    "requests: no acknowledgments and no questions",
    "practice-area-request",
    (p) => {
      p.default.subcategories.questions = [];
      p.default.subcategories.acknowledgments = [];
    },
    true,
  ),
  // Profile photo.
  editCase(
    "photo: no acknowledgment",
    "profile-photo",
    (p) => {
      p.acknowledgment_text = null;
    },
    true,
  ),
  editCase(
    "photo: an empty acknowledgment",
    "profile-photo",
    (p) => {
      p.acknowledgment_text = "";
    },
    false,
  ),
  // Types without a check.
  hand("payment: any object", "payment", true, { anything: [1, 2, 3] }, true),
  hand("retention: any object", "retention", false, { synthetic: "x" }, true),
]);

// The variants of one definition: each key (at any depth) removed, set to
// null, to a string, to a negative, fractional or very large number, to a
// list and to a boolean, and one unknown key added at each object.
function paths(value, prefix = []) {
  const out = [];
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      const here = [...prefix, key];
      out.push(here);
      out.push(...paths(value[key], here));
    }
  }
  return out;
}

function setAt(root, path, next) {
  const parent = path.slice(0, -1).reduce((v, k) => v[k], root);
  const key = path[path.length - 1];
  if (next === undefined) {
    if (Array.isArray(parent)) {
      parent.splice(Number(key), 1);
    } else {
      delete parent[key];
    }
  } else {
    parent[key] = next;
  }
}

const REPLACEMENTS = [undefined, null, "x", -1, 1.5, 1e13, [], true, 0, 1];

export function generatedCases() {
  const cases = [];
  for (const d of DEVELOPMENT_TEST_DEFINITIONS) {
    const scoped = d.scope === "jurisdiction";
    for (const path of paths(d.parameters)) {
      for (const replacement of REPLACEMENTS) {
        const parameters = copy(d.parameters);
        setAt(parameters, path, replacement);
        cases.push({
          name: `${d.key} ${path.join(".")} = ${JSON.stringify(replacement) ?? "removed"}`,
          type: d.policyTypeCode,
          scoped,
          parameters,
        });
      }
    }
    for (const path of [[], ...paths(d.parameters)]) {
      const parameters = copy(d.parameters);
      const target = path.reduce((v, k) => v[k], parameters);
      if (
        target !== null &&
        typeof target === "object" &&
        !Array.isArray(target)
      ) {
        target.synthetic_extra = 1;
        cases.push({
          name: `${d.key} ${path.join(".") || "(top)"} + synthetic_extra`,
          type: d.policyTypeCode,
          scoped,
          parameters,
        });
      }
    }
  }
  return cases;
}
