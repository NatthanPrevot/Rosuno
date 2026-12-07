// The staff application review in plain words (DEV-001 release 4, pass
// 15a; the owner's design, Applications & verification, HOSTED-UX-AUDIT
// 4.2 and S1/S2).
//
// Presentation only: the queue's tab and status names, the "Waiting" text,
// a claim's state, the standard items an information request can ask for
// (from the application's own claims), the labels of the one evidence
// form's choices, and which of the record's decisions are available with
// the reason when one is not. Nothing here decides anything: every decision
// is the existing use case's and the database's again, and a decision shown
// as available can still be refused by them.

import type {
  EvidenceResult,
  EvidenceSourceKind,
  QueueStageTab,
  RecordView,
  ReviewIntent,
} from "../application/staff-verification.ts";
import type { ProfileState } from "../application/professional-records.ts";
import type { Tone } from "./design-system.tsx";

type Label = { readonly label: string; readonly tone: Tone };

// The queue's tabs, by the profile stage each lists. The data model has no
// "More information needed" or "Not approved" stage (the design's own note,
// D-E1): an application returned for more information and one never
// submitted are both with the applicant, and a decision against an approved
// attorney is a suspension.
export const QUEUE_TAB_LABELS: Readonly<Record<QueueStageTab, string>> =
  Object.freeze({
    all: "All",
    under_review: "Under review",
    applicant: "With the applicant",
    approved: "Approved",
    // DEV-001 release 6 (pass 18a; LIFECYCLE 1.7).
    unlisted: "Approved — not listed",
    suspended: "Suspended",
  });

// The tabs in the design's order (All first).
export const QUEUE_TAB_ORDER: readonly QueueStageTab[] = Object.freeze([
  "all",
  "under_review",
  "applicant",
  "approved",
  "unlisted",
  "suspended",
]);

export const QUEUE_COLUMNS = Object.freeze([
  "Applicant",
  "Jurisdictions",
  "Practice areas",
  "Submitted",
  "Waiting",
  "Status",
] as const);

// One application's status pill: its stage in plain words, and for an
// application with the applicant, whether review staff asked for more
// information or it was never submitted.
export function queueStatusOf(
  stage: ProfileState | null,
  returned: boolean,
  submittedAt: string | null,
): Label {
  switch (stage) {
    case null:
      return { label: "Records in your scope", tone: "neutral" };
    case "under_review":
      return { label: "Under review", tone: "warning" };
    case "applicant":
      return returned
        ? { label: "More information needed", tone: "information" }
        : submittedAt === null
          ? { label: "Not submitted yet", tone: "neutral" }
          : { label: "With the applicant", tone: "neutral" };
    case "approved":
      return { label: "Approved", tone: "success" };
    case "suspended":
      return { label: "Suspended", tone: "error" };
    default:
      return { label: "Removed", tone: "neutral" };
  }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// How long an application has waited, in the design's words ("Less than an
// hour", "5 hours", "2 days"); null when either instant is unreadable or
// the start is in the future.
export function waitingText(since: string, asOf: string): string | null {
  const from = Date.parse(since);
  const to = Date.parse(asOf);
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) {
    return null;
  }
  const elapsed = to - from;
  if (elapsed < HOUR) {
    return "Less than an hour";
  }
  if (elapsed < DAY) {
    const hours = Math.floor(elapsed / HOUR);
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? "1 day" : `${days} days`;
}

// A claim in the review's words: its kind and jurisdiction.
export function claimTitleOf(record: RecordView): string {
  return `${record.title} · ${record.jurisdiction}`;
}

// A claim's state from its evidence: none yet, or the latest entry's
// result (a practice area shows its authorisation instead).
export function claimStateOf(record: RecordView): Label {
  if (record.kind === "practice_area_authorisation") {
    switch (record.status) {
      case "authorised":
        return { label: "Authorised", tone: "success" };
      case "requested":
        return { label: "Waiting for a decision", tone: "warning" };
      case "suspended":
        return { label: "Suspended", tone: "warning" };
      case "refused":
        return { label: "Not authorised", tone: "error" };
      case "revoked":
        return { label: "Revoked", tone: "error" };
      case "withdrawn":
        return { label: "Withdrawn", tone: "neutral" };
      default:
        return { label: "Recorded", tone: "neutral" };
    }
  }
  // DEV-001 release 5: a claim the applicant withdrew after a flag.
  if (record.withdrawal !== undefined && record.withdrawal !== null) {
    return {
      label:
        record.withdrawal.replacementId === null
          ? "Withdrawn by the applicant"
          : "Replaced by the applicant",
      tone: "neutral",
    };
  }
  const latest = record.evidence[0];
  if (latest === undefined) {
    return { label: "Claimed · no evidence yet", tone: "neutral" };
  }
  return latest.discrepancy
    ? { label: "Discrepancy recorded", tone: "warning" }
    : { label: "Evidence matches", tone: "success" };
}

// The standard items an information request can ask for, from the
// application's own claims, each once. DEV-001 release 4 (pass 15c; the
// owner's directive): only what the applicant can act on in the application
// today: correct a licence or insurance claim no evidence has been recorded
// on yet (once evidence is recorded the claim can't be changed), add
// insurance when none is on file, and complete the profile details. The
// design's document asks (a certificate of good standing, the insurance
// declarations page, more detail about a discipline record) are not offered:
// the applicant has no way to upload or reply to them yet. "Something else"
// and the message stay for anything else. DEV-001 release 5: a claim whose
// latest evidence records a discrepancy can now be corrected or withdrawn by
// the applicant, so it is offered too (never one already withdrawn).
// DEV-001 release 5, pass 16c (the owner's directive: the asks match the
// five-section application): the profile ask names the application's own
// Personal information (the name shown to clients and years in practice);
// the headline and the about text are prepared in the applicant's
// workspace, not reviewed, so they are no longer asked for here.
export const PERSONAL_INFORMATION_ASK =
  "Check and correct your personal information: the name shown to clients and your years in practice";

export function informationAsksOf(records: readonly RecordView[]): string[] {
  const asks: string[] = [];
  const add = (ask: string) => {
    if (!asks.includes(ask)) {
      asks.push(ask);
    }
  };
  const flagged = (record: RecordView) =>
    record.evidence[0]?.discrepancy === true &&
    (record.withdrawal === undefined || record.withdrawal === null);
  for (const record of records) {
    if (record.kind === "license" && record.evidence.length === 0) {
      add(`Check and correct your licence details · ${record.jurisdiction}`);
    }
    if (record.kind === "license" && flagged(record)) {
      add(`Correct or withdraw your licence · ${record.jurisdiction}`);
    }
  }
  const insurance = records.filter((record) => record.kind === "insurance");
  if (insurance.length === 0) {
    add("Add your professional liability insurance");
  }
  for (const record of insurance) {
    if (record.evidence.length === 0) {
      add(`Check and correct your insurance details · ${record.jurisdiction}`);
    }
    if (flagged(record)) {
      add(`Correct or withdraw your insurance · ${record.jurisdiction}`);
    }
  }
  add(PERSONAL_INFORMATION_ASK);
  return asks;
}

// DEV-001 release 5, pass 16c (the owner's directive: the record is too long
// to work with): what is waiting on staff in one line (the records still on
// file that can take evidence and have none, the practice areas with a
// request open for a decision, and the application's own decision while it
// is under review), what the line says when nothing is, and the record's
// sections for its index (Application and Information request only with the
// profile in scope, as the record shows them).
export function waitingOnStaffOf({
  toVerify,
  toDecide,
  applicationDecision,
}: {
  readonly toVerify: number;
  readonly toDecide: number;
  readonly applicationDecision: boolean;
}): string[] {
  const items: string[] = [];
  if (toVerify > 0) {
    items.push(
      `${toVerify} ${toVerify === 1 ? "record" : "records"} to verify`,
    );
  }
  if (toDecide > 0) {
    items.push(
      `${toDecide} practice ${toDecide === 1 ? "area" : "areas"} to decide`,
    );
  }
  if (applicationDecision) {
    items.push("the application decision");
  }
  return items;
}

export function nothingWaitingOf(stage: ProfileState | null): string {
  return stage === "applicant"
    ? "nothing right now; the application is with the applicant."
    : "nothing right now.";
}

export const RECORD_SECTIONS = Object.freeze([
  { href: "#staff-review-status", label: "Status", profile: false },
  { href: "#staff-review-application", label: "Application", profile: true },
  { href: "#staff-review-records", label: "Verification", profile: false },
  { href: "#staff-review-areas", label: "Practice areas", profile: false },
  { href: "#staff-review-documents", label: "Documents", profile: false },
  { href: "#staff-review-assessment", label: "Eligibility", profile: false },
  {
    href: "#staff-review-information",
    label: "Information request",
    profile: true,
  },
] as const);

export function recordSectionsOf(
  profileInScope: boolean,
): readonly { readonly href: string; readonly label: string }[] {
  return RECORD_SECTIONS.filter(
    (section) => profileInScope || !section.profile,
  ).map(({ href, label }) => ({ href, label }));
}

// DEV-001 release 5, pass 16b: a targeted flag's line in the information
// request ("<item>: <what needs correcting>"), on one line and within the
// composer's own bound for an item (200 characters); the page-local event
// that carries it from the record's item to the composer.
export const FLAG_EVENT = "rosuno:information-flag";
export const FLAG_LINE_MAX = 200;

export function flagLineOf(subject: string, issue: string): string {
  const clean = (value: string) => value.replace(/\s+/g, " ").trim();
  return `${clean(subject)}: ${clean(issue)}`.slice(0, FLAG_LINE_MAX);
}

// The standard ask a targeted flag starts from, for one item of the
// record: what the applicant can do about it in the application today.
export function flagSuggestionOf(record: RecordView): string {
  if (record.kind === "practice_area_authorisation") {
    return "Tell us more about your practice in this area";
  }
  const flagged = record.evidence[0]?.discrepancy === true;
  if (record.kind === "license") {
    return flagged
      ? "Correct or withdraw this licence"
      : "Check and correct the licence details";
  }
  return flagged
    ? "Correct or withdraw this policy"
    : "Check and correct the policy details";
}

// The evidence form's choices (the keys are the application's own).
export const EVIDENCE_SOURCE_LABELS: Readonly<
  Record<EvidenceSourceKind, string>
> = Object.freeze({
  official_record: "Official record — looked up by hand",
  applicant_document: "Document provided by the applicant",
  uploaded_document: "Source document — attach it",
  other: "Other source",
});

export const EVIDENCE_RESULT_LABELS: Readonly<Record<EvidenceResult, string>> =
  Object.freeze({
    matches: "Matches what the applicant provided",
    discrepancy: "Doesn’t match what the applicant provided",
    not_found: "No record found",
    unavailable: "The source couldn’t be consulted",
  });

// The record's decisions, in the design's order, each available or not
// with the reason. The intents offered are the use case's own (from the
// profile stage); nothing here widens them.
// DEV-001 release 5: "Decline application" (the owner's directive) takes the
// place of the disabled "Not approved".
export type DecisionKey =
  "approve" | "request_information" | "decline" | "suspend" | "determine";

export type Decision = {
  readonly key: DecisionKey;
  readonly label: string;
  readonly available: boolean;
  readonly reason: string | null;
};

export const DECISION_LABELS: Readonly<Record<DecisionKey, string>> =
  Object.freeze({
    approve: "Approve application",
    request_information: "Request more information",
    decline: "Decline application",
    suspend: "Suspend",
    determine: "Determine eligibility",
  });

const NEEDS_GLOBAL =
  "Deciding an application needs verification access for all jurisdictions.";

function stageReason(stage: ProfileState, intent: ReviewIntent): string {
  if (intent === "suspend") {
    return "Only an approved attorney can be suspended.";
  }
  switch (stage) {
    case "applicant":
      return "The application is with the applicant; it can be decided once they submit it again.";
    case "approved":
      return "The application is already approved.";
    case "suspended":
      return "The profile is suspended.";
    case "removed":
      return "The profile is removed.";
    default:
      return "Not available at this stage.";
  }
}

export function decisionsOf({
  stage,
  transitions,
  assessments,
  recordable,
}: {
  // The profile stage, or null without jurisdiction-free access.
  readonly stage: ProfileState | null;
  // The stage changes the use case offers from this stage.
  readonly transitions: readonly ReviewIntent[];
  // How many jurisdictions have a current assessment shown, and whether a
  // determination can be recorded in this environment.
  readonly assessments: number;
  readonly recordable: boolean;
}): readonly Decision[] {
  const intent = (key: ReviewIntent): Decision => {
    const available = stage !== null && transitions.includes(key);
    return {
      key,
      label: DECISION_LABELS[key],
      available,
      reason: available
        ? null
        : stage === null
          ? NEEDS_GLOBAL
          : stageReason(stage, key),
    };
  };
  const decisions: Decision[] = [
    intent("approve"),
    intent("request_information"),
    intent("decline"),
  ];
  if (stage === "approved") {
    decisions.push(intent("suspend"));
  }
  decisions.push({
    key: "determine",
    label: DECISION_LABELS.determine,
    available: assessments > 0 && recordable,
    reason:
      assessments === 0
        ? "No jurisdiction in your scope has records to assess yet."
        : recordable
          ? null
          : "The database's environment record doesn't match this deployment, so a determination can't be recorded.",
  });
  return decisions;
}

const MONTHS = Object.freeze([
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]);

// Calendar dates in a text in words ("2015-06-01" -> "Jun 1, 2015"); a date
// is a day, not an instant, so no time zone applies. Anything else is kept.
export function datesInWords(text: string): string {
  return text.replace(
    /\b(\d{4})-(\d{2})-(\d{2})\b(?!T)/g,
    (whole, year: string, month: string, day: string) => {
      const m = Number(month);
      const d = Number(day);
      return m >= 1 && m <= 12 && d >= 1 && d <= 31
        ? `${MONTHS[m - 1]} ${d}, ${year}`
        : whole;
    },
  );
}

// Who recorded a piece of evidence, as the record says it.
export const REVIEWER_WORDS: Readonly<Record<string, string>> = Object.freeze({
  you: "by you",
  "another reviewer": "by another reviewer",
  "not recorded": "reviewer not recorded",
});

// A practice area's name from its record title ("Practice area: Family").
export function areaNameOf(title: string): string {
  return title.replace(/^Practice area: /, "");
}
