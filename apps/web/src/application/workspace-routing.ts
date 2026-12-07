// Centralized post-authentication routing and account standing (DEV-001).
//
// The one place that decides where a signed-in person lands: the fixed
// /workspace route (every sign-in without a continuation, and the email
// confirmation's completion and finish step, go there), and the protected
// pages' sign-in continuation (signInDestinationOf, re-exported here). It
// also answers what the account frames and account pages show about the
// signed-in account: its email address, its name, its account state, the
// workspaces it holds and its attorney application's standing.
//
// Provider-neutral and injectable: each request hands in its own ports. The
// subject comes from the trusted session boundary; a fresh read of the
// request's own Auth user must name exactly that subject. The account's own
// User, Staff Profile, Attorney Profile and Client profile are read through
// the request's own session, under the database's own-row policies, keyed
// only by the verified account and the User row it names; the staff requests
// for more information are the existing exact-key read of the applicant's own
// profile (P3-003). Nothing the browser sends is read, and nothing is
// written.
//
// The registration path an account was created through (the sign-up page's
// attorney entry, recorded as the Auth user's rosuno_registration_path
// metadata) is a routing hint only: it decides nothing but whether an
// account with no attorney profile is sent to start the attorney application
// or to the client workspace. It confers no role, verification, eligibility
// or bookability, and every destination decides its own access again on the
// server, as it always has. Role and access never come from it.
//
// Every answer is read strictly: an unexpected column, value or combination
// makes the whole standing unavailable, and an unavailable standing lands on
// the neutral account page (fail closed: it shows only what it can read and
// opens no workspace), a signed-out request on sign-in.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30, "Decline
// application"): for a removed profile, the pages that show the requests
// also read whether the application was declined (the decline's audit
// event, through the same exact-key professional boundary) and the message
// review staff wrote for the applicant; nothing else of it is read.
//
// DEV-001 release 4 (pass 15c; the owner's directive on routing): a client
// lands on the home page, not the client workspace; an account whose
// standing cannot be read, that holds no Rosuno User or whose account is not
// active lands on the neutral account page (/account), which says what it
// can and links only to what the account holds. The attorney and staff
// destinations are unchanged.

import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import {
  ACCOUNT_STATES,
  isOneOf,
  isUuid,
  PROFILE_STATES,
  readExact,
  STAFF_STATES,
  type AccountState,
} from "./professional-records.ts";
import { resolveSession, type ServerSessionSource } from "./session.ts";

export {
  signInDestinationOf,
  signInPathTo,
  WORKSPACE_PATH,
} from "./sign-in-continuation.ts";

// ---------------------------------------------------------------------------
// The registration path hint
// ---------------------------------------------------------------------------

export const REGISTRATION_PATHS = Object.freeze([
  "client",
  "attorney",
] as const);
export type RegistrationPath = (typeof REGISTRATION_PATHS)[number];

// The Auth user metadata key the registration records the path under.
export const REGISTRATION_PATH_KEY = "rosuno_registration_path";

// The path a recorded hint names: exactly "attorney" is the attorney path;
// anything else, or nothing, is the default client path.
export function registrationPathOf(value: unknown): RegistrationPath {
  return value === "attorney" ? "attorney" : "client";
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

// One fresh read of the request's own Auth user, exactly as reported, or
// "unreadable" when the read failed.
export type IdentityAccountRead =
  | {
      readonly kind: "user";
      readonly id: unknown;
      readonly email: unknown;
      readonly emailConfirmedAt: unknown;
      readonly registrationPath: unknown;
    }
  | { readonly kind: "unreadable" };

export const STANDING_USER_COLUMNS = Object.freeze([
  "id",
  "auth_user_id",
  "display_name",
  "account_state",
]);
export const STANDING_STAFF_COLUMNS = Object.freeze([
  "id",
  "user_id",
  "staff_state",
]);
export const STANDING_ATTORNEY_COLUMNS = Object.freeze([
  "id",
  "user_id",
  "profile_state",
]);
export const STANDING_CLIENT_COLUMNS = Object.freeze(["id", "user_id"]);
export const INFORMATION_REQUEST_COLUMNS = Object.freeze([
  "id",
  "occurred_at",
  "action_code",
  "after_snapshot",
]);

// Request-scoped, unprivileged reads under the database's own-row policies.
export type AccountStandingReads = {
  readonly currentAccount: () => Promise<IdentityAccountRead>;
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly staffProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly attorneyProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly clientProfilesOf: (userId: string) => Promise<RowsResult>;
};

// The existing exact-key read of the staff requests for more information
// about one applicant's own profile (P3-003), newest first. DEV-001 release
// 5: and the decline of the application, if any (its audit event).
export type InformationRequestReads = {
  readonly informationRequestsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly declinesOf?: (attorneyId: string) => Promise<RowsResult>;
};

export const DECLINE_COLUMNS = Object.freeze([
  "id",
  "occurred_at",
  "action_code",
  "reason_code",
  "after_snapshot",
]);

export type AccountStandingSources = {
  readonly session: ServerSessionSource;
  readonly reads: () => Promise<AccountStandingReads | null>;
  // Given only where the page shows the requests (the application status
  // and account pages); routing never needs them.
  readonly informationRequests?: () => Promise<InformationRequestReads | null>;
};

// ---------------------------------------------------------------------------
// Standing
// ---------------------------------------------------------------------------

// The attorney application's standing, from the Attorney Profile's lifecycle
// stage and, in the applicant stage, whether review staff asked for more
// information. Each is a record stage only.
export const ATTORNEY_STANDINGS = Object.freeze([
  "in-progress",
  "more-information",
  "under-review",
  "approved",
  "suspended",
  "removed",
] as const);
export type AttorneyStanding = (typeof ATTORNEY_STANDINGS)[number];

export type InformationRequest = {
  readonly requestedAt: string;
  readonly message: string;
};

// DEV-001 release 5: a declined application: when, and the message review
// staff wrote for the applicant.
export type ApplicationDecline = {
  readonly decidedAt: string;
  readonly message: string;
};

export type ReadyStanding = {
  readonly status: "ready";
  readonly email: string;
  readonly displayName: string | null;
  // null: the account holds no Rosuno User (nothing is provisioned for it).
  readonly accountState: AccountState | null;
  readonly registrationPath: RegistrationPath;
  readonly staff: boolean;
  readonly client: boolean;
  readonly attorney: AttorneyStanding | null;
  // The staff requests for more information, newest first; empty unless
  // they were read (see AccountStandingSources).
  readonly informationRequests: readonly InformationRequest[];
  // DEV-001 release 5: present only when read (a removed profile, on the
  // pages that read the requests): the decline, or null when the removal
  // was not a declined application.
  readonly decline?: ApplicationDecline | null;
};

export type AccountStanding =
  | { readonly status: "sign-in-required" }
  | { readonly status: "unavailable" }
  | ReadyStanding;

const SIGN_IN_REQUIRED = Object.freeze({ status: "sign-in-required" } as const);
const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const NO_REQUESTS: readonly InformationRequest[] = Object.freeze([]);

const INFORMATION_REQUESTED = "attorney_information_requested";
const MAX_DISPLAY_NAME = 200;

// Thrown for anything unreadable or inconsistent; never passed on.
class Unreadable extends Error {
  constructor() {
    super("The account standing could not be read.");
  }
}

// The one row of a successful read, or null when it found none. A failed
// read, more than one row, or a row with other columns cannot be read.
function singleRow(
  result: unknown,
  columns: readonly string[],
): ReadonlyMap<string, unknown> | null {
  const rows = rowsOf(result);
  if (rows === null || rows.length > 1) {
    throw new Unreadable();
  }
  if (rows.length === 0) {
    return null;
  }
  const row = readExact(rows[0], columns);
  if (row === null || !isUuid(row.get("id"))) {
    throw new Unreadable();
  }
  return row;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

// The display name exactly as recorded, or null when none is recorded.
function displayNameOf(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string" || value.length > MAX_DISPLAY_NAME) {
    throw new Unreadable();
  }
  return value.trim() === "" ? null : value;
}

function snapshotMessage(snapshot: unknown): unknown {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(
    snapshot,
    "message_to_applicant",
  );
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

// The staff requests for more information, newest first. Only the message
// written for the applicant is read; a row of another kind is unreadable.
export function informationRequestsOf(
  result: unknown,
): readonly InformationRequest[] | null {
  const rows = rowsOf(result);
  if (rows === null) {
    return null;
  }
  const requests: { readonly at: number; readonly view: InformationRequest }[] =
    [];
  for (const row of rows) {
    const fields = readExact(row, INFORMATION_REQUEST_COLUMNS);
    const at = fields?.get("occurred_at");
    if (
      fields === null ||
      !isUuid(fields.get("id")) ||
      typeof at !== "string" ||
      Number.isNaN(Date.parse(at)) ||
      fields.get("action_code") !== INFORMATION_REQUESTED
    ) {
      return null;
    }
    const message = snapshotMessage(fields.get("after_snapshot"));
    if (typeof message !== "string" || message.trim() === "") {
      continue;
    }
    requests.push({
      at: Date.parse(at),
      view: Object.freeze({ requestedAt: at, message }),
    });
  }
  requests.sort((a, b) => b.at - a.at);
  return Object.freeze(requests.map((entry) => entry.view));
}

const DECLINE_ACTION = "attorney_profile_state_changed";
const DECLINE_REASON = "staff_review_decline";

// DEV-001 release 5: the newest decline of the application, or null when
// there is none; a row of another kind or shape is unreadable (null result
// means unreadable, { decline: null } none).
export function declineOf(
  result: unknown,
): { readonly decline: ApplicationDecline | null } | null {
  const rows = rowsOf(result);
  if (rows === null) {
    return null;
  }
  let newest: ApplicationDecline | null = null;
  for (const row of rows) {
    const fields = readExact(row, DECLINE_COLUMNS);
    const at = fields?.get("occurred_at");
    const after = fields?.get("after_snapshot");
    if (
      fields === null ||
      !isUuid(fields.get("id")) ||
      typeof at !== "string" ||
      Number.isNaN(Date.parse(at)) ||
      fields.get("action_code") !== DECLINE_ACTION ||
      fields.get("reason_code") !== DECLINE_REASON
    ) {
      return null;
    }
    const message = snapshotMessage(after);
    if (typeof message !== "string" || message.trim() === "") {
      return null;
    }
    if (newest === null || Date.parse(at) > Date.parse(newest.decidedAt)) {
      newest = Object.freeze({ decidedAt: at, message });
    }
  }
  return Object.freeze({ decline: newest });
}

type Account = {
  readonly id: string;
  readonly email: string;
  readonly confirmed: boolean;
  readonly registrationPath: RegistrationPath;
};

// The trusted session subject of the request, or null when it is anonymous.
async function subjectOf(
  sources: AccountStandingSources,
): Promise<string | null> {
  try {
    const session = await resolveSession(sources.session);
    return session.status === "authenticated" ? session.subject : null;
  } catch {
    throw new Unreadable();
  }
}

// The request's own confirmed account, from a fresh read that must name
// exactly the trusted session subject.
async function accountOf(
  subject: string,
  reads: AccountStandingReads,
): Promise<Account> {
  const read = readExact(await attempt(() => reads.currentAccount()), [
    "kind",
    "id",
    "email",
    "emailConfirmedAt",
    "registrationPath",
  ]);
  if (
    read?.get("kind") !== "user" ||
    read.get("id") !== subject ||
    !isUuid(subject) ||
    !isNonEmptyString(read.get("email"))
  ) {
    throw new Unreadable();
  }
  const confirmedAt = read.get("emailConfirmedAt");
  return {
    id: subject,
    email: read.get("email") as string,
    confirmed: isNonEmptyString(confirmedAt),
    registrationPath: registrationPathOf(read.get("registrationPath")),
  };
}

const ATTORNEY_STAGE_STANDINGS = Object.freeze({
  applicant: "in-progress",
  under_review: "under-review",
  approved: "approved",
  suspended: "suspended",
  removed: "removed",
} as const);

// Resolves the signed-in account's standing for the current request. It only
// reads, and it never throws.
export async function resolveAccountStanding(
  sources: AccountStandingSources,
): Promise<AccountStanding> {
  try {
    // A signed-out request is told to sign in before any port is built.
    const subject = await subjectOf(sources);
    if (subject === null) {
      return SIGN_IN_REQUIRED;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const account = await accountOf(subject, reads);
    const base = {
      status: "ready" as const,
      email: account.email,
      registrationPath: account.registrationPath,
    };
    // An unconfirmed address holds nothing; nothing more is read.
    if (!account.confirmed) {
      return Object.freeze({
        ...base,
        displayName: null,
        accountState: null,
        staff: false,
        client: false,
        attorney: null,
        informationRequests: NO_REQUESTS,
      });
    }
    const user = singleRow(
      await attempt(() => reads.usersOf(account.id)),
      STANDING_USER_COLUMNS,
    );
    if (user === null) {
      return Object.freeze({
        ...base,
        displayName: null,
        accountState: null,
        staff: false,
        client: false,
        attorney: null,
        informationRequests: NO_REQUESTS,
      });
    }
    const state = user.get("account_state");
    if (
      user.get("auth_user_id") !== account.id ||
      !isOneOf(ACCOUNT_STATES, state)
    ) {
      return UNAVAILABLE;
    }
    const displayName = displayNameOf(user.get("display_name"));
    // Only an active User holds a workspace.
    if (state !== "active") {
      return Object.freeze({
        ...base,
        displayName,
        accountState: state,
        staff: false,
        client: false,
        attorney: null,
        informationRequests: NO_REQUESTS,
      });
    }
    const userId = user.get("id") as string;
    const [staffRows, attorneyRows, clientRows] = await Promise.all([
      attempt(() => reads.staffProfilesOf(userId)),
      attempt(() => reads.attorneyProfilesOf(userId)),
      attempt(() => reads.clientProfilesOf(userId)),
    ]);
    const staff = singleRow(staffRows, STANDING_STAFF_COLUMNS);
    const attorney = singleRow(attorneyRows, STANDING_ATTORNEY_COLUMNS);
    const client = singleRow(clientRows, STANDING_CLIENT_COLUMNS);
    if (
      (staff !== null &&
        (staff.get("user_id") !== userId ||
          !isOneOf(STAFF_STATES, staff.get("staff_state")))) ||
      (attorney !== null &&
        (attorney.get("user_id") !== userId ||
          !isOneOf(PROFILE_STATES, attorney.get("profile_state")))) ||
      (client !== null && client.get("user_id") !== userId)
    ) {
      return UNAVAILABLE;
    }
    let standing: AttorneyStanding | null =
      attorney === null
        ? null
        : ATTORNEY_STAGE_STANDINGS[
            attorney.get(
              "profile_state",
            ) as keyof typeof ATTORNEY_STAGE_STANDINGS
          ];
    let informationRequests = NO_REQUESTS;
    if (
      attorney !== null &&
      standing === "in-progress" &&
      sources.informationRequests !== undefined
    ) {
      const port = await portFrom(sources.informationRequests);
      const requests =
        port === null
          ? null
          : informationRequestsOf(
              await attempt(() =>
                port.informationRequestsOf(attorney.get("id") as string),
              ),
            );
      if (requests === null) {
        return UNAVAILABLE;
      }
      informationRequests = requests;
      if (requests.length > 0) {
        standing = "more-information";
      }
    }
    // DEV-001 release 5: a removed profile's decline, where it is shown.
    let decline: { readonly decline: ApplicationDecline | null } | undefined;
    if (
      attorney !== null &&
      standing === "removed" &&
      sources.informationRequests !== undefined
    ) {
      const port = await portFrom(sources.informationRequests);
      if (port !== null && port.declinesOf !== undefined) {
        const read = declineOf(
          await attempt(() => port.declinesOf!(attorney.get("id") as string)),
        );
        if (read === null) {
          return UNAVAILABLE;
        }
        decline = read;
      }
    }
    return Object.freeze({
      ...base,
      displayName,
      accountState: state,
      staff: staff?.get("staff_state") === "active",
      client: client !== null,
      attorney: standing,
      informationRequests,
      ...(decline === undefined ? {} : { decline: decline.decline }),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Destinations
// ---------------------------------------------------------------------------

// Every place routing ever sends a request: fixed first-party paths only.
// DEV-001 pass 7 (hosted run observation O1): an approved attorney lands on
// the workspace Overview (/attorney/dashboard, the design's home of the
// attorney workspace), not the restricted entry page at /attorney.
// DEV-001 release 4 (pass 15c): a client lands on the home page ("/"), and
// an unreadable or inactive account on the neutral account page.
export const WORKSPACE_DESTINATIONS = Object.freeze([
  "/staff",
  "/attorney/dashboard",
  "/attorney/professional",
  "/attorney/application",
  "/attorney/apply",
  "/client",
  "/",
  "/account",
  "/auth/confirm",
  "/sign-in",
] as const);
export type WorkspaceDestination = (typeof WORKSPACE_DESTINATIONS)[number];

// Where each attorney application standing continues: the application
// itself (the professional setup, which shows any staff request for more
// information) while it is being prepared, the application status page
// while it is with Rosuno or no longer active, and the attorney workspace's
// Overview once approved.
export const ATTORNEY_DESTINATIONS: Readonly<
  Record<AttorneyStanding, WorkspaceDestination>
> = Object.freeze({
  "in-progress": "/attorney/professional",
  "more-information": "/attorney/professional",
  "under-review": "/attorney/application",
  approved: "/attorney/dashboard",
  suspended: "/attorney/application",
  removed: "/attorney/application",
});

// The one destination for a standing: staff first, then an existing
// attorney profile by its standing, then an account created through the
// attorney entry with no attorney profile yet (start the application), then
// the home page (DEV-001 pass 15c: a client's landing page). A signed-out
// request goes to sign-in; an unreadable standing, an account without a
// Rosuno User, or a suspended or closed account fails closed to the neutral
// account page (which opens no workspace and decides what it shows itself);
// a User whose confirmed setup did not finish goes to the finish step.
export function workspaceDestinationOf(
  standing: AccountStanding,
): WorkspaceDestination {
  if (standing.status === "sign-in-required") {
    return "/sign-in";
  }
  if (standing.status !== "ready") {
    return "/account";
  }
  if (standing.accountState === "pending_verification") {
    return "/auth/confirm";
  }
  if (standing.accountState !== "active") {
    return "/account";
  }
  if (standing.staff) {
    return "/staff";
  }
  if (standing.attorney !== null) {
    return ATTORNEY_DESTINATIONS[standing.attorney];
  }
  if (standing.registrationPath === "attorney") {
    return "/attorney/apply";
  }
  return "/";
}

export async function resolveWorkspaceDestination(
  sources: AccountStandingSources,
): Promise<WorkspaceDestination> {
  try {
    return workspaceDestinationOf(await resolveAccountStanding(sources));
  } catch {
    return "/account";
  }
}

// DEV-001 release 4 (pass 15c): which public header a signed-in request
// sees: a staff member's (an Admin link) or every other account's (the
// fixed workspace route). It confers nothing; the staff workspace decides
// its own access.
export type SiteSessionKind = "anonymous" | "authenticated" | "staff";

export function siteSessionOf(standing: AccountStanding): SiteSessionKind {
  if (standing.status === "sign-in-required") {
    return "anonymous";
  }
  return standing.status === "ready" &&
    standing.accountState === "active" &&
    standing.staff
    ? "staff"
    : "authenticated";
}

// ---------------------------------------------------------------------------
// What the account frames show
// ---------------------------------------------------------------------------

export type WorkspaceRole = "staff" | "attorney" | "client";

export type WorkspaceLink = {
  readonly role: WorkspaceRole;
  readonly href: WorkspaceDestination;
  readonly label: string;
};

// Every workspace the account holds, highest first (staff, attorney, client):
// the first is where routing lands, the rest are the account's other
// workspaces. An attorney application is listed while it is being prepared
// or reviewed, and the attorney entry's hint lists starting one.
export function workspacesOf(
  standing: AccountStanding,
): readonly WorkspaceLink[] {
  if (standing.status !== "ready" || standing.accountState !== "active") {
    return Object.freeze([]);
  }
  const links: WorkspaceLink[] = [];
  if (standing.staff) {
    links.push({ role: "staff", href: "/staff", label: "Staff workspace" });
  }
  if (standing.attorney !== null) {
    links.push({
      role: "attorney",
      href: ATTORNEY_DESTINATIONS[standing.attorney],
      label:
        standing.attorney === "approved"
          ? "Attorney workspace"
          : standing.attorney === "suspended" || standing.attorney === "removed"
            ? "Attorney status"
            : "Attorney application",
    });
  } else if (standing.registrationPath === "attorney") {
    links.push({
      role: "attorney",
      href: "/attorney/apply",
      label: "Attorney application",
    });
  }
  if (standing.client) {
    links.push({ role: "client", href: "/client", label: "Client workspace" });
  }
  return Object.freeze(links.map((link) => Object.freeze(link)));
}

// The role the account is signed in as in one area of the product, as words.
export const ROLE_LABELS: Readonly<Record<WorkspaceRole, string>> =
  Object.freeze({
    staff: "Staff account",
    attorney: "Attorney account",
    client: "Client account",
  });

// Each attorney application standing, as words. Each is a record stage
// only: none establishes verification, eligibility or bookability.
export const ATTORNEY_STANDING_LABELS: Readonly<
  Record<AttorneyStanding, string>
> = Object.freeze({
  "in-progress": "Application in progress",
  "more-information": "More information needed",
  "under-review": "Application under review",
  approved: "Application approved",
  suspended: "Attorney access suspended",
  removed: "Attorney profile removed",
});

// Each Rosuno User account state, as words.
export const ACCOUNT_STATE_WORDS: Readonly<Record<AccountState, string>> =
  Object.freeze({
    pending_verification: "Setup not finished",
    active: "Active",
    suspended: "Suspended",
    closed: "Closed",
  });

// The account's role in an area: the area's own role when the account holds
// it, else (and for the account pages, which belong to no one area) the
// highest role it holds, else null (no workspace).
export function roleIn(
  standing: AccountStanding,
  area: WorkspaceRole | null,
): WorkspaceRole | null {
  const roles = workspacesOf(standing).map((link) => link.role);
  return area !== null && roles.includes(area) ? area : (roles[0] ?? null);
}

// What an area's account strip says about the signed-in account: its name
// and email address, the role the area is used as (or, when the account
// holds no such role, its highest role), the account or application
// standing worth saying, and its other workspaces. Null unless signed in
// with a readable standing.
export type AccountSummary = {
  readonly email: string;
  readonly displayName: string | null;
  readonly role: string;
  readonly standing: string | null;
  // Where the standing is shown in full: the attorney application status
  // page for an application's standing, else null.
  readonly standingHref: string | null;
  readonly workspaces: readonly {
    readonly href: string;
    readonly label: string;
  }[];
};

export function accountSummaryOf(
  standing: AccountStanding,
  area: WorkspaceRole | null,
): AccountSummary | null {
  if (standing.status !== "ready") {
    return null;
  }
  const role = roleIn(standing, area);
  const words =
    standing.accountState === null
      ? "Setup not finished"
      : standing.accountState !== "active"
        ? ACCOUNT_STATE_WORDS[standing.accountState]
        : role === "attorney" &&
            standing.attorney !== null &&
            standing.attorney !== "approved"
          ? ATTORNEY_STANDING_LABELS[standing.attorney]
          : null;
  const application =
    standing.accountState === "active" &&
    role === "attorney" &&
    standing.attorney !== null &&
    standing.attorney !== "approved";
  // DEV-001 release 4 (pass 15c; the owner's directive: administrators
  // never appear as clients while signing in): on the account pages (the
  // sign-in security pages among them), a staff member's strip lists no
  // client workspace: staff takes precedence there.
  // DEV-001 release 5 (pass 16e; hosted E2E D1 and O4, the owner's
  // directive: administrators must not appear as clients): wherever the
  // strip names the account a staff or attorney account (the staff and
  // attorney frames, and the account pages' step-up and setup pages for
  // such an account), it lists no client workspace. An account that also
  // holds a client profile reaches it from the account page (/account),
  // which lists every workspace the account holds (workspacesOf).
  const professional = role === "staff" || role === "attorney";
  return Object.freeze({
    email: standing.email,
    displayName: standing.displayName,
    role: role === null ? "Signed-in account" : ROLE_LABELS[role],
    standing: words,
    standingHref: application ? "/attorney/application" : null,
    workspaces: Object.freeze(
      workspacesOf(standing)
        .filter(
          (link) =>
            link.role !== role && !(professional && link.role === "client"),
        )
        .map((link) => Object.freeze({ href: link.href, label: link.label })),
    ),
  });
}

// DEV-001 release 6 (pass 18b; the owner's direction: an account avatar menu
// with the destinations of the account's type and no account-selection
// page): the menu's destinations, the workspace of the role the area is used
// as (or, outside an area or without that role, the account's highest) first,
// then the account's other workspaces exactly as the area's summary lists
// them (so an administrator's or attorney's menu lists no client workspace,
// as the strip did). Null unless signed in with a readable standing.
export function accountMenuLinksOf(
  standing: AccountStanding,
  area: WorkspaceRole | null,
): readonly { readonly href: string; readonly label: string }[] | null {
  const summary = accountSummaryOf(standing, area);
  if (summary === null) {
    return null;
  }
  const role = roleIn(standing, area);
  const own = workspacesOf(standing).find((link) => link.role === role);
  return Object.freeze([
    ...(own === undefined
      ? []
      : [Object.freeze({ href: own.href, label: own.label })]),
    ...summary.workspaces,
  ]);
}
