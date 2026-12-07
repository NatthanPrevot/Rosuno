// What keeps an attorney's profile from being listed, in plain words, with
// the next thing to do (DEV-001 release 4).
//
// Presentation only: each gap is a fact the attorney's own listing readiness
// read answered (listing-readiness.ts); this module only words it. No policy
// value is known here or shown (never a status list, an age or a limit), and
// nothing promises a review time or an outcome.

import type { ListingGap } from "../application/listing-readiness.ts";

export type GapText = {
  readonly title: string;
  readonly detail: string;
  // Where the next action is, or null when there is nothing to do but wait.
  readonly href: string | null;
  readonly action: string | null;
};

export type GapContext = {
  // The jurisdiction as the attorney's own setup names it.
  readonly jurisdiction: string;
  // Whether the profile is approved (the setup's own pages differ).
  readonly approved: boolean;
  // The number of the licence a gap names, when known.
  readonly licenseNumber: (id: string) => string | null;
};

export const SUPPORT_HREF = "/contact";
const SUPPORT = "Contact support";

// DEV-001 release 4 (pass 14b): an approved attorney's licences and
// insurance are on Compliance & readiness.
function pages(approved: boolean) {
  return approved
    ? {
        licences: "/attorney/compliance#licences",
        insurance: "/attorney/compliance#insurance",
        details: "/attorney/professional#professional-details-title",
      }
    : {
        // DEV-001 pass 16b: the application's sections.
        licences: "/attorney/professional?section=credentials",
        insurance: "/attorney/professional?section=credentials",
        details: "/attorney/professional?section=personal",
      };
}

function licenceName(context: GapContext, id: string | null): string {
  const number = id === null ? null : context.licenseNumber(id);
  return number === null ? "Your licence" : `Licence ${number}`;
}

function licenceText(
  reason: string,
  name: string,
  context: GapContext,
): GapText {
  const { licences } = pages(context.approved);
  switch (reason) {
    case "no_license_in_jurisdiction":
      return {
        title: `No licence on file in ${context.jurisdiction}`,
        detail: "Add the licence you hold there.",
        href: licences,
        action: "Add licence",
      };
    case "no_evidence":
    case "evidence_after_assessment":
      return {
        title: `${name} hasn’t been checked yet`,
        detail:
          "Rosuno’s review team checks it with the licensing authority. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
    case "evidence_stale":
      return {
        title: `${name} needs a fresh check`,
        detail:
          "Rosuno’s last check with the licensing authority is out of date. The review team checks it again.",
        href: null,
        action: null,
      };
    case "evidence_discrepancy_unresolved":
      return {
        title: `${name} doesn’t match the licensing authority’s record`,
        detail:
          "Check the number and dates you entered. If they’re right, contact support.",
        href: licences,
        action: "Check licence",
      };
    // DEV-001 release 6 (pass 18a; LIFECYCLE 1.6 item 1): staff-only work
    // is Rosuno's, never an attorney task or a support errand.
    case "no_source_observation":
      return {
        title: `${name}: the licensing authority’s status isn’t recorded yet`,
        detail:
          "Rosuno’s review team records it from the licensing authority. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
    case "reported_status_not_qualifying":
      return {
        title: `${name}: the licensing authority’s status doesn’t allow listing`,
        detail:
          "Rosuno’s review team decides on it. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
    case "license_expired":
      return {
        title: `${name} has passed its end date`,
        detail: "If it was renewed, update its dates.",
        href: licences,
        action: "Update licence",
      };
    case "license_not_yet_effective":
      return {
        title: `${name} isn’t in effect yet`,
        detail: "It counts from its start date.",
        href: null,
        action: null,
      };
    default:
      return {
        title: `${name} can’t be confirmed yet`,
        detail:
          "Rosuno’s review team is looking at it. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
  }
}

function insuranceText(reason: string, context: GapContext): GapText {
  const { insurance } = pages(context.approved);
  switch (reason) {
    case "no_insurance_in_jurisdiction":
      return {
        title: `Add your liability insurance for ${context.jurisdiction}`,
        detail: "Rosuno needs it before you can be listed there.",
        href: insurance,
        action: "Add insurance",
      };
    case "coverage_period_missing":
      return {
        title: "Add your insurance coverage dates",
        detail: "The start and end of your policy are needed.",
        href: insurance,
        action: "Add dates",
      };
    case "coverage_not_current":
      return {
        title: "Your insurance coverage isn’t current",
        detail: "Add the policy that covers you today.",
        href: insurance,
        action: "Update insurance",
      };
    case "currency_mismatch":
    case "limit_missing":
      return {
        title: "Add your insurance limits",
        detail: "State your policy’s limits and their currency.",
        href: insurance,
        action: "Add limits",
      };
    case "limit_below_minimum":
      return {
        title: "Your insurance limits are below what’s needed here",
        detail: "Add a policy with the cover needed here.",
        href: insurance,
        action: "Update insurance",
      };
    case "no_evidence":
    case "evidence_after_assessment":
    case "evidence_stale":
      return {
        title: "Your insurance hasn’t been checked yet",
        detail:
          "Rosuno’s review team checks it. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
    case "evidence_discrepancy_unresolved":
      return {
        title: "Your insurance doesn’t match its source",
        detail: "Check what you entered. If it’s right, contact support.",
        href: insurance,
        action: "Check insurance",
      };
    default:
      return {
        title: "Your insurance can’t be confirmed yet",
        detail:
          "Rosuno’s review team is looking at it. Nothing to do unless they ask.",
        href: null,
        action: null,
      };
  }
}

// One gap in plain words, with the next action where there is one.
export function gapText(gap: ListingGap, context: GapContext): GapText {
  switch (gap.kind) {
    case "waitlist":
      return {
        title: `Rosuno isn’t open to clients in ${context.jurisdiction} yet`,
        detail: "Nothing to do now.",
        href: null,
        action: null,
      };
    case "paused":
      return {
        title: `Rosuno isn’t taking requests in ${context.jurisdiction} right now`,
        detail: "Nothing to do now. You’re listed there again once it reopens.",
        href: null,
        action: null,
      };
    case "unverifiable":
      return {
        title: "Your records couldn’t be checked right now",
        detail: "Try again later. If this lasts, contact support.",
        href: SUPPORT_HREF,
        action: SUPPORT,
      };
    case "account":
      return {
        title: "Your account isn’t active",
        detail: "Contact support.",
        href: SUPPORT_HREF,
        action: SUPPORT,
      };
    case "profile":
      return gap.reason === "profile_not_approved"
        ? {
            title: "Your application isn’t approved yet",
            detail: "Clients find you only after approval.",
            href: "/attorney/application",
            action: "Application status",
          }
        : {
            title: "Your profile isn’t active",
            detail: "Contact support.",
            href: SUPPORT_HREF,
            action: SUPPORT,
          };
    case "name":
      return {
        title: "Your public name can’t be shown as written",
        detail: "Use the name you practise under, without promotional wording.",
        href: pages(context.approved).details,
        action: "Edit name",
      };
    case "policy":
      return {
        title: `Rosuno isn’t listing attorneys in ${context.jurisdiction} yet`,
        detail: "Nothing to do now.",
        href: null,
        action: null,
      };
    case "license":
      return licenceText(
        gap.reason,
        licenceName(context, gap.recordId),
        context,
      );
    case "insurance":
      return insuranceText(gap.reason, context);
    case "discipline":
      return gap.reason === "disqualifying_record"
        ? {
            title: "A disciplinary record on file stops your listing here",
            detail: "If you think this is wrong, contact support.",
            href: SUPPORT_HREF,
            action: SUPPORT,
          }
        : {
            title: "A disciplinary record is being reviewed",
            detail: "Rosuno’s review team decides on it.",
            href: null,
            action: null,
          };
    default:
      return {
        // DEV-001 release 6 (pass 18a; decision register row 38): every
        // check is met; the attorney goes live themselves.
        title: "Everything Rosuno checks is in place",
        detail: "You’re listed here once you go live from your Overview.",
        href: "/attorney/dashboard#activation",
        action: "Go live",
      };
  }
}

// The practice-area line: needed for the practice-area filters only, never
// for being listed.
export const AREA_FILTER_NOTE =
  "Needed for practice-area filters only: until a practice area is approved, clients who filter by one won’t see you. You’re still listed.";

// DEV-001 release 5 (pass 16e; hosted E2E D2): the Overview's listing
// status line, naming each jurisdiction where the profile is listed ("Listed
// in A", "Listed in A and B", "Listed in A, B and C").
export function listedInText(jurisdictions: readonly string[]): string {
  if (jurisdictions.length <= 1) {
    return `Listed in ${jurisdictions[0] ?? "no jurisdiction"}`;
  }
  return `Listed in ${jurisdictions.slice(0, -1).join(", ")} and ${jurisdictions.at(-1)}`;
}
