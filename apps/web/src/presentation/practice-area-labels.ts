// Practice-area labels (DEV-001 pass 5).
//
// Fixed, plain wording for the attorney's and staff's practice-area pages.
// Rosuno's approval of a practice area is never called a licence or a
// specialist certification; nothing here describes an attorney as a
// specialist, writes legal text, or decides anything: every state and
// decision shown is the database's.

import type {
  CompletenessGap,
  EventType,
  MembershipStatus,
  PracticeAreaOutcome,
  RequestKind,
  RequestOrigin,
  RequestState,
} from "../application/practice-areas.ts";
import type { Tone } from "./design-system.tsx";

export const APPROVAL_NOTE =
  "Rosuno approval lets you offer a practice area on Rosuno in one jurisdiction. It is not a licence and not a specialist certification.";

export const PUBLIC_AREAS_NOTE =
  "Practice areas offered on Rosuno are approved by Rosuno for this platform only. They are not a licence and not a specialist certification.";

export const MEMBERSHIP_LABELS: Readonly<
  Record<
    MembershipStatus | "other",
    { readonly label: string; readonly tone: Tone }
  >
> = Object.freeze({
  requested: { label: "Pending review", tone: "information" },
  authorised: { label: "Approved", tone: "success" },
  refused: { label: "Not approved", tone: "warning" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
  suspended: { label: "Suspended", tone: "warning" },
  revoked: { label: "Revoked", tone: "error" },
  other: { label: "Unknown", tone: "neutral" },
});

export const REQUEST_STATE_LABELS: Readonly<
  Record<RequestState, { readonly label: string; readonly tone: Tone }>
> = Object.freeze({
  draft: { label: "Draft", tone: "neutral" },
  submitted: { label: "Submitted", tone: "information" },
  under_review: { label: "Under review", tone: "information" },
  information_requested: { label: "Information requested", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  denied: { label: "Not approved", tone: "warning" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
});

export const REQUEST_KIND_LABELS: Readonly<Record<RequestKind, string>> =
  Object.freeze({
    area: "Practice area",
    subcategories: "Specializations",
  });

export const REQUEST_ORIGIN_LABELS: Readonly<Record<RequestOrigin, string>> =
  Object.freeze({
    application: "With the application",
    supplemental: "Additional request",
  });

export const EVENT_LABELS: Readonly<Record<EventType, string>> = Object.freeze({
  submitted: "Submitted",
  resubmitted: "Resubmitted with more information",
  review_started: "Review started",
  information_requested: "More information requested",
  approved: "Approved",
  denied: "Not approved",
  withdrawn: "Withdrawn",
  suspended: "Approval suspended",
  reinstated: "Approval reinstated",
  revoked: "Approval revoked",
});

export const ACTOR_LABELS = Object.freeze({
  attorney: "You",
  staff: "Rosuno review",
  system: "Rosuno",
});

export const STAFF_ACTOR_LABELS = Object.freeze({
  attorney: "Attorney",
  staff: "Staff",
  system: "Rosuno",
});

export const OUTCOME_MESSAGES: Readonly<
  Record<
    PracticeAreaOutcome | "unknown",
    { readonly title: string; readonly body: string; readonly tone: Tone }
  >
> = Object.freeze({
  applied: { title: "Saved", body: "Your change is saved.", tone: "success" },
  created: {
    title: "Draft created",
    body: "Your request is saved as a draft.",
    tone: "success",
  },
  unchanged: {
    title: "Nothing changed",
    body: "This was already as requested.",
    tone: "information",
  },
  invalid: {
    title: "Check the form",
    body: "Some details are not accepted. Check them and try again.",
    tone: "error",
  },
  denied: {
    title: "Not available",
    body: "This change is not available for this account.",
    tone: "warning",
  },
  locked: {
    title: "Not available now",
    body: "This request or approval cannot be changed in its current state.",
    tone: "warning",
  },
  conflict: {
    title: "Nothing was changed",
    body: "The record changed meanwhile, or a matching request is already open or approved. Refresh the page and try again.",
    tone: "warning",
  },
  incomplete: {
    title: "Not complete yet",
    body: "Something the request needs is still missing. Complete it, save, and submit again.",
    tone: "warning",
  },
  requirements_changed: {
    title: "The requirements changed",
    body: "The information Rosuno asks for changed since you last saved. Review the request, save it, then submit.",
    tone: "warning",
  },
  configuration_unavailable: {
    title: "Not available yet",
    body: "Practice-area requests are not available right now. Nothing was changed.",
    tone: "warning",
  },
  rate_limited: {
    title: "Too many requests",
    body: "You have started many requests today. Try again later.",
    tone: "warning",
  },
  not_found: {
    title: "Not found",
    body: "That item was not found.",
    tone: "warning",
  },
  unknown: {
    title: "The change could not be confirmed",
    body: "Your change may or may not have been saved. Refresh the page to see the current record.",
    tone: "error",
  },
});

export function gapText(gap: CompletenessGap): string {
  switch (gap.kind) {
    case "statement":
      return "Your statement";
    case "answer":
      return gap.label;
    case "acknowledgment":
      return "An acknowledgment";
    default:
      return "Supporting documents";
  }
}
