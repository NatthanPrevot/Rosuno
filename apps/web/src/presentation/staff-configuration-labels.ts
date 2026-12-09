// Staff configuration presentation wording (MVP-001 S1).
//
// Fixed interface wording only: the names of the staff surfaces, the labels
// of the database's own lifecycle states, and one fixed message for every
// action outcome and refusal reason. No policy value, jurisdiction, launch
// rule, or capability decision is written here; every such value is
// configuration read from the database.

import { humanizeCode } from "./code-labels.ts";
import type {
  Ambiguity,
  AssessmentReviewStatus,
  AssessmentSource,
  ConfigurationActionState,
  GrantState,
  JobGroup,
  JobState,
  LifecycleState,
  PolicyStatus,
  RefusalReason,
  ReviewDecision,
  ReviewGroup,
  StaffSurface,
} from "../application/staff-configuration.ts";
import type { EnvironmentBinding } from "../application/environment-binding.ts";
import type { Tone } from "./design-system.tsx";

type Label = { readonly label: string; readonly tone: Tone };

export const SURFACE_LINKS: Readonly<
  Record<
    StaffSurface,
    {
      readonly href: string;
      readonly title: string;
      readonly summary: string;
    }
  >
> = Object.freeze({
  verification: {
    href: "/staff/verification",
    title: "Verification review",
    summary: "Review attorney applications and professional records.",
  },
  policies: {
    href: "/staff/policies",
    title: "Policy configuration",
    summary:
      "Draft, review, approve, schedule, and end policy versions and their authority references.",
  },
  jurisdictions: {
    href: "/staff/jurisdictions",
    title: "Jurisdictions",
    summary:
      "Create jurisdictions, change their lifecycle, and add service areas.",
  },
  launch: {
    href: "/staff/launch",
    title: "Launch gates and authorization",
    summary:
      "Define launch gates, record their evaluations, and grant or revoke launch authorization.",
  },
  catalog: {
    href: "/staff/catalog",
    title: "Practice-area catalog",
    summary: "Add practice areas and make them active or inactive.",
  },
  capabilities: {
    href: "/staff/capabilities",
    title: "Staff capabilities",
    summary: "Grant and revoke staff capabilities.",
  },
  intake: {
    href: "/staff/intake-configuration",
    title: "Intake configuration",
    summary: "Publish new intake question-set versions.",
  },
  // MVP-001 S3 part 2.
  "jurisdiction-review": {
    href: "/staff/jurisdiction-review",
    title: "Jurisdiction assessment review",
    summary:
      "Review the jurisdictions submitted Intakes name, as suggestions that may be relevant, never as governing law.",
  },
  jobs: {
    href: "/staff/jobs",
    title: "Operational jobs",
    summary:
      "See escalated, waiting, and finished background jobs, and retry or cancel them.",
  },
  // MVP-001 S7.
  finance: {
    href: "/staff/finance",
    title: "Finance",
    summary:
      "See transactions, ledger entries and reconciliation exceptions, request refunds, and ask for reconciliation.",
  },
  // MVP-001 S11.
  consultations: {
    href: "/staff/consultations",
    title: "Consultation operations",
    summary:
      "See consultations nobody ended, record their outcome from the attendance evidence, and review operations items.",
  },
  reviews: {
    href: "/staff/reviews",
    title: "Review moderation",
    summary:
      "Read submitted client reviews, publish or reject them, and take a published review down.",
  },
  complaints: {
    href: "/staff/complaints",
    title: "Complaints",
    summary:
      "See reported problems, assign them, and move them through review and escalation.",
  },
  "legal-holds": {
    href: "/staff/legal-holds",
    title: "Legal Holds",
    summary: "Place and release Legal Holds, and see which are in force.",
  },
  compliance: {
    href: "/staff/compliance",
    title: "Compliance review items",
    summary:
      "Review the eligibility and jurisdiction changes that affect open requests and consultations.",
  },
  // MVP-001 S11 pass 2.
  operations: {
    href: "/staff/operations",
    title: "Operations dashboard",
    summary:
      "See counts of background jobs, notifications, review items, consultations and requests that need attention.",
  },
  "system-health": {
    href: "/staff/system-health",
    title: "System health",
    summary:
      "See the recorded environment, the scheduled sweeps and whether each provider is configured.",
  },
  analytics: {
    href: "/staff/analytics",
    title: "Marketplace analytics",
    summary:
      "See counts of requests, consultations, reviews and attorneys over a chosen window, and provider health.",
  },
  audit: {
    href: "/staff/audit",
    title: "Audit and security events",
    summary: "Search the audit record and the security events, read-only.",
  },
  clients: {
    href: "/staff/clients",
    title: "Client accounts",
    summary:
      "See client account details and counts, and suspend or reactivate an account.",
  },
  referrals: {
    href: "/staff/referrals",
    title: "Referral operations",
    summary: "See referrals, their outcomes and the requests they led to.",
  },
  "finance-summary": {
    href: "/staff/finance/summary",
    title: "Financial activity summary",
    summary:
      "See ledger totals, transaction states, refunds and disputes for a chosen period.",
  },
  // MVP-001 S11 PS-A6.
  "break-glass": {
    href: "/staff/break-glass",
    title: "Break-glass access",
    summary:
      "Request time-limited, audited read access to one consultation with a reason; holders of the approval capability approve or revoke requests.",
  },
  "data-requests": {
    href: "/staff/data-requests",
    title: "Data requests",
    summary:
      "See the data requests clients submit, assign them and record a decision.",
  },
  // DEV-001: the website and appearance studio.
  appearance: {
    href: "/staff/appearance",
    title: "Website & appearance",
    summary:
      "Change the site’s colours, fonts, page text and sections, preview them, and publish when ready.",
  },
});

// MVP-001 S11 pass 2: the areas the staff home groups its links into, in
// order, each with the surfaces it holds. Only the surfaces the caller holds
// are listed, so an area without one is not shown.
export const SURFACE_AREAS: readonly {
  readonly id: string;
  readonly title: string;
  readonly surfaces: readonly StaffSurface[];
}[] = Object.freeze([
  {
    id: "operations",
    title: "Operations",
    surfaces: ["operations", "analytics", "consultations", "jobs"],
  },
  { id: "attorneys", title: "Attorneys", surfaces: ["verification"] },
  {
    id: "policy-and-launch",
    title: "Policy and launch",
    surfaces: ["policies", "jurisdictions", "launch", "catalog"],
  },
  {
    id: "security-and-audit",
    title: "Security and audit",
    surfaces: ["capabilities", "audit", "break-glass"],
  },
  {
    id: "clients",
    title: "Clients",
    surfaces: ["intake", "jurisdiction-review", "clients", "data-requests"],
  },
  { id: "referrals", title: "Referrals", surfaces: ["referrals"] },
  {
    id: "compliance",
    title: "Compliance",
    surfaces: ["compliance", "complaints", "reviews", "legal-holds"],
  },
  {
    id: "finance",
    title: "Finance",
    surfaces: ["finance", "finance-summary"],
  },
  { id: "system-health", title: "System health", surfaces: ["system-health"] },
  // DEV-001: the website and appearance studio.
  { id: "website", title: "Website", surfaces: ["appearance"] },
]);

// MVP-001 S2: the operational job states and the groups the job view lists.
export const JOB_STATE_LABELS: Readonly<Record<JobState, Label>> =
  Object.freeze({
    pending: { label: "Waiting", tone: "information" },
    running: { label: "Running", tone: "information" },
    completed: { label: "Completed", tone: "success" },
    escalated: { label: "Escalated", tone: "error" },
    cancelled: { label: "Cancelled", tone: "neutral" },
  });

export const JOB_GROUP_LINKS: Readonly<
  Record<JobGroup, { readonly href: string; readonly title: string }>
> = Object.freeze({
  escalated: { href: "/staff/jobs", title: "Escalated" },
  open: { href: "/staff/jobs?state=open", title: "Waiting or running" },
  finished: { href: "/staff/jobs?state=finished", title: "Finished" },
});

// MVP-001 S3 part 2: the jurisdiction assessment review. A review records
// whether a named jurisdiction may be relevant; it never asserts governing
// law, and several named jurisdictions stay several.
export const REVIEW_GROUP_LINKS: Readonly<
  Record<ReviewGroup, { readonly href: string; readonly title: string }>
> = Object.freeze({
  unreviewed: { href: "/staff/jurisdiction-review", title: "Needs review" },
  unnamed: {
    href: "/staff/jurisdiction-review?group=unnamed",
    title: "No jurisdiction named",
  },
});

export const ASSESSMENT_SOURCE_LABELS: Readonly<
  Record<AssessmentSource, string>
> = Object.freeze({
  client_statement: "Stated by the client at submission",
  ai_suggestion: "A suggestion the client confirmed",
});

export const ASSESSMENT_STATUS_LABELS: Readonly<
  Record<AssessmentReviewStatus, Label>
> = Object.freeze({
  unreviewed: { label: "Not reviewed", tone: "information" },
  confirmed: { label: "Confirmed: may be relevant", tone: "success" },
  not_confirmed: { label: "Not confirmed", tone: "neutral" },
});

export const AMBIGUITY_LABELS: Readonly<Record<Ambiguity, Label>> =
  Object.freeze({
    none: { label: "No jurisdiction named", tone: "warning" },
    one: { label: "One jurisdiction named", tone: "neutral" },
    several: {
      label: "Several jurisdictions named; none is chosen",
      tone: "warning",
    },
  });

export const REVIEW_DECISION_LABELS: Readonly<Record<ReviewDecision, string>> =
  Object.freeze({
    confirmed: "Confirm: may be relevant",
    not_confirmed: "Mark as not confirmed",
  });

export const REVIEW_NOTE =
  "A review records whether a jurisdiction an Intake names may be relevant. It never decides which law applies, never chooses a jurisdiction, and never changes what the client submitted. Client identity and Intake content are not shown here.";

export const POLICY_STATUS_LABELS: Readonly<Record<PolicyStatus, Label>> =
  Object.freeze({
    draft: { label: "Draft", tone: "neutral" },
    internal_review: { label: "Internal review", tone: "information" },
    counsel_review: { label: "Counsel review", tone: "information" },
    approved: { label: "Approved", tone: "success" },
    scheduled: { label: "Scheduled", tone: "success" },
    active: { label: "Active", tone: "success" },
    suspended: { label: "Suspended", tone: "warning" },
    retired: { label: "Retired", tone: "neutral" },
  });

export const LIFECYCLE_LABELS: Readonly<Record<LifecycleState, Label>> =
  Object.freeze({
    unsupported: { label: "Unsupported", tone: "neutral" },
    waitlist: { label: "Waitlist", tone: "neutral" },
    staged: { label: "Staged", tone: "information" },
    ready: { label: "Ready (not live)", tone: "information" },
    live: { label: "Live", tone: "success" },
    restricted: { label: "Restricted", tone: "warning" },
    suspended: { label: "Suspended", tone: "warning" },
  });

export const GRANT_STATE_LABELS: Readonly<Record<GrantState, Label>> =
  Object.freeze({
    current: { label: "Current", tone: "success" },
    scheduled: { label: "Not yet in effect", tone: "information" },
    expired: { label: "Expired", tone: "neutral" },
    revoked: { label: "Revoked", tone: "neutral" },
    resource_scoped: {
      label: "Resource-scoped (not used here)",
      tone: "neutral",
    },
  });

// DEV-001 (owner-reported defect): each capability catalogue code in plain
// words for the staff member page and its grant picker. The code itself is
// always shown beside it; a code without words here is shown as the code.
export const CAPABILITY_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    approve_break_glass: "Approve emergency access requests",
    authorize_jurisdiction_launch: "Authorize a jurisdiction launch",
    manage_attorney_verification: "Review attorney applications",
    manage_client_accounts: "Manage client accounts",
    manage_complaints: "Handle complaints",
    manage_compliance_reviews: "Handle compliance reviews",
    manage_consultation_operations: "Manage consultation outcomes",
    manage_data_requests: "Handle privacy and data requests",
    manage_financial_operations: "Finance operations and refunds",
    manage_intake_configuration: "Publish intake questions",
    manage_jurisdiction_configuration: "Configure jurisdictions",
    manage_legal_holds: "Place and release legal holds",
    manage_operational_jobs: "Retry and cancel background jobs",
    manage_policy_configuration: "Manage policy versions",
    manage_site_appearance: "Edit and publish the website appearance",
    manage_staff_capabilities: "Grant and revoke staff capabilities",
    moderate_reviews: "Moderate reviews",
    reset_attorney_authenticator: "Reset an attorney's lost authenticator",
    view_audit_events: "View the audit trail",
    view_operations: "View operations",
    view_referral_operations: "View referral operations",
  });

// "Grant and revoke staff capabilities" for a known code, else the code.
export function capabilityLabel(code: string): string {
  return Object.hasOwn(CAPABILITY_LABELS, code)
    ? CAPABILITY_LABELS[code]
    : code;
}

export const ENVIRONMENT_LABELS: Readonly<Record<EnvironmentBinding, string>> =
  Object.freeze({
    development: "Development database",
    staging: "Staging database",
    production: "Production database",
    unrecorded: "Environment not recorded",
    mismatch: "Environment does not match this deployment",
  });

// Labels for the known verification and evaluation states; anything else is
// shown as recorded.
export function recordedStateLabel(value: string): Label {
  switch (value) {
    case "verified":
      return { label: "Verified", tone: "success" };
    case "rejected":
      return { label: "Rejected", tone: "error" };
    case "unverified":
      return { label: "Not yet verified", tone: "warning" };
    case "passed":
      return { label: "Passed", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "error" };
    default:
      return { label: `Recorded as ${value}`, tone: "neutral" };
  }
}

const REASON_MESSAGES: Readonly<
  Record<RefusalReason, { readonly title: string; readonly body: string }>
> = Object.freeze({
  invalid: {
    title: "Values refused",
    body: "The database refused these values, so nothing was saved. Check the entries and the record they refer to.",
  },
  conflict: {
    title: "Changed meanwhile or already exists",
    body: "The record changed since this page was shown, or the same entry already exists. Nothing was saved. Refresh the page and try again.",
  },
  locked: {
    title: "Not possible in this state",
    body: "The record's current state does not allow this change. Nothing was saved.",
  },
  not_found: {
    title: "Record not found",
    body: "The record no longer exists or is not available to you. Nothing was saved.",
  },
  environment_unrecorded: {
    title: "Environment not recorded",
    body: "This database has not recorded its environment, so policy changes are refused. Nothing was saved.",
  },
  environment_mismatch: {
    title: "Environment mismatch",
    body: "This deployment's settings do not match the database's recorded environment, so policy changes are refused. Nothing was saved.",
  },
  environment_refused: {
    title: "Development configuration refused here",
    body: "Development configuration can be created only in a development or staging database. Nothing was saved.",
  },
  invalid_transition: {
    title: "Transition not allowed",
    body: "The record's current state does not allow that move: a policy version follows its lifecycle, an operational job can be retried only while escalated, and only an unfinished job can be cancelled. Nothing was saved.",
  },
  authority_unverified: {
    title: "Verified authority required",
    body: "Approval needs at least one authority reference verified by staff. Nothing was saved.",
  },
  effective_period_required: {
    title: "Effective period required",
    body: "Approval needs an effective start; scheduling needs a future start; activation needs a start that has been reached and an end that has not. Nothing was saved.",
  },
  parameters_invalid: {
    title: "Parameters not valid for approval",
    body: "Approval checks the parameters against what the version's policy type and scope require, and they do not match. Revise the draft parameters and try again. Nothing was saved.",
  },
  already_ended: {
    title: "Already ended",
    body: "This version already has an end. An end is set only once. Nothing was saved.",
  },
  launch_gates_unmet: {
    title: "Launch gates not met",
    body: "Every required launch gate's latest evaluation must have passed, and at least one gate must be required. Nothing was saved.",
  },
  launch_authorization_required: {
    title: "Launch authorization required",
    body: "A jurisdiction becomes live only with an active human launch authorization. Nothing was saved.",
  },
  already_authorized: {
    title: "Already authorized",
    body: "This jurisdiction already has an active launch authorization. Nothing was saved.",
  },
  already_revoked: {
    title: "Already revoked",
    body: "This was already revoked. Nothing was saved.",
  },
  jurisdiction_live: {
    title: "Jurisdiction is live",
    body: "The only active launch authorization of a live jurisdiction cannot be revoked. Change its lifecycle state first. Nothing was saved.",
  },
  self_grant_refused: {
    title: "You cannot grant yourself a capability",
    body: "Another staff member with capability administration must make this grant. Nothing was saved.",
  },
  target_not_active_staff: {
    title: "Not an active staff member",
    body: "Capabilities can be granted only to an active User with an active staff profile. Nothing was saved.",
  },
  duplicate_version: {
    title: "Version key already used",
    body: "A question-set version with this key is already published. Choose a new key. Nothing was saved.",
  },
  // MVP-001 S3 part 2.
  already_reviewed: {
    title: "Already reviewed",
    body: "This assessment was already reviewed. A review is recorded once. Nothing was saved.",
  },
  not_reviewable: {
    title: "Not open for review",
    body: "Only assessments of submitted or active Intakes that have not expired are reviewed. Nothing was saved.",
  },
  // DEV-001 release 6 (pass 18c).
  referenced: {
    title: "Still in use",
    body: "Other records still refer to this one, so it was not deleted. Retire it instead: it stays with its history but is no longer offered. Nothing was saved.",
  },
  not_supported_state: {
    title: "Only an unsupported jurisdiction can be deleted",
    body: "Only an unsupported jurisdiction can be deleted. Nothing was saved.",
  },
  self_not_permitted: {
    title: "Not your own account",
    body: "Staff cannot reset their own authenticator. Another staff member must do it. Nothing was saved.",
  },
  staff_not_permitted: {
    title: "Staff accounts are not reset here",
    body: "This reset is only for attorney accounts; a staff member's authenticator is never reset through it. Nothing was saved.",
  },
  account_not_active: {
    title: "Account not active",
    body: "Only an active account can be reset. Nothing was saved.",
  },
  method_not_available: {
    title: "Choose an available identity check",
    body: "The identity check chosen is not on the current list. Reload the page and choose one. Nothing was saved.",
  },
  nothing_to_reset: {
    title: "Nothing to reset",
    body: "This account holds no authenticator, so there is nothing to remove. The attorney sets one up at their next sign-in. Nothing was saved.",
  },
  provider_unavailable: {
    title: "Sign-in service unavailable",
    body: "The sign-in service's authenticators could not be changed from here, so nothing was saved or recorded. Try again later.",
  },
  // DEV-001 release 6 (pass 18d; owner decision #52).
  checks_required: {
    title: "Both identity checks are needed",
    // DEV-001 release 6 (pass 18g; owner decision #54): the phone call-back
    // with its source and the automated email code.
    body: "A reset needs a succeeded phone call-back (to the bar record number or the account's verified phone) and a succeeded automated email code, both for this attorney. Nothing was saved.",
  },
  check_failed: {
    title: "An identity check failed",
    body: "A chosen check failed, or a check of this attorney failed after the ones chosen. Perform both checks again before a reset. Nothing was saved.",
  },
  check_already_used: {
    title: "Check already used",
    body: "Each identity check supports one reset only. Perform both checks again. Nothing was saved.",
  },
  // DEV-001 release 6 (pass 18e).
  check_too_old: {
    title: "The check is too old",
    body: "Only a check performed within the last 24 hours can be recorded. Perform the check again. Nothing was saved.",
  },
  check_stale: {
    title: "A check is no longer fresh",
    body: "Both checks must have been performed and recorded within the last 24 hours, and after the attorney's latest reset. Perform both checks again. Nothing was saved.",
  },
  alternative_policy_unavailable: {
    title: "No alternative recovery is approved",
    body: "An alternative identity verification requires an approved alternative-recovery security policy, and none exists. Nothing was saved.",
  },
  // DEV-001 release 6 (pass 18g; owner decisions #54 and #55).
  superseded: {
    title: "Record the checks with the current steps",
    body: "Identity checks are now a phone call-back with its source and an automated email code. Reload the page and use those steps. Nothing was saved.",
  },
  account_phone_unavailable: {
    title: "No settled verified phone on the account",
    body: "The account has no phone number confirmed and unchanged for 30 days. Call the number in the official bar record instead. Nothing was saved.",
  },
  account_email_unavailable: {
    title: "No settled confirmed email on the account",
    body: "The account email has not been confirmed and unchanged for 30 days. Send the code to the email listed in the official bar record instead. Nothing was saved.",
  },
  rate_limited: {
    title: "Too many codes for this attorney",
    body: "At most 5 email codes are sent for one attorney in an hour. Wait, then start again. Nothing was saved.",
  },
  code_already_used: {
    title: "Code already used",
    body: "This email code was already checked. Start a new code if another check is needed. Nothing was saved.",
  },
  code_void: {
    title: "This code is no longer open",
    body: "A newer code was started, too many wrong codes were entered, or a reset ended it. Start a new code. Nothing was saved.",
  },
  code_not_sent: {
    title: "The code was never sent",
    body: "Rosuno could not send this code. Start a new code. Nothing was saved.",
  },
  code_expired: {
    title: "The code has expired",
    body: "An email code is valid for 15 minutes. Start a new code. Nothing was saved.",
  },
  wrong_code: {
    title: "That code is not right",
    body: "This wrong try was counted. Ask the attorney to read the 8-digit code from the newest Rosuno email again. After 5 wrong tries the code stops working and the check is recorded as failed.",
  },
  too_many_attempts: {
    title: "Too many wrong codes",
    body: "The code stopped working and the email check was recorded as failed. A reset now needs both checks performed again.",
  },
  contact_changed: {
    title: "The account email changed",
    body: "The account email changed after the code was started, so the code was ended. Start again, or use the email in the official bar record. Nothing was saved.",
  },
  email_not_configured: {
    title: "Email sending is not set up",
    body: "Rosuno cannot send email from this environment, so no code or replacement link can be sent. Nothing was saved.",
  },
  code_not_delivered: {
    title: "The code could not be sent",
    body: "The email with the code could not be sent, so the code was ended unused; it still counts toward the 5 codes an hour. Start a new code in a moment.",
  },
  replacement_not_delivered: {
    title: "Reset made, but the link was not sent",
    body: "The authenticator was reset and the attorney was signed out everywhere, but the email with the replacement link could not be sent. Perform both identity checks again and reset again to send a new link.",
  },
});

export type OutcomeMessage = {
  readonly tone: Tone;
  readonly title: string;
  readonly body: string;
};

// The fixed message for each action state; null shows nothing.
export function outcomeMessage(
  state: ConfigurationActionState,
): OutcomeMessage | null {
  switch (state.status) {
    case "idle":
      return null;
    case "recorded":
      return {
        tone: "success",
        title: "Recorded",
        body: "The change and its audit record were saved.",
      };
    case "unchanged":
      return {
        tone: "information",
        title: "Already in that state",
        body: "The record was already in the requested state, so nothing was changed.",
      };
    case "invalid":
      return {
        tone: "error",
        title: "Check the form",
        body: "Some entries need attention. Nothing was sent.",
      };
    case "refused":
      return { tone: "warning", ...REASON_MESSAGES[state.reason] };
    case "not-saved":
      return {
        tone: "warning",
        title: "Nothing was saved",
        body: "The database refused the change as a whole. Refresh the page and review the record before trying again.",
      };
    case "unconfirmed":
      return {
        tone: "error",
        title: "Could not be confirmed",
        body: "This change may or may not have been saved; it is never saved in part. Refresh the page to see the current record before trying again.",
      };
    case "sign-in-required":
      return {
        tone: "warning",
        title: "Sign in again",
        body: "Your session has ended. Sign in again to continue.",
      };
    case "denied":
      return {
        tone: "warning",
        title: "Not authorized",
        body: "Your current staff capabilities do not cover this change.",
      };
    case "unavailable":
      return {
        tone: "error",
        title: "Unavailable",
        body: "This could not be completed right now. Please try again later.",
      };
    case "step-up-required":
      return {
        tone: "warning",
        title: "Confirm your sign-in",
        body: "Nothing was sent. This change needs a sign-in confirmed with a code from your authenticator app. Reload this page to confirm it, then try again.",
      };
  }
}

// A timestamp as "YYYY-MM-DD HH:MM UTC".
export function utcDateTime(timestamp: string): string {
  return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// A period as "from … until …", "from … (open-ended)", or "Not set".
export function periodLabel(from: string | null, until: string | null): string {
  if (from === null) {
    return until === null ? "Not set" : `Until ${utcDateTime(until)}`;
  }
  return until === null
    ? `From ${utcDateTime(from)} (open-ended)`
    : `From ${utcDateTime(from)} until ${utcDateTime(until)}`;
}

// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S6): a jurisdiction
// assessment's recorded basis in words. The database records two shapes
// ("client_statement:intake_revision:<n>:question_set:<key>" and
// "ai_suggestion:confirmed_by_client:intake_revision:<n>"); anything else is
// its own words (humanizeCode). The exact basis stays under Technical
// details.
export function assessmentBasisLabel(basis: string): string {
  const statement =
    /^client_statement:intake_revision:(\d+):question_set:([A-Za-z0-9._-]{1,64})$/.exec(
      basis,
    );
  if (statement !== null) {
    return `Stated by the client (revision ${statement[1]}, question set ${statement[2]})`;
  }
  const suggestion =
    /^ai_suggestion:confirmed_by_client:intake_revision:(\d+)$/.exec(basis);
  if (suggestion !== null) {
    return `A suggestion the client confirmed (revision ${suggestion[1]})`;
  }
  return humanizeCode(basis);
}

// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT 4.5): the lifecycle as the
// design's read-only stepper (unsupported, waitlist, staged, ready, live):
// the states before the current one done, the current one marked, the rest
// not reached; a restricted or suspended jurisdiction has passed them all
// and says so under Live. Display only: a change is the lifecycle form's,
// and live is the database's decision.
const LIFECYCLE_PATH: readonly LifecycleState[] = Object.freeze([
  "unsupported",
  "waitlist",
  "staged",
  "ready",
  "live",
]);

export function lifecycleStepsOf(state: LifecycleState): readonly {
  readonly label: string;
  readonly state: "done" | "cur" | "todo";
  readonly note?: string;
}[] {
  const at = LIFECYCLE_PATH.indexOf(state);
  return LIFECYCLE_PATH.map((step, index) => ({
    label: LIFECYCLE_LABELS[step].label,
    state: at === -1 || index < at ? "done" : index === at ? "cur" : "todo",
    ...(at === -1 && step === "live"
      ? { note: `Now ${LIFECYCLE_LABELS[state].label.toLowerCase()}.` }
      : {}),
  }));
}
