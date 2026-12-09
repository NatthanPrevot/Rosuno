// Wording of the reference catalogs' staff pages and the authenticator reset
// (DEV-001 release 6, pass 18c).
//
// Fixed interface wording only: plain names for the policy types a
// jurisdiction's page shows, the readiness words staff filter by, the
// selector's outcomes, and the related records a dependency summary counts.
// No policy value, fee, legal requirement or launch rule is written here;
// every such value is configuration read from the database, and a policy
// with no approved version is shown as "Not decided".

import type {
  ManagedPolicy,
  ManagedPolicyType,
  Readiness,
} from "../application/staff-catalogs.ts";
import { humanizeCode } from "./code-labels.ts";
import { DEVELOPMENT_TEST_POLICY } from "./development-test-policy.ts";
import type { Tone } from "./design-system.tsx";

type Label = { readonly label: string; readonly tone: Tone };

export const POLICY_TYPE_WORDS: Readonly<Record<ManagedPolicyType, string>> =
  Object.freeze({
    eligibility: "Attorney eligibility",
    fee: "Platform fees",
    payment_flow: "Payment architecture",
    payment: "Payment terms",
    scheduling: "Scheduling",
    bookability: "Who can be booked",
    referral: "Referrals",
    cancellation: "Cancellation",
    refund: "Refunds",
    practice_area_request: "Practice-area requests",
    profile_photo: "Profile photos",
    complaint: "Complaints",
    engagement: "Engagement terms",
  });

export const READINESS_LABELS: Readonly<Record<Readiness, Label>> =
  Object.freeze({
    live: { label: "Live", tone: "success" },
    ready: { label: "Ready to launch", tone: "information" },
    in_progress: { label: "In progress", tone: "warning" },
    not_started: { label: "Not started", tone: "neutral" },
  });

export const READINESS_NOTES: Readonly<Record<Readiness, string>> =
  Object.freeze({
    live: "Open to clients.",
    ready:
      "Every required launch gate has passed and every core policy is decided; a launch authorization and the status change remain.",
    in_progress: "Some configuration exists; something is still missing.",
    not_started: "Nothing is configured yet.",
  });

// The selector's answer for one policy, in words.
export function policyOutcomeLabel(policy: ManagedPolicy): Label {
  switch (policy.outcome) {
    case "selected":
      // DEV-001 release 6 (pass 18e; owner decision #53): a development
      // test version is never shown as decided.
      return policy.developmentOnly === true
        ? { label: DEVELOPMENT_TEST_POLICY, tone: "warning" }
        : { label: "Decided", tone: "success" };
    case "no_applicable_policy":
      return { label: "Not decided", tone: "neutral" };
    case "policy_conflict":
      return { label: "Conflict", tone: "error" };
    // Release 6 staging fixes: a mode-bound policy (payment architecture,
    // engagement, cancellation, refunds) is resolved for the jurisdiction's
    // one active regulatory mode, as the marketplace does.
    case "regulatory_mode_unavailable":
      return { label: "Not decided", tone: "neutral" };
    case "regulatory_mode_conflict":
      return { label: "Conflict", tone: "error" };
    default:
      return { label: "Could not be determined", tone: "warning" };
  }
}

export function policyOutcomeNote(policy: ManagedPolicy): string {
  switch (policy.outcome) {
    case "selected":
      if (policy.inherited) {
        return policy.developmentOnly === true
          ? "Inherited from the platform default (a development test version: a test value for this development or staging database, never applied in production)."
          : "Inherited from the platform default.";
      }
      return policy.developmentOnly === true
        ? "Only a development test version applies here. It is a test value for this development or staging database, not a regulatory requirement, and it never applies in production."
        : "An approved version applies.";
    case "no_applicable_policy":
      return "No approved version applies here yet.";
    case "policy_conflict":
      return "More than one approved version applies; Approvals must resolve it.";
    case "regulatory_mode_unavailable":
      return "No regulatory mode is active here, so no version of this policy applies.";
    case "regulatory_mode_conflict":
      return "More than one regulatory mode is active here; only one may be, so no version of this policy applies.";
    default:
      return "The applicable version could not be determined in this environment.";
  }
}

// The related records a dependency summary counts, in plain words.
const RELATION_WORDS: Readonly<Record<string, string>> = Object.freeze({
  audit_events: "Audit history entries",
  capability_grants: "Staff permissions scoped to it",
  service_areas: "Service areas",
  jurisdiction_regulatory_modes: "Regulatory mode assignments",
  policy_versions: "Policy versions",
  launch_gates: "Launch gates",
  launch_authorizations: "Launch authorizations",
  licenses: "Attorney licences",
  insurance_records: "Insurance records",
  discipline_records: "Discipline records",
  practice_area_authorisations: "Practice-area authorisations",
  verification_evidence: "Verification evidence",
  eligibility_evaluations: "Eligibility evaluations",
  jurisdiction_assessments: "Jurisdiction assessments",
  referrals: "Referrals",
  payment_transactions: "Payments",
  retention_rules: "Retention rules",
  complaint_cases: "Complaints",
  practice_area_requests: "Practice-area requests",
  intake_revisions: "Client intake answers",
  practice_area_subcategories: "Specializations",
  practice_area_presentations: "Home page text",
  attorney_practice_subcategories: "Attorneys' chosen specializations",
});

export function relationWords(
  relation: string,
  via: "subcategory" | "parameters" | null,
): string {
  const words = RELATION_WORDS[relation] ?? humanizeCode(relation);
  return via === "subcategory"
    ? `${words} (through a specialization)`
    : via === "parameters"
      ? `${words} (naming it in their settings)`
      : words;
}

export const RESET_METHOD_NONE =
  "No approved identity check is configured yet. Add the checks your approved policy names under Jurisdictions › Licence, insurance and identity-check options; until then no reset can be made.";
