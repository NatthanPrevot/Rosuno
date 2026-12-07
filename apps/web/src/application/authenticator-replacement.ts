// The attorney's replacement authenticator after a staff-assisted reset
// (DEV-001 release 6, pass 18g; owner decision #55,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS).
//
// A reset creates a single-use replacement grant (72 hours) bound to the
// attorney and the reset, and emails its link to the address the email check
// proved. Only an authenticator set up through that link counts: the
// database treats a session as second-factor after a reset only when it was
// verified with the factor approved by redeeming the grant
// (current_session_aal2), and the gate mirrors it. The link page:
// 1. reads the link's state for the caller's own account (ready, expired,
//    used, superseded, or not found: another account's link is not found);
// 2. begins: the database removes every factor the account holds (any set up
//    outside the link), then the ordinary authenticator setup starts;
// 3. confirms the first code, which verifies the request's own session with
//    the new factor, then redeems: the database records that factor as the
//    approved one, consumes the link once and removes every other factor.
//    When the session's new assurance is not yet visible to the redeeming
//    call, "finish" asks again from a fresh request.
//
// Provider-neutral and injectable; every answer is read strictly against
// the database function's own outcomes, and anything else is unavailable.

import {
  attempt,
  portFrom,
  UNAVAILABLE,
  type Refusal,
} from "./professional-identity.ts";
import { isOneOf, isTimestamp, readExact } from "./professional-records.ts";
import {
  resolvePrincipalStanding,
  type StepUpSources,
} from "./session-assurance.ts";
import {
  confirmTotpEnrollment,
  ENROLLMENT_INTENT,
  startTotpEnrollment,
  type AuthenticatorSources,
  type CodeState,
  type EnrollmentState,
} from "./totp-step-up.ts";

// The link's token: 43 base64url characters (256 bits).
export const REPLACEMENT_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
export const TOKEN_FIELD = "token";

export const LINK_STATUSES = Object.freeze([
  "ready",
  "expired",
  "used",
  "superseded",
  "not_found",
] as const);
export type LinkStatus = (typeof LINK_STATUSES)[number];
const ENDED_LINKS = Object.freeze([
  "expired",
  "used",
  "superseded",
  "not_found",
] as const);

export const BEGIN_OUTCOMES = Object.freeze([
  ...LINK_STATUSES,
  "provider_unavailable",
] as const);
export const REDEEM_OUTCOMES = Object.freeze([
  "redeemed",
  "expired",
  "used",
  "superseded",
  "not_found",
  "factor_required",
] as const);
export type RedeemOutcome = (typeof REDEEM_OUTCOMES)[number];

export const PENDING_LINK_STATES = Object.freeze([
  "sent",
  "expired",
  "not_sent",
  "missing",
] as const);

// While the latest reset's replacement is not redeemed: when it was reset,
// the link's state and its expiry.
export type PendingReplacement = {
  readonly resetAt: string;
  readonly linkState: (typeof PENDING_LINK_STATES)[number];
  readonly linkExpiresAt: string | null;
};

// The port: each database function's raw answer (undefined when it failed).
export type ReplacementPort = {
  // account_replacement_enrolment_status(p_token)
  readonly status: (token: string) => Promise<unknown>;
  // account_replacement_enrolment_begin(p_token)
  readonly begin: (token: string) => Promise<unknown>;
  // account_redeem_replacement_enrolment(p_token)
  readonly redeem: (token: string) => Promise<unknown>;
  // account_authenticator_replacement()
  readonly pending: () => Promise<unknown>;
};

export type ReplacementSources = {
  readonly authenticator: AuthenticatorSources;
  readonly port: () => Promise<ReplacementPort | null>;
};

export function tokenOf(value: unknown): string | null {
  return typeof value === "string" && REPLACEMENT_TOKEN_SHAPE.test(value)
    ? value
    : null;
}

// account_authenticator_replacement's rows, read strictly: none, or one.
export function pendingReplacementOf(
  answer: unknown,
): PendingReplacement | null | undefined {
  if (!Array.isArray(answer) || answer.length > 1) {
    return undefined;
  }
  if (answer.length === 0) {
    return null;
  }
  const f = readExact(answer[0], ["reset_at", "link_state", "link_expires_at"]);
  if (f === null) {
    return undefined;
  }
  const resetAt = f.get("reset_at");
  const linkState = f.get("link_state");
  const linkExpiresAt = f.get("link_expires_at");
  if (
    !isTimestamp(resetAt) ||
    !isOneOf(PENDING_LINK_STATES, linkState) ||
    !(linkState === "missing"
      ? linkExpiresAt === null || isTimestamp(linkExpiresAt)
      : isTimestamp(linkExpiresAt))
  ) {
    return undefined;
  }
  return Object.freeze({
    resetAt,
    linkState,
    linkExpiresAt: linkExpiresAt as string | null,
  });
}

// The caller's own pending replacement: null when there is none, undefined
// when it cannot be read.
export async function readPendingReplacement(
  port: () => Promise<ReplacementPort | null>,
): Promise<PendingReplacement | null | undefined> {
  const reads = await portFrom(port);
  if (reads === null) {
    return undefined;
  }
  return pendingReplacementOf(await attempt(() => reads.pending()));
}

export type ReplacementView =
  | Refusal
  | { readonly status: "not-attorney" }
  | { readonly status: LinkStatus };

const NOT_ATTORNEY = Object.freeze({ status: "not-attorney" } as const);

async function attorneyStanding(
  sources: StepUpSources,
): Promise<Refusal | null | typeof NOT_ATTORNEY> {
  const standing = await resolvePrincipalStanding(sources);
  if (standing.status !== "principal") {
    return standing;
  }
  return standing.kinds.includes("attorney") ? null : NOT_ATTORNEY;
}

// The link page's state for the current request. It never throws and
// changes nothing.
export async function resolveReplacementLink(
  sources: ReplacementSources,
  tokenParam: unknown,
): Promise<ReplacementView> {
  try {
    const refusal = await attorneyStanding(sources.authenticator);
    if (refusal !== null) {
      return refusal;
    }
    const linkToken = tokenOf(tokenParam);
    if (linkToken === null) {
      return Object.freeze({ status: "not_found" });
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() => port.status(linkToken));
    return isOneOf(LINK_STATUSES, answer)
      ? Object.freeze({ status: answer })
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// Starting: the database removes every factor the account holds, then the
// ordinary authenticator setup starts. It never throws.
export type ReplacementStartState =
  | EnrollmentState
  | { readonly status: "link"; readonly link: Exclude<LinkStatus, "ready"> };

export async function beginReplacement(
  sources: ReplacementSources,
  formData: unknown,
): Promise<ReplacementStartState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const tokens = formData.getAll(TOKEN_FIELD);
    const linkToken = tokens.length === 1 ? tokenOf(tokens[0]) : null;
    if (linkToken === null) {
      return Object.freeze({ status: "link", link: "not_found" });
    }
    const refusal = await attorneyStanding(sources.authenticator);
    if (refusal !== null) {
      return refusal.status === "not-attorney" ? UNAVAILABLE : refusal;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() => port.begin(linkToken));
    if (answer !== "ready") {
      return isOneOf(ENDED_LINKS, answer)
        ? Object.freeze({ status: "link", link: answer })
        : UNAVAILABLE;
    }
    const intent = new FormData();
    intent.set(ENROLLMENT_INTENT.field, ENROLLMENT_INTENT.value);
    return startTotpEnrollment(sources.authenticator, intent);
  } catch {
    return UNAVAILABLE;
  }
}

// Confirming the first code and redeeming the link. "redeemed": done.
// "finish": the code was accepted but the redemption must be asked again
// from a fresh request. It never throws.
export type ReplacementCodeState =
  | CodeState
  | { readonly status: "redeemed" }
  | { readonly status: "finish" }
  | { readonly status: "link"; readonly link: Exclude<LinkStatus, "ready"> };

const REDEEMED = Object.freeze({ status: "redeemed" } as const);
const FINISH = Object.freeze({ status: "finish" } as const);

async function redeemed(
  port: ReplacementPort,
  token: string,
): Promise<ReplacementCodeState> {
  const answer = await attempt(() => port.redeem(token));
  switch (answer) {
    case "redeemed":
      return REDEEMED;
    case "factor_required":
      return FINISH;
    case "expired":
    case "used":
    case "superseded":
    case "not_found":
      return Object.freeze({ status: "link", link: answer });
    default:
      return UNAVAILABLE;
  }
}

function formTokenOf(formData: FormData): string | null {
  const tokens = formData.getAll(TOKEN_FIELD);
  return tokens.length === 1 ? tokenOf(tokens[0]) : null;
}

export async function confirmReplacement(
  sources: ReplacementSources,
  formData: unknown,
): Promise<ReplacementCodeState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const linkToken = formTokenOf(formData);
    if (linkToken === null) {
      return Object.freeze({ status: "link", link: "not_found" });
    }
    const refusal = await attorneyStanding(sources.authenticator);
    if (refusal !== null) {
      return refusal.status === "not-attorney" ? UNAVAILABLE : refusal;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const confirmed = await confirmTotpEnrollment(
      sources.authenticator,
      formData,
    );
    if (confirmed.status !== "verified") {
      return confirmed;
    }
    return redeemed(port, linkToken);
  } catch {
    return UNAVAILABLE;
  }
}

// Asking the redemption again from a fresh request.
export async function finishReplacement(
  sources: ReplacementSources,
  formData: unknown,
): Promise<ReplacementCodeState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const linkToken = formTokenOf(formData);
    if (linkToken === null) {
      return Object.freeze({ status: "link", link: "not_found" });
    }
    const refusal = await attorneyStanding(sources.authenticator);
    if (refusal !== null) {
      return refusal.status === "not-attorney" ? UNAVAILABLE : refusal;
    }
    const port = await portFrom(sources.port);
    return port === null ? UNAVAILABLE : redeemed(port, linkToken);
  } catch {
    return UNAVAILABLE;
  }
}
