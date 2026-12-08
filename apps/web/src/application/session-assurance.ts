// Session assurance and the step-up gate (MVP-001 S2).
//
// Attorney and staff sessions need the stronger, two-step sign-in (MBS
// section 5): the database refuses attorney professional writes and every
// staff operation unless the request's own Auth token carries the higher
// Authenticator Assurance Level, aal2. This module reads, for the current
// request, whether the session is at aal1 or aal2 and whether the account
// has a verified authenticator-app (TOTP) factor, and decides whether an
// attorney or staff principal may go on, must first confirm a code from
// that app (step-up), or must first set one up (enrollment).
//
// Provider-neutral and injectable: each request hands in its own ports.
// Identity is established afresh on the server exactly as the professional
// surfaces do it: the trusted session subject, a fresh read of that same
// Auth account with a confirmed email, its one active Rosuno User, and that
// User's own Staff Profile and Attorney Profile, read under the database's
// own-row policies. Nothing the browser sends chooses an identity, a
// principal kind, an assurance level, or a destination. It fails closed:
// anything that cannot be read, or does not add up, counts as not stepped
// up, and the gate then never lets a principal through. Every result is a
// fixed status that carries no identifier, factor, or provider detail.
//
// The gate decides nothing else. A request that is not signed in, or whose
// account holds no principal of the kind a route serves, passes through
// unchanged, so the route's own sign-in and refusal behaviour stays exactly
// as it was; a stepped-up principal also passes, and the route then decides
// access for itself as before.
//
// DEV-001 release 6 (pass 17c1; the owner's adopted decision
// DEC-20261201-MFA-ACTIVATION): an attorney account that has never enrolled a
// second factor (no verified authenticator app, and no enrolment recorded on
// its own User: users.mfa_enrolled_at, written once by the database from a
// session verified with a factor) and holds no Staff Profile is a
// "never-enrolled" principal: it may open, at single-factor assurance, only
// its own application, applicant workspace and account preparation pages
// (SINGLE_FACTOR_ROUTES), and send only those pages' changes; every other
// attorney page sends it to set up two-step sign-in, as before. Once the
// account has enrolled, every attorney session needs the second factor again,
// even if the factor is later removed. Staff are unchanged. The database
// decides the same rule again for every call.

import {
  activeUserOf,
  attempt,
  confirmedAccountOf,
  DENIED,
  portFrom,
  rowsOf,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isUuid,
  PROFILE_STATES,
  readExact,
  STAFF_STATES,
} from "./professional-records.ts";
import type { ServerSessionSource } from "./session.ts";
import {
  protectedContinuationOf,
  WORKSPACE_PATH,
} from "./sign-in-continuation.ts";

// ---------------------------------------------------------------------------
// Assurance
// ---------------------------------------------------------------------------

// One read of the request's own session assurance, exactly as reported: the
// level its verified Auth token carries and how many verified second factors
// the account holds (DEV-001 release 6, pass 18a: of any type, as the
// database counts them; the field keeps its earlier name); or "unreadable"
// when any part of the read failed, was refused, or timed out.
export type AssuranceRead =
  | {
      readonly kind: "assurance";
      readonly currentLevel: unknown;
      readonly verifiedTotpFactors: unknown;
    }
  | { readonly kind: "unreadable" };

// Request-scoped: reads the request's own session afresh on every call, so a
// read made after a code is verified sees the upgraded session.
export type SessionAssuranceSource = {
  readonly currentAssurance: () => Promise<AssuranceRead>;
};

// "stepped-up": aal2 and at least one verified factor.
// "step-up-required": aal1 and at least one verified factor.
// "enrollment-required": no verified factor (at either level).
// "unavailable": the read failed or does not add up; never stepped up.
export type SessionAssurance =
  | { readonly status: "stepped-up" }
  | { readonly status: "step-up-required" }
  | { readonly status: "enrollment-required" }
  | { readonly status: "unavailable" };

const ASSURANCE_LEVELS = Object.freeze(["aal1", "aal2"] as const);

const STEPPED_UP: SessionAssurance = Object.freeze({ status: "stepped-up" });
const ASSURANCE_STEP_UP: SessionAssurance = Object.freeze({
  status: "step-up-required",
});
const ASSURANCE_ENROLLMENT: SessionAssurance = Object.freeze({
  status: "enrollment-required",
});
const ASSURANCE_UNAVAILABLE: SessionAssurance = Object.freeze({
  status: "unavailable",
});

// Reports the current request's session assurance. It never throws.
export async function readSessionAssurance(
  source: SessionAssuranceSource,
): Promise<SessionAssurance> {
  const read = readExact(await attempt(() => source.currentAssurance()), [
    "kind",
    "currentLevel",
    "verifiedTotpFactors",
  ]);
  if (read?.get("kind") !== "assurance") {
    return ASSURANCE_UNAVAILABLE;
  }
  const level = read.get("currentLevel");
  const verified = read.get("verifiedTotpFactors");
  if (
    !isOneOf(ASSURANCE_LEVELS, level) ||
    typeof verified !== "number" ||
    !Number.isSafeInteger(verified) ||
    verified < 0
  ) {
    return ASSURANCE_UNAVAILABLE;
  }
  if (verified === 0) {
    return ASSURANCE_ENROLLMENT;
  }
  return level === "aal2" ? STEPPED_UP : ASSURANCE_STEP_UP;
}

// ---------------------------------------------------------------------------
// Principals
// ---------------------------------------------------------------------------

// The principals that need a stepped-up session. A client principal never
// does, and nothing here touches client flows.
export const PRINCIPAL_KINDS = Object.freeze(["attorney", "staff"] as const);
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export const STEP_UP_STAFF_COLUMNS = "id, user_id, staff_state";
export const STEP_UP_ATTORNEY_COLUMNS = "id, user_id, profile_state";

// Request-scoped, unprivileged own-row reads, keyed only by the verified
// account and User ids this module derives.
export type PrincipalReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly staffProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly attorneyProfilesOf: (userId: string) => Promise<RowsResult>;
  // DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the User's own
  // enrolment marker (ENROLMENT_COLUMNS, own-row read). Without it, no
  // account is ever a never-enrolled principal.
  readonly enrolmentOf?: (userId: string) => Promise<RowsResult>;
};

// DEV-001 release 6: the columns of the enrolment read.
export const ENROLMENT_COLUMNS = "id, mfa_enrolled_at";

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the database's record
// that the caller's own account has enrolled a second factor
// (account_record_mfa_enrolment, which refuses anything below aal2).
export type EnrolmentRecorder = {
  readonly record: () => Promise<unknown>;
};

export type StepUpSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly principals: () => Promise<PrincipalReads | null>;
  readonly assurance: SessionAssuranceSource;
  // DEV-001 release 6 (pass 18a, security review M1): asked on every
  // verified attorney gate pass while the account's marker reads as absent.
  readonly enrolment?: () => Promise<EnrolmentRecorder | null>;
  // DEV-001 release 6 (pass 18d; owner decision #40): the database's answer
  // whether this request's session was issued at or after the account's
  // latest authenticator reset (account_session_reset_cutoff_met), asked on
  // every verified attorney gate pass.
  readonly resetCutoff?: () => Promise<ResetCutoffReader | null>;
  // DEV-001 release 6 (pass 18g; owner decision #55): the caller's own
  // pending replacement link (account_authenticator_replacement), asked only
  // when an attorney session does not count as second-factor after a reset.
  readonly replacement?: () => Promise<ReplacementReader | null>;
};

// DEV-001 release 6 (pass 18g): the replacement port. Its answer is the
// database's rows: exactly one row while the latest reset's replacement is
// not redeemed, none otherwise.
export type ReplacementReader = {
  readonly pending: () => Promise<unknown>;
};

// DEV-001 release 6 (pass 18d): the reset cutoff port. Its answer is exactly
// true (met), false (the session predates the latest reset) or anything else
// (unreadable).
export type ResetCutoffReader = {
  readonly met: () => Promise<unknown>;
};

// "principal": the account's active User holds these kinds, in the fixed
// order of PRINCIPAL_KINDS. "denied": it is signed in but holds none (or the
// account is unconfirmed or inactive).
export type PrincipalStanding =
  | {
      readonly status: "principal";
      readonly kinds: readonly PrincipalKind[];
    }
  | Refusal;

// The state of the User's own one profile, null when there is none, or
// undefined when the read failed, repeated, or does not add up.
function ownStateOf(
  result: unknown,
  columns: string,
  stateColumn: string,
  states: readonly string[],
  userId: string,
): string | null | undefined {
  const rows = rowsOf(result);
  if (rows === null || rows.length > 1) {
    return undefined;
  }
  if (rows.length === 0) {
    return null;
  }
  const row = readExact(rows[0], columns.split(", "));
  const state = row?.get(stateColumn);
  if (
    row === null ||
    !isUuid(row.get("id")) ||
    row.get("user_id") !== userId ||
    !isOneOf(states, state)
  ) {
    return undefined;
  }
  return state;
}

// Which of the principal kinds the current request's own account holds. An
// Attorney Profile in any stage counts (its stage limits what the attorney
// routes then show); a Staff Profile counts only while active. It never
// throws.
export async function resolvePrincipalStanding(
  sources: StepUpSources,
): Promise<PrincipalStanding> {
  return (await standingOf(sources)).standing;
}

// DEV-001 release 6: the standing, with the User and the reads it came from
// (for the enrolment read), or the standing alone.
type StandingRead = {
  readonly standing: PrincipalStanding;
  readonly userId?: string;
  readonly reads?: PrincipalReads;
  // Whether the account holds a Staff Profile in any state.
  readonly anyStaff?: boolean;
};

async function standingOf(sources: StepUpSources): Promise<StandingRead> {
  try {
    const account = await confirmedAccountOf(sources.session, sources.account);
    if (!("accountId" in account)) {
      return { standing: account };
    }
    const reads = await portFrom(sources.principals);
    if (reads === null) {
      return { standing: UNAVAILABLE };
    }
    const user = await activeUserOf(reads.usersOf, account.accountId);
    if (!("userId" in user)) {
      return { standing: user };
    }
    const [staffRows, attorneyRows] = await Promise.all([
      attempt(() => reads.staffProfilesOf(user.userId)),
      attempt(() => reads.attorneyProfilesOf(user.userId)),
    ]);
    const staff = ownStateOf(
      staffRows,
      STEP_UP_STAFF_COLUMNS,
      "staff_state",
      STAFF_STATES,
      user.userId,
    );
    const attorney = ownStateOf(
      attorneyRows,
      STEP_UP_ATTORNEY_COLUMNS,
      "profile_state",
      PROFILE_STATES,
      user.userId,
    );
    if (staff === undefined || attorney === undefined) {
      return { standing: UNAVAILABLE };
    }
    const kinds: PrincipalKind[] = [];
    if (attorney !== null) {
      kinds.push("attorney");
    }
    if (staff === "active") {
      kinds.push("staff");
    }
    return kinds.length === 0
      ? { standing: DENIED }
      : {
          standing: Object.freeze({
            status: "principal",
            kinds: Object.freeze(kinds),
          }),
          userId: user.userId,
          reads,
          anyStaff: staff !== null,
        };
  } catch {
    return { standing: UNAVAILABLE };
  }
}

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): whether the User's own
// enrolment marker reads as never recorded: exactly one own row with exactly
// the enrolment columns, its own id and a null marker. Anything else
// (unreadable, absent port, a recorded marker) is false.
async function neverEnrolled(read: StandingRead): Promise<boolean> {
  const port = read.reads?.enrolmentOf;
  if (typeof port !== "function" || read.userId === undefined) {
    return false;
  }
  const userId = read.userId;
  const rows = rowsOf(await attempt(() => port(userId)));
  if (rows === null || rows.length !== 1) {
    return false;
  }
  const row = readExact(rows[0], ENROLMENT_COLUMNS.split(", "));
  return (
    row !== null &&
    row.get("id") === userId &&
    row.get("mfa_enrolled_at") === null
  );
}

// DEV-001 release 6 (pass 18a): asks the database to record the enrolment
// once; any failure is ignored.
async function recordEnrolmentOf(sources: StepUpSources): Promise<void> {
  const source = sources.enrolment;
  if (typeof source !== "function") {
    return;
  }
  const recorder = await portFrom(source);
  if (recorder !== null && typeof recorder.record === "function") {
    await attempt(() => recorder.record());
  }
}

// DEV-001 release 6 (pass 18d; owner decision #40): whether the database
// answers, for this request's own session, that it was issued before the
// account's latest authenticator reset (exactly false from
// account_session_reset_cutoff_met). An access token issued before a reset
// still says aal2 until it expires; the database no longer treats it as
// second-factor (current_session_aal2), and neither does the gate. An absent
// port or an unreadable answer is not a refusal here: every database read
// and change decides the same rule again.
//
// DEV-001 release 6 (pass 18g, corrected in pass 18h; owner decision #55):
// the same answer also carries the reset's recovery. While the latest
// reset's replacement link is unredeemed, no session counts (the gate then
// sends the attorney to the set-up page, replacementPending). Once it is
// redeemed, a session verified with the approved authenticator or with one
// set up after the redemption counts again (an attorney may later add or
// rotate an authenticator with the trust of an account never reset); a
// token issued before the reset never does.
async function predatesReset(sources: StepUpSources): Promise<boolean> {
  const source = sources.resetCutoff;
  if (typeof source !== "function") {
    return false;
  }
  const reader = await portFrom(source);
  if (reader === null || typeof reader.met !== "function") {
    return false;
  }
  return (await attempt(() => reader.met())) === false;
}

// DEV-001 release 6 (pass 18g; owner decision #55): whether the database
// answers that the latest reset's replacement link is not yet redeemed
// (exactly one row of account_authenticator_replacement). After a reset only
// an authenticator set up through that link counts: confirming a code from
// any other cannot help, so the attorney is sent to the set-up page, which
// says where the link is. An absent port or an unreadable answer is not
// pending (the code confirmation, as before).
async function replacementPending(sources: StepUpSources): Promise<boolean> {
  const source = sources.replacement;
  if (typeof source !== "function") {
    return false;
  }
  const reader = await portFrom(source);
  if (reader === null || typeof reader.pending !== "function") {
    return false;
  }
  const rows = await attempt(() => reader.pending());
  return Array.isArray(rows) && rows.length === 1;
}

// ---------------------------------------------------------------------------
// Gate
// ---------------------------------------------------------------------------

// "pass": the route decides as before (not signed in, not a principal of
// this kind, or a stepped-up principal). Anything else stops the route.
// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): "never-enrolled": an
// attorney (not also staff) whose account has never enrolled a second factor;
// it passes only on SINGLE_FACTOR_ROUTES and for those pages' changes, and is
// otherwise sent to set up two-step sign-in as "enrollment-required" is.
export type StepUpGate =
  | { readonly status: "pass" }
  | { readonly status: "step-up-required" }
  | { readonly status: "enrollment-required" }
  | { readonly status: "never-enrolled" }
  | { readonly status: "unavailable" };

const PASS: StepUpGate = Object.freeze({ status: "pass" });
const GATE_STEP_UP: StepUpGate = Object.freeze({ status: "step-up-required" });
const GATE_ENROLLMENT: StepUpGate = Object.freeze({
  status: "enrollment-required",
});
const GATE_UNAVAILABLE: StepUpGate = Object.freeze({ status: "unavailable" });
const GATE_NEVER_ENROLLED: StepUpGate = Object.freeze({
  status: "never-enrolled",
});

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): the attorney pages (route
// patterns under app/) a never-enrolled principal may open at single-factor
// assurance: the application start and the application, the applicant
// workspace and status, and account preparation (fees, weekly hours and time
// off, and the documents of its own practice-area requests). Each page still
// runs its own use case, and the database decides each read and change again.
export const SINGLE_FACTOR_ROUTES: readonly string[] = Object.freeze([
  "/attorney/apply",
  "/attorney/professional",
  "/attorney/application",
  "/attorney/offers",
  "/attorney/schedule",
  "/attorney/practice-areas/requests/[request]",
]);

// DEV-001 release 6: the change scope of the single-factor pages' own
// server actions (stepUpRefusalOf).
export const SINGLE_FACTOR_SCOPE = "single-factor";
export type StepUpScope = typeof SINGLE_FACTOR_SCOPE;

// Decides, for a route serving one principal kind, whether the current
// request may go on to the route's own access decision. It never throws.
export async function resolveStepUpGate(
  sources: StepUpSources,
  kind: PrincipalKind,
): Promise<StepUpGate> {
  try {
    if (!isOneOf(PRINCIPAL_KINDS, kind)) {
      return GATE_UNAVAILABLE;
    }
    const read = await standingOf(sources);
    const standing = read.standing;
    if (
      standing.status === "sign-in-required" ||
      standing.status === "denied"
    ) {
      return PASS;
    }
    if (standing.status !== "principal") {
      return GATE_UNAVAILABLE;
    }
    if (!standing.kinds.includes(kind)) {
      return PASS;
    }
    const assurance = await readSessionAssurance(sources.assurance);
    switch (assurance.status) {
      case "stepped-up":
        // DEV-001 release 6 (pass 18d): a token issued before the account's
        // latest authenticator reset is not a verified session: the
        // attorney confirms a code again (or, with no factor left, sets up
        // the new authenticator).
        if (kind === "attorney" && (await predatesReset(sources))) {
          // DEV-001 release 6 (pass 18g): or, while the replacement link is
          // not redeemed, the set-up page that says where the link is.
          return (await replacementPending(sources))
            ? GATE_ENROLLMENT
            : GATE_STEP_UP;
        }
        // DEV-001 release 6 (pass 18a, security review M1): a verified
        // attorney session whose account's marker still reads as absent asks
        // the database to record it (best effort; the database also records
        // it at the attorney's first verified write). Never changes the gate.
        if (kind === "attorney" && (await neverEnrolled(read))) {
          await recordEnrolmentOf(sources);
        }
        return PASS;
      case "step-up-required":
        // DEV-001 release 6 (pass 18g): a factor set up outside a pending
        // replacement link never counts; the set-up page says where the
        // link is.
        return kind === "attorney" && (await replacementPending(sources))
          ? GATE_ENROLLMENT
          : GATE_STEP_UP;
      case "enrollment-required":
        // DEV-001 release 6: an attorney who is not staff (in any state)
        // and whose account never enrolled a second factor.
        return kind === "attorney" &&
          read.anyStaff === false &&
          (await neverEnrolled(read))
          ? GATE_NEVER_ENROLLED
          : GATE_ENROLLMENT;
      default:
        return GATE_UNAVAILABLE;
    }
  } catch {
    return GATE_UNAVAILABLE;
  }
}

// The fixed refusal a gated change returns before anything is sent.
export const STEP_UP_REQUIRED = Object.freeze({
  status: "step-up-required",
} as const);
export type StepUpRequired = typeof STEP_UP_REQUIRED;

// The refusal for a gated change, or null when the gate lets it through. A
// principal without a stepped-up session is told to step up; a gate that
// could not decide is unavailable. DEV-001 release 6: a never-enrolled
// principal passes only for a change of the single-factor pages' own scope.
export function stepUpRefusalOf(
  gate: StepUpGate,
  scope: unknown = null,
): StepUpRequired | typeof UNAVAILABLE | null {
  switch (gate?.status) {
    case "pass":
      return null;
    case "never-enrolled":
      return scope === SINGLE_FACTOR_SCOPE ? null : STEP_UP_REQUIRED;
    case "step-up-required":
    case "enrollment-required":
      return STEP_UP_REQUIRED;
    default:
      return UNAVAILABLE;
  }
}

// DEV-001 release 6: whether a page's own route pattern is one a
// never-enrolled principal may open.
export function singleFactorRouteOf(route: unknown): boolean {
  return typeof route === "string" && SINGLE_FACTOR_ROUTES.includes(route);
}

// ---------------------------------------------------------------------------
// Fixed destinations
// ---------------------------------------------------------------------------

// The only places a step-up or enrollment ever returns to.
// DEV-001 pass 7 (O1): the attorney workspace's Overview.
export const STEP_UP_DESTINATIONS = Object.freeze({
  attorney: "/attorney/dashboard",
  staff: "/staff",
} as const);
export type StepUpDestination =
  (typeof STEP_UP_DESTINATIONS)[keyof typeof STEP_UP_DESTINATIONS];

// The fixed account pages, one address per principal kind.
export const ACCOUNT_PAGES = Object.freeze({
  attorney: Object.freeze({
    security: "/account/security?to=attorney",
    stepUp: "/account/step-up?to=attorney",
  }),
  staff: Object.freeze({
    security: "/account/security?to=staff",
    stepUp: "/account/step-up?to=staff",
  }),
} as const);
export type AccountPage =
  | (typeof ACCOUNT_PAGES)[PrincipalKind]["security"]
  | (typeof ACCOUNT_PAGES)[PrincipalKind]["stepUp"];

// Where a stopped page request is sent: the code confirmation, or the
// authenticator setup when there is no factor yet. An undecidable gate goes
// to the code confirmation page, which reads afresh and shows its own fixed
// state. Null when the gate lets the request through.
//
// DEV-001 pass 7 (hosted E2E D2 residual): when the stopped page names its
// own path, the account page is asked to return there: the path is checked
// first by the step-up target rules (stepUpTargetOf: one protected path
// inside the served kind's own workspace, rebuilt from its checked segments;
// no other origin, area, query, fragment, dot segment or encoding trick) and
// sent percent-encoded; anything else leaves the fixed account page.
//
// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): a never-enrolled principal
// passes on an attorney page whose own route pattern (route) is one of
// SINGLE_FACTOR_ROUTES; on any other page it is sent to the authenticator
// setup, as an account without a factor is.
export function stepUpPathOf(
  gate: StepUpGate,
  kind: PrincipalKind,
  returnTo: unknown = null,
  route: unknown = null,
): AccountPage | StepUpReturnPage | null {
  if (gate?.status === "pass") {
    return null;
  }
  if (
    gate?.status === "never-enrolled" &&
    kind === "attorney" &&
    singleFactorRouteOf(route)
  ) {
    return null;
  }
  const served: PrincipalKind = isOneOf(PRINCIPAL_KINDS, kind) ? kind : "staff";
  const pages = ACCOUNT_PAGES[served];
  const page =
    gate?.status === "enrollment-required" || gate?.status === "never-enrolled"
      ? pages.security
      : pages.stepUp;
  const target = stepUpTargetOf(returnTo, served);
  return target === null
    ? page
    : (`${page === pages.security ? "/account/security" : "/account/step-up"}?to=${encodeURIComponent(target)}` as StepUpReturnPage);
}

// DEV-001 pass 7: an account page asked to return to one checked page.
export type StepUpReturnPage =
  `/account/step-up?to=${string}` | `/account/security?to=${string}`;

// DEV-001 pass 7: a gated page's own path, from its route pattern (its
// location under app/, such as "/staff/finance/[payment]") and the values of
// its dynamic segments; null when a segment has no single one-segment value
// (letters, digits, hyphens and underscores). It decides nothing:
// stepUpPathOf checks the result again before using it.
export function routePathOf(
  route: unknown,
  values: unknown = {},
): string | null {
  if (typeof route !== "string" || !route.startsWith("/")) {
    return null;
  }
  const record =
    values !== null && typeof values === "object" && !Array.isArray(values)
      ? (values as Readonly<Record<string, unknown>>)
      : {};
  let missing = false;
  const path = route.replace(/\[([a-z]+)\]/g, (_segment, name: string) => {
    const value = Object.hasOwn(record, name) ? record[name] : undefined;
    // One segment only: letters, digits, hyphens and underscores.
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) {
      missing = true;
      return "";
    }
    return value;
  });
  return missing ? null : path;
}

// The principal kind a request names: exactly one of the fixed words given
// once, or null for anything else (absent, repeated, or any other value).
export function requestedKindOf(value: unknown): PrincipalKind | null {
  const single = Array.isArray(value)
    ? value.length === 1
      ? value[0]
      : null
    : value;
  if (isOneOf(PRINCIPAL_KINDS, single)) {
    return single;
  }
  // DEV-001 (hosted E2E D2): or the workspace a named page belongs to.
  const path = returnPageOf(single)?.path ?? null;
  return (
    PRINCIPAL_KINDS.find((kind) => path !== null && within(path, kind)) ?? null
  );
}

const within = (path: string, kind: PrincipalKind) =>
  path === `/${kind}` || path.startsWith(`/${kind}/`);

// DEV-001 release 6 staging fixes (L5): a stopped page's query travels with
// its path, so a step-up returns to the page exactly as it was asked for
// (for example /attorney/schedule?section=preview). Only the query part is
// added: the path is still checked by the sign-in continuation's rules
// (protectedContinuationOf), so the return is always a same-origin,
// relative, protected path. The query holds at most 8 pairs, each key a
// lowercase word (letters, digits and underscores, starting with a letter,
// at most 32 characters) and each value at most 200 characters with no
// control character; it is written in the one canonical form
// URLSearchParams gives (every other character percent-encoded), so it can
// never end the path, add a fragment or name another origin.
const QUERY_KEY = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_QUERY_PAIRS = 8;
const MAX_QUERY_VALUE = 200;
// eslint-disable-next-line no-control-regex
const QUERY_CONTROL = /[\u0000-\u001f\u007f]/;

// The canonical "?…" form of these pairs ("" for none), or null.
function canonicalQueryOf(
  pairs: readonly (readonly [string, string])[],
): string | null {
  if (pairs.length === 0) {
    return "";
  }
  if (
    pairs.length > MAX_QUERY_PAIRS ||
    !pairs.every(
      ([key, value]) =>
        QUERY_KEY.test(key) &&
        value.length <= MAX_QUERY_VALUE &&
        !QUERY_CONTROL.test(value),
    )
  ) {
    return null;
  }
  return `?${new URLSearchParams(pairs.map(([key, value]) => [key, value])).toString()}`;
}

// DEV-001 release 6 staging fixes (L5): a page's own query values (its
// searchParams, each a string or a list of strings) in the canonical form a
// step-up carries, "" when there are none, or null when they do not fit the
// rules above (the page is then returned to without its query).
export function stepUpQueryOf(values: unknown): string | null {
  if (values === undefined || values === null) {
    return "";
  }
  if (typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  const pairs: (readonly [string, string])[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      continue;
    }
    const list: readonly unknown[] = Array.isArray(value) ? value : [value];
    for (const entry of list) {
      if (typeof entry !== "string") {
        return null;
      }
      pairs.push([key, entry]);
    }
  }
  return canonicalQueryOf(pairs);
}

// A named return page: its checked path and its canonical query ("" for
// none), or null. The value must be one string: a protected path by the
// sign-in continuation's rules, optionally followed by "?" and a query
// already in its canonical form (what stepUpQueryOf writes); nothing else.
function returnPageOf(
  value: unknown,
): { readonly path: string; readonly query: string } | null {
  if (typeof value !== "string") {
    return null;
  }
  const mark = value.indexOf("?");
  const path = protectedContinuationOf(
    mark === -1 ? value : value.slice(0, mark),
  );
  if (path === null) {
    return null;
  }
  if (mark === -1) {
    return { path, query: "" };
  }
  const raw = value.slice(mark + 1);
  if (raw === "" || raw.length > 2000) {
    return null;
  }
  const query = canonicalQueryOf([...new URLSearchParams(raw).entries()]);
  return query === `?${raw}` ? { path, query } : null;
}

// DEV-001 (hosted E2E D2): the page a step-up names to return to: one value,
// a protected path inside the served kind's own workspace, rebuilt from its
// checked segments by the sign-in continuation's rules (no query, fragment,
// dot segment, encoding trick or other origin); anything else names none.
// DEV-001 release 6 staging fixes (L5): or such a path with a query in its
// canonical form (returnPageOf); still no fragment or other origin.
export function stepUpTargetOf(
  requested: unknown,
  kind: PrincipalKind,
): string | null {
  const single = Array.isArray(requested)
    ? requested.length === 1
      ? requested[0]
      : null
    : requested;
  // DEV-001 release 6 staging fixes (L5): with its canonical query.
  const page = returnPageOf(single);
  return page !== null && within(page.path, kind)
    ? `${page.path}${page.query}`
    : null;
}

// DEV-001 (hosted E2E D2): where a confirmed step-up returns: the page it
// named, or else the central workspace routing for an attorney who is not
// also staff (by their standing: an application in progress to the
// professional page, one under review or suspended to the application
// page), or the staff home. Every destination decides its own access again.
export function stepUpDestinationOf(
  requested: unknown,
  kind: PrincipalKind,
  kinds: readonly PrincipalKind[],
): string {
  return (
    stepUpTargetOf(requested, kind) ??
    (kind === "attorney" && !kinds.includes("staff")
      ? WORKSPACE_PATH
      : STEP_UP_DESTINATIONS[kind])
  );
}

// The kind a step-up serves: the requested one when the principal holds it,
// otherwise the first kind the principal holds. Never anything the request
// wrote beyond choosing between the principal's own kinds.
export function servedKindOf(
  requested: unknown,
  kinds: readonly PrincipalKind[],
): PrincipalKind {
  const asked = requestedKindOf(requested);
  if (asked !== null && kinds.includes(asked)) {
    return asked;
  }
  return PRINCIPAL_KINDS.find((kind) => kinds.includes(kind)) ?? "staff";
}
