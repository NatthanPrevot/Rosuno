// Restricted staff verification workspace (P3-003).
//
// Provider-neutral and injectable. For every read and every change it
// establishes afresh, on the server: the trusted session subject, a fresh
// Auth read of that account with a confirmed email, the account's one active
// Rosuno User, that User's one active Staff Profile, and, for the exact
// jurisdiction a read or change concerns, the database's own
// manage_attorney_verification scope predicate answered for the caller's own
// session. A Staff Profile alone grants nothing; a grant that is revoked,
// expired, resource-scoped, for another jurisdiction, or unreadable denies.
// Profile-level review needs the global (jurisdiction-free) scope, exactly
// as the database's own read policy for attorney profiles does. Staff never
// review their own attorney profile.
//
// What staff see is read through the request's own session under the
// database's row policies, so it is never wider than those policies allow.
// Changes run through the privileged port only after authorization, keyed by
// the authorized record and guarded by its current state. Evidence records
// what a named source showed, when, how, and by whom; an unavailable source
// is recorded as an audit event and never as evidence. No regulator answer,
// verified label, policy, or approval rule is invented. Eligibility
// determinations are persisted only on an explicit request, as immutable
// evaluations; viewing a current assessment persists nothing.
//
// Every change is one call of one staff write function through the
// request's own authenticated session (P3-904). The checks below decide what
// the reviewer is told before anything is sent; the database function
// decides again, on rows it locks for the session's own identity (active
// User, active Staff Profile, one currently valid grant for the exact scope,
// the target profile's stage, and the record's version), whether the change
// happens, and writes it together with its audit event in one transaction.
// A revocation, expiry, re-scoping, deactivation, or suspension therefore
// either denies the change or waits for it to finish; it can never slip in
// between the decisive check and the write.

import {
  assessEligibility,
  evaluationRowOf,
  type EligibilityAssessment,
} from "./eligibility-assessment.ts";
import {
  ELIGIBILITY_POLICY_TYPE,
  POLICY_VERSION_COLUMNS,
  selectEligibilityPolicy,
} from "./policy-selection.ts";
import {
  AUDIT_ACTIONS,
  writeOnce,
  type WriteAnswer,
  type WriteResult,
} from "./professional-audit.ts";
import {
  activeUserOf,
  attempt,
  confirmedAccountOf,
  DENIED,
  portFrom,
  rowsOf,
  SIGN_IN_REQUIRED,
  textField,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isUuid,
  readDiscipline,
  readEvaluation,
  readEvidence,
  readEvidenceSubject,
  readClaimWithdrawal,
  readExact,
  readInsurance,
  readJurisdiction,
  readLicense,
  readPracticeArea,
  readPracticeAuthorisation,
  readProfile,
  readRows,
  STAFF_STATES,
  type DisciplineRecord,
  type EvidenceRecord,
  type InsuranceRecord,
  type LicenseRecord,
  type PracticeAuthorisationRecord,
  type ProfileRecord,
  type ProfileState,
  type SubjectKind,
} from "./professional-records.ts";
import {
  bindEnvironment,
  type EnvironmentBinding,
  type EnvironmentConfiguration,
} from "./environment-binding.ts";
import {
  artifactTypeOf,
  BEGIN_ARTIFACT_OUTCOMES,
  bytesOf,
  digestOf,
  RESOURCE_BYTE_CEILING,
  resourceOutcomeOf,
  signedAccess,
  storeAndComplete,
  uploadFieldOf,
  type ArtifactType,
  type ContentDigest,
  type ProtectedStorage,
  type ResourceCalls,
} from "./protected-resources.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

export const STAFF_PROFILE_COLUMNS = "id, user_id, staff_state";

// The database predicate's answer for the caller's own session.
export type ScopeAnswer =
  | { readonly kind: "answer"; readonly granted: boolean }
  | { readonly kind: "unreadable" };

// Request-scoped, unprivileged reads under the database's row policies.
export type StaffReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly staffProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly ownAttorneyProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly holdsVerificationScope: (
    jurisdictionId: string | null,
  ) => Promise<ScopeAnswer>;
  // DEV-001 release 6 staging fixes (H1): of many jurisdictions, those the
  // caller holds the verification scope for, in one read (the same
  // predicate for each: staff_capability_jurisdictions with
  // manage_attorney_verification).
  readonly verificationScopeJurisdictions: (
    jurisdictionIds: readonly string[],
  ) => Promise<RowsResult>;
  // The review queue, one page at a time (MVP-001 D-4). Each paged read
  // leaves out removed profiles, the caller's own attorney profile, and
  // anything but pending requests in the database itself, so a page is never
  // shortened afterwards.
  // DEV-001 (journey fixes, S-APP-1): optionally one profile stage and a
  // name fragment, both applied in the database before the page is cut.
  readonly queueProfiles: (
    excludedAttorneyId: string | null,
    offset: number,
    count: number,
    filter?: QueueFilter,
  ) => Promise<RowsResult>;
  readonly queueLicenses: (
    excludedAttorneyId: string | null,
    offset: number,
    count: number,
  ) => Promise<RowsResult>;
  readonly queueRequests: (
    excludedAttorneyId: string | null,
    offset: number,
    count: number,
  ) => Promise<RowsResult>;
  // The license claims and pending practice-area requests of the attorneys
  // one queue page shows, read within an explicit row count.
  readonly licensesOfAttorneys: (
    attorneyIds: readonly string[],
    count: number,
  ) => Promise<RowsResult>;
  readonly requestsOfAttorneys: (
    attorneyIds: readonly string[],
    count: number,
  ) => Promise<RowsResult>;
  // DEV-001 release 4 (pass 15a): the practice areas of the attorneys one
  // queue page shows (every authorisation, whatever its status, under the
  // same row policies), for the queue's "Practice areas" column only.
  readonly authorisationsOfAttorneys?: (
    attorneyIds: readonly string[],
    count: number,
  ) => Promise<RowsResult>;
  // DEV-001 release 4 (pass 15a): how many profiles each stage tab holds
  // for the caller's own session (the queue's own filters: never removed,
  // never the caller's own profile, the same name search), one exact count
  // per stage, read under the row policies.
  // DEV-001 release 6 (pass 18a): the approved profiles listed nowhere now
  // (staff_approved_unlisted_attorneys: global verification grant, aal2),
  // each with its activation state; and the activation state of given
  // profiles (staff_attorney_marketplace_listings).
  readonly unlistedApproved?: (name: string | null) => Promise<RowsResult>;
  readonly marketplaceListings?: (
    attorneyIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly queueStageCounts?: (
    excludedAttorneyId: string | null,
    name: string | null,
  ) => Promise<RowsResult>;
  readonly attorneyProfileById: (attorneyId: string) => Promise<RowsResult>;
  // DEV-001 release 5 (20261210050000): the attorney's account (the User's
  // display, first and last name and the Auth email), for a global verifier
  // at aal2 only: staff_attorney_account_identity(p_attorney_id).
  readonly accountIdentityOf?: (attorneyId: string) => Promise<RowsResult>;
  // DEV-001 release 5 (20261210020000): the claims the applicant withdrew
  // after a flag, under the withdrawals' own row policy.
  readonly claimWithdrawalsOf?: (attorneyId: string) => Promise<RowsResult>;
  readonly licensesOf: (attorneyId: string) => Promise<RowsResult>;
  readonly insuranceOf: (attorneyId: string) => Promise<RowsResult>;
  readonly disciplineOf: (attorneyId: string) => Promise<RowsResult>;
  readonly authorisationsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly recordById: (
    kind: SubjectKind,
    recordId: string,
  ) => Promise<RowsResult>;
  readonly evidenceSubjectsFor: (
    kind: SubjectKind,
    recordIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly evidenceByIds: (
    evidenceIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly evaluationsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly practiceAreas: () => Promise<RowsResult>;
  // The database's own environment record (PS-A2 section 5), read through
  // the caller's session.
  readonly environmentIdentity: () => Promise<RowsResult>;
};

// The source-grounded evidence a reviewer submits. The evidence row's id,
// jurisdiction, and reviewer are never taken from here: the database uses
// the server-generated id, the record's own jurisdiction, and the caller.
export type EvidenceFields = {
  readonly source_type: string;
  readonly source_uri: string | null;
  readonly source_reference: string;
  readonly retrieved_at: string;
  readonly evidence_summary: string;
  readonly evidence_digest: string | null;
  readonly verification_method: string;
  readonly discrepancy_flag: boolean;
};

export type DisciplineInsert = {
  readonly jurisdiction_id: string;
  readonly external_reference: string | null;
  readonly finding_type: string | null;
  readonly opened_at: string | null;
  readonly resolved_at: string | null;
  readonly status: string;
};

// A practice-area decision; the database records the decision time.
export type AuthorisationDecision = {
  readonly status: "authorised" | "refused";
  readonly effective_from: string | null;
  readonly effective_until: string | null;
};

export type ReviewTransition = {
  readonly from: "under_review" | "approved";
  // DEV-001 release 5: and removed (a declined application, final).
  readonly to: "approved" | "applicant" | "suspended" | "removed";
};

// The database generates the evidence id (PS section 2.2; MVP-001 S1 SCH-1).
export type FindingWrite = {
  readonly subjectKind: SubjectKind;
  readonly subjectId: string;
  // The record's updated_at exactly as read.
  readonly expectedUpdatedAt: string;
  readonly evidence: EvidenceFields;
  readonly observedStatus: string | null;
  readonly disciplineStatus: string | null;
  readonly resolvedAt: string | null;
};

// The database generates the discipline record and evidence ids (SCH-1).
export type DisciplineWrite = {
  readonly attorneyId: string;
  readonly record: DisciplineInsert;
  readonly evidence: EvidenceFields;
};

// Request-scoped write port: each call is one staff write function run for
// the request's own authenticated session. None takes an actor, reviewer,
// User, grant, or scope; the database derives and locks them itself.
export type StaffWrites = {
  readonly recordFinding: (write: FindingWrite) => Promise<WriteAnswer>;
  readonly recordSourceUnavailable: (
    subjectKind: SubjectKind,
    subjectId: string,
    note: string,
  ) => Promise<WriteAnswer>;
  readonly recordDisciplineFinding: (
    write: DisciplineWrite,
  ) => Promise<WriteAnswer>;
  readonly decidePracticeArea: (
    authorisationId: string,
    expectedUpdatedAt: string,
    decision: AuthorisationDecision,
    note: string,
  ) => Promise<WriteAnswer>;
  readonly changeProfileStage: (
    attorneyId: string,
    intent: ReviewIntent,
    message: string | null,
    note: string | null,
  ) => Promise<WriteAnswer>;
  // One evaluation row as the assessment builds it; the database generates
  // its id (SCH-1).
  readonly recordEvaluation: (
    row: Readonly<Record<string, unknown>>,
  ) => Promise<WriteAnswer>;
};

// Server-only, privileged port with narrow, exact-key reads only (P3-904:
// it no longer writes anything).
export type StaffProvisioning = {
  readonly jurisdictions: () => Promise<RowsResult>;
  readonly attorneyProfileOf: (attorneyId: string) => Promise<RowsResult>;
  readonly accountStateOf: (userId: string) => Promise<RowsResult>;
  readonly licensesIn: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly insuranceIn: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly disciplineIn: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly authorisationsIn: (
    attorneyId: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly evidenceSubjectsOf: (
    kind: SubjectKind,
    recordIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly evidenceOf: (evidenceIds: readonly string[]) => Promise<RowsResult>;
  readonly policyVersionsFor: (
    policyTypeCode: string,
    jurisdictionId: string,
  ) => Promise<RowsResult>;
  readonly authorityReferencesFor: (
    versionIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly profileHistoryOf: (attorneyId: string) => Promise<RowsResult>;
};

export type StaffSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<StaffReads | null>;
  readonly provisioning: () => Promise<StaffProvisioning | null>;
  readonly writes: () => Promise<StaffWrites | null>;
  readonly clock: () => number;
  // The server-side environment configuration compared with the database's
  // own environment record before any policy-driven step (PS-A2 section 6).
  readonly environment: () => EnvironmentConfiguration;
  // MVP-001 S3: the request-scoped resource functions (verification artifact
  // start, completion, and access authorization), the server-only storage
  // port, and the content digest.
  readonly resources: () => Promise<ResourceCalls | null>;
  readonly storage: () => Promise<ProtectedStorage | null>;
  readonly digest: ContentDigest;
};

// ---------------------------------------------------------------------------
// Staff identity and scope
// ---------------------------------------------------------------------------

type StaffContext = {
  readonly userId: string;
  // The staff member's own attorney profile, if any, never reviewable here.
  readonly ownAttorneyId: string | null;
};

async function staffContextOf(
  sources: StaffSources,
  reads: StaffReads,
): Promise<StaffContext | Refusal> {
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const user = await activeUserOf(reads.usersOf, account.accountId);
  if (!("userId" in user)) {
    return user;
  }
  const staff = rowsOf(await attempt(() => reads.staffProfilesOf(user.userId)));
  if (staff === null || staff.length > 1) {
    return UNAVAILABLE;
  }
  if (staff.length === 0) {
    return DENIED;
  }
  const row = readExact(staff[0], STAFF_PROFILE_COLUMNS.split(", "));
  if (
    row === null ||
    !isUuid(row.get("id")) ||
    row.get("user_id") !== user.userId ||
    !isOneOf(STAFF_STATES, row.get("staff_state"))
  ) {
    return UNAVAILABLE;
  }
  if (row.get("staff_state") !== "active") {
    return DENIED;
  }
  const own = rowsOf(
    await attempt(() => reads.ownAttorneyProfilesOf(user.userId)),
  );
  if (own === null || own.length > 1) {
    return UNAVAILABLE;
  }
  const ownProfile = own.length === 1 ? readProfile(own[0]) : null;
  if (
    own.length === 1 &&
    (ownProfile === null || ownProfile.userId !== user.userId)
  ) {
    return UNAVAILABLE;
  }
  return { userId: user.userId, ownAttorneyId: ownProfile?.id ?? null };
}

// Whether the caller holds the scope for exactly this jurisdiction (null
// means the global, jurisdiction-free scope), or null when unreadable.
async function holds(
  reads: StaffReads,
  jurisdictionId: string | null,
): Promise<boolean | null> {
  const answer = readExact(
    await attempt(() => reads.holdsVerificationScope(jurisdictionId)),
    ["kind", "granted"],
  );
  const granted = answer?.get("granted");
  return answer?.get("kind") === "answer" && typeof granted === "boolean"
    ? granted
    : null;
}

type Scope = {
  readonly global: boolean;
  readonly jurisdictions: ReadonlySet<string>;
};

// The caller's scope over the configured jurisdictions, or null when any
// answer is unreadable. DEV-001 release 6 staging fixes (H1): without the
// global scope, every jurisdiction is asked in one read (the same exact
// predicate for each), never one call per jurisdiction.
async function scopeOf(
  reads: StaffReads,
  jurisdictionIds: readonly string[],
): Promise<Scope | null> {
  const global = await holds(reads, null);
  if (global === null) {
    return null;
  }
  if (global || jurisdictionIds.length === 0) {
    return { global, jurisdictions: new Set(global ? jurisdictionIds : []) };
  }
  const rows = rowsOf(
    await attempt(() => reads.verificationScopeJurisdictions(jurisdictionIds)),
  );
  if (rows === null || rows.length > jurisdictionIds.length) {
    return null;
  }
  const held = new Set<string>();
  for (const row of rows) {
    const id = readExact(row, ["jurisdiction_id"])?.get("jurisdiction_id");
    if (
      typeof id !== "string" ||
      !jurisdictionIds.includes(id) ||
      held.has(id)
    ) {
      return null;
    }
    held.add(id);
  }
  return { global, jurisdictions: held };
}

// ---------------------------------------------------------------------------
// Shared reading helpers
// ---------------------------------------------------------------------------

function listOf<T>(
  result: unknown,
  reader: (row: unknown) => T | null,
): readonly T[] | null {
  const rows = rowsOf(result);
  return rows === null ? null : readRows(rows, reader);
}

type Named = { readonly id: string; readonly label: string };

async function jurisdictionsOf(
  provisioning: StaffProvisioning,
): Promise<readonly Named[] | null> {
  const list = listOf(
    await attempt(() => provisioning.jurisdictions()),
    readJurisdiction,
  );
  // DEV-001 release 4 (pass 15a): a jurisdiction by its name only (the
  // design's no-internal-codes rule); its code is no label.
  return list === null ? null : list.map((j) => ({ id: j.id, label: j.name }));
}

const SUBJECT_KINDS = Object.freeze([
  "license",
  "insurance",
  "discipline",
  "practice_area_authorisation",
] as const satisfies readonly SubjectKind[]);

type AnyRecord =
  | LicenseRecord
  | InsuranceRecord
  | DisciplineRecord
  | PracticeAuthorisationRecord;

const READERS: Readonly<
  Record<SubjectKind, (row: unknown) => AnyRecord | null>
> = Object.freeze({
  license: readLicense,
  insurance: readInsurance,
  discipline: readDiscipline,
  practice_area_authorisation: readPracticeAuthorisation,
});

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

export type QueueEntry = {
  readonly attorneyId: string;
  readonly name: string;
  readonly stage: ProfileState | null;
  readonly pendingRequests: number;
  readonly licenseClaims: number;
  // DEV-001 pass 11 (PASS3 S-APP-3): for a profile under review, the
  // profile's last change as the queue read already answers it (its
  // submission: an attorney cannot edit a profile under review); null
  // otherwise or out of scope.
  // DEV-001 release 4 (pass 15a): the latest submission when the history
  // records one.
  readonly waitingSince: string | null;
  // DEV-001 release 4 (pass 15a): the queue's design columns. The names of
  // the jurisdictions of the attorney's licence claims in scope and of the
  // practice areas the attorney asked for or holds (null: not readable now);
  // for jurisdiction-free access, the latest submission of the application
  // (the profile's own audit history) and whether review staff returned it
  // for more information since.
  readonly jurisdictions: readonly string[];
  readonly practiceAreas: readonly string[] | null;
  readonly submittedAt: string | null;
  readonly returned: boolean;
  // DEV-001 release 6 (pass 18a): on the "Approved: not listed" tab, why
  // (the attorney hasn't gone live, or Rosuno's checks aren't met).
  readonly notListed?: "not-live" | "paused" | "checks" | null;
};

// DEV-001 release 6 (pass 18a): one row of the unlisted read, strictly.
const UNLISTED_COLUMNS = Object.freeze([
  "attorney_id",
  "display_name",
  "updated_at",
  "listing_state",
]);
export const UNLISTED_BOUND = 500;

function readUnlisted(row: unknown): {
  readonly id: string;
  readonly displayName: string | null;
  readonly updatedAt: string;
  readonly listingState: "not_live" | "live" | "paused";
} | null {
  const f = readExact(row, UNLISTED_COLUMNS);
  const name = f?.get("display_name");
  const at = f?.get("updated_at");
  const state = f?.get("listing_state");
  if (
    f === null ||
    !isUuid(f.get("attorney_id")) ||
    !(name === null || typeof name === "string") ||
    typeof at !== "string" ||
    Number.isNaN(Date.parse(at)) ||
    (state !== "not_live" && state !== "live" && state !== "paused")
  ) {
    return null;
  }
  return {
    id: f.get("attorney_id") as string,
    displayName: name as string | null,
    updatedAt: at,
    listingState: state,
  };
}

async function unlistedOf(
  reads: StaffReads,
  name: string | null,
): Promise<readonly NonNullable<ReturnType<typeof readUnlisted>>[] | null> {
  const read = reads.unlistedApproved;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(name)));
  if (rows === null || rows.length > UNLISTED_BOUND) {
    return null;
  }
  const out = rows.map(readUnlisted);
  return out.some((row) => row === null)
    ? null
    : (out as NonNullable<ReturnType<typeof readUnlisted>>[]);
}

// DEV-001 release 4 (pass 15a): how many profiles each stage tab holds.
export type QueueStageCounts = Readonly<Record<QueueStageTab, number>>;

export type StaffQueueView =
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | {
      readonly status: "ready";
      readonly global: boolean;
      readonly scope: readonly string[];
      readonly entries: readonly QueueEntry[];
      // Which page this is, how many rows of the queue a page reads, and the
      // neighbouring pages (null when there is none), so nothing in scope is
      // ever left out without the page saying so (MVP-001 D-4).
      readonly page: number;
      readonly pageSize: number;
      readonly previousPage: number | null;
      readonly nextPage: number | null;
      // DEV-001: the tab and the name search shown (jurisdiction-free access
      // only; a jurisdiction-scoped queue lists records, not profiles).
      readonly tab: QueueStageTab;
      readonly name: string | null;
      // DEV-001 release 4 (pass 15a): each tab's count for jurisdiction-free
      // access (with the name search applied), or null when not readable.
      readonly counts: QueueStageCounts | null;
      // The instant the "Waiting" column is measured to.
      readonly asOf: string;
    };

// The queue is read one page at a time, at any size (MVP-001 D-4).
export const QUEUE_PAGE_SIZE = 25;

// DEV-001 (journey fixes, S-APP-1): the design's tabs by stage and the name
// search, for a reviewer with jurisdiction-free access (whose queue lists
// profiles). "all" lists every stage but removed, as before; the default tab
// is "under_review", so drafts still being edited stay out of the default
// view. A name is 1 to 80 letters, digits, spaces, dots, apostrophes or
// hyphens; anything else is no search.
export const QUEUE_STAGE_TABS = Object.freeze([
  "under_review",
  "applicant",
  "approved",
  // DEV-001 release 6 (pass 18a; LIFECYCLE 1.7): approved profiles listed in
  // no jurisdiction now (staff_approved_unlisted_attorneys), so approval is
  // never mistaken for listing.
  "unlisted",
  "suspended",
  "all",
] as const);
export type QueueStageTab = (typeof QUEUE_STAGE_TABS)[number];
export const DEFAULT_QUEUE_TAB: QueueStageTab = "under_review";

export type QueueFilter = {
  readonly stage: Exclude<QueueStageTab, "all" | "unlisted"> | null;
  readonly name: string | null;
};

const QUEUE_NAME = /^[\p{L}\p{N} .'-]{1,80}$/u;

function singleQueryValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function queueTabOf(value: unknown): QueueStageTab {
  const tab = singleQueryValue(value);
  return QUEUE_STAGE_TABS.some((entry) => entry === tab)
    ? (tab as QueueStageTab)
    : DEFAULT_QUEUE_TAB;
}

export function queueNameOf(value: unknown): string | null {
  const name = singleQueryValue(value)?.trim();
  return name !== undefined && QUEUE_NAME.test(name) ? name : null;
}

export function queueFilterOf(
  tab: QueueStageTab,
  name: string | null,
): QueueFilter {
  return Object.freeze({
    stage: tab === "all" ? null : tab === "unlisted" ? "approved" : tab,
    name,
  });
}
// The most license claims, and the most pending requests, counted for the
// attorneys of one page. More than that is unavailable, never cut.
export const QUEUE_RECORD_BOUND = 1000;

// The page a request asks for: a plain decimal page number from 1 to
// 999999, or the first page for anything else.
export function queuePageOf(value: unknown): number {
  return typeof value === "string" && /^[1-9][0-9]{0,5}$/.test(value)
    ? Number(value)
    : 1;
}

const STAGE_ORDER: Readonly<Record<ProfileState, number>> = {
  under_review: 0,
  applicant: 1,
  approved: 2,
  suspended: 3,
  removed: 4,
};

// The authorized review queue, one page at a time: for the global scope, a
// page of the attorney profiles it can read (most recently changed first);
// for a jurisdiction-scoped reviewer, the attorneys of a page of the license
// claims and a page of the pending practice-area requests the row policies
// show (by attorney). Each entry counts all of that attorney's license claims
// and pending requests in scope. A read that answers more than it was asked
// for, or anything it was not asked for, makes the queue unavailable rather
// than silently cut. The caller's own attorney profile never appears.
export async function resolveStaffQueue(
  sources: StaffSources,
  requestedPage?: unknown,
  requestedTab?: unknown,
  requestedName?: unknown,
): Promise<StaffQueueView> {
  try {
    const page = queuePageOf(requestedPage);
    const tab = queueTabOf(requestedTab);
    const name = queueNameOf(requestedName);
    const reads = await portFrom(sources.reads);
    const provisioning = await portFrom(sources.provisioning);
    if (reads === null || provisioning === null) {
      return UNAVAILABLE;
    }
    const staff = await staffContextOf(sources, reads);
    if (!("userId" in staff)) {
      return staff;
    }
    const jurisdictions = await jurisdictionsOf(provisioning);
    if (jurisdictions === null) {
      return UNAVAILABLE;
    }
    const scope = await scopeOf(
      reads,
      jurisdictions.map((j) => j.id),
    );
    if (scope === null) {
      return UNAVAILABLE;
    }
    if (!scope.global && scope.jurisdictions.size === 0) {
      return DENIED;
    }
    const own = staff.ownAttorneyId;
    const offset = (page - 1) * QUEUE_PAGE_SIZE;
    // One more than a page, so the page knows whether another follows.
    const asked = QUEUE_PAGE_SIZE + 1;
    let profiles: readonly ProfileRecord[] = [];
    let attorneyIds: readonly string[];
    let more: boolean;
    let notListed = new Map<string, "not-live" | "paused" | "checks">();
    if (scope.global && tab === "unlisted") {
      // DEV-001 release 6 (pass 18a): the approved profiles listed nowhere,
      // one page of the bounded read.
      const unlisted = await unlistedOf(reads, name);
      if (unlisted === null || unlisted.some((row) => row.id === own)) {
        return UNAVAILABLE;
      }
      const page = unlisted.slice(offset, offset + QUEUE_PAGE_SIZE);
      profiles = page.map((row) =>
        Object.freeze({
          id: row.id,
          userId: "",
          displayName: row.displayName,
          headline: null,
          bio: null,
          yearsExperience: null,
          state: "approved" as const,
          updatedAt: row.updatedAt,
        }),
      );
      notListed = new Map(
        page.map((row) => [
          row.id,
          row.listingState === "not_live"
            ? ("not-live" as const)
            : row.listingState === "paused"
              ? ("paused" as const)
              : ("checks" as const),
        ]),
      );
      attorneyIds = profiles.map((p) => p.id);
      more = unlisted.length > offset + QUEUE_PAGE_SIZE;
    } else if (scope.global) {
      const filter = queueFilterOf(tab, name);
      const read = listOf(
        await attempt(() => reads.queueProfiles(own, offset, asked, filter)),
        readProfile,
      );
      if (
        read === null ||
        read.length > asked ||
        read.some(
          (p) =>
            p.id === own ||
            p.state === "removed" ||
            (filter.stage !== null && p.state !== filter.stage),
        )
      ) {
        return UNAVAILABLE;
      }
      profiles = read.slice(0, QUEUE_PAGE_SIZE);
      attorneyIds = profiles.map((p) => p.id);
      more = read.length > QUEUE_PAGE_SIZE;
    } else {
      const [licenseRows, requestRows] = await Promise.all([
        attempt(() => reads.queueLicenses(own, offset, asked)),
        attempt(() => reads.queueRequests(own, offset, asked)),
      ]);
      const licenses = listOf(licenseRows, readLicense);
      const requests = listOf(requestRows, readPracticeAuthorisation);
      if (
        licenses === null ||
        requests === null ||
        licenses.length > asked ||
        requests.length > asked ||
        licenses.some((l) => l.attorneyId === own) ||
        requests.some((r) => r.attorneyId === own || r.status !== "requested")
      ) {
        return UNAVAILABLE;
      }
      attorneyIds = [
        ...new Set([
          ...licenses.slice(0, QUEUE_PAGE_SIZE).map((l) => l.attorneyId),
          ...requests.slice(0, QUEUE_PAGE_SIZE).map((r) => r.attorneyId),
        ]),
      ];
      more =
        licenses.length > QUEUE_PAGE_SIZE || requests.length > QUEUE_PAGE_SIZE;
    }
    const shown = new Set(attorneyIds);
    let licenseCounts: readonly LicenseRecord[] = [];
    let requestCounts: readonly PracticeAuthorisationRecord[] = [];
    if (attorneyIds.length > 0) {
      const [licenseRows, requestRows] = await Promise.all([
        attempt(() =>
          reads.licensesOfAttorneys(attorneyIds, QUEUE_RECORD_BOUND + 1),
        ),
        attempt(() =>
          reads.requestsOfAttorneys(attorneyIds, QUEUE_RECORD_BOUND + 1),
        ),
      ]);
      const licenses = listOf(licenseRows, readLicense);
      const requests = listOf(requestRows, readPracticeAuthorisation);
      if (
        licenses === null ||
        requests === null ||
        licenses.length > QUEUE_RECORD_BOUND ||
        requests.length > QUEUE_RECORD_BOUND ||
        licenses.some((l) => !shown.has(l.attorneyId)) ||
        requests.some(
          (r) => !shown.has(r.attorneyId) || r.status !== "requested",
        )
      ) {
        return UNAVAILABLE;
      }
      licenseCounts = licenses;
      requestCounts = requests;
    }
    const inScope = (jurisdictionId: string) =>
      scope.global || scope.jurisdictions.has(jurisdictionId);
    // DEV-001 release 4 (pass 15a): the design's columns, each read only
    // for what the page already shows and never failing the queue: the
    // practice areas, each profile's latest submission and the tab counts.
    const [areasOf, submissions, counts] = await Promise.all([
      queueAreasOf(reads, attorneyIds),
      scope.global
        ? queueSubmissionsOf(
            provisioning,
            profiles.map((p) => p.id),
          )
        : Promise.resolve(new Map<string, Submission>()),
      scope.global ? queueCountsOf(reads, own, name) : Promise.resolve(null),
    ]);
    const jurisdictionNames = new Map(
      jurisdictions.map((j) => [j.id, j.label]),
    );
    const entries = new Map<string, QueueEntry>();
    for (const attorneyId of attorneyIds) {
      entries.set(attorneyId, {
        attorneyId,
        name: "Attorney record",
        stage: null,
        pendingRequests: 0,
        licenseClaims: 0,
        waitingSince: null,
        jurisdictions: [],
        practiceAreas:
          areasOf === null ? null : (areasOf.get(attorneyId) ?? []),
        submittedAt: null,
        returned: false,
      });
    }
    for (const profile of profiles) {
      const entry = entries.get(profile.id);
      if (entry !== undefined) {
        const submission = submissions.get(profile.id) ?? null;
        entries.set(profile.id, {
          ...entry,
          name: profile.displayName?.trim() || "Name not provided",
          stage: profile.state,
          waitingSince:
            profile.state === "under_review"
              ? (submission?.submittedAt ?? profile.updatedAt)
              : null,
          submittedAt: submission?.submittedAt ?? null,
          returned:
            profile.state === "applicant" && submission?.returned === true,
          notListed: notListed.get(profile.id) ?? null,
        });
      }
    }
    for (const license of licenseCounts) {
      const entry = entries.get(license.attorneyId);
      if (entry !== undefined && inScope(license.jurisdictionId)) {
        const named =
          jurisdictionNames.get(license.jurisdictionId) ?? "Unavailable";
        entries.set(license.attorneyId, {
          ...entry,
          licenseClaims: entry.licenseClaims + 1,
          jurisdictions: entry.jurisdictions.includes(named)
            ? entry.jurisdictions
            : [...entry.jurisdictions, named].sort(),
        });
      }
    }
    for (const request of requestCounts) {
      const entry = entries.get(request.attorneyId);
      if (entry !== undefined && inScope(request.jurisdictionId)) {
        entries.set(request.attorneyId, {
          ...entry,
          pendingRequests: entry.pendingRequests + 1,
        });
      }
    }
    const sorted = [...entries.values()].sort(
      (a, b) =>
        (a.stage === null ? 5 : STAGE_ORDER[a.stage]) -
          (b.stage === null ? 5 : STAGE_ORDER[b.stage]) ||
        b.pendingRequests - a.pendingRequests ||
        (a.attorneyId < b.attorneyId ? -1 : 1),
    );
    return Object.freeze({
      status: "ready",
      global: scope.global,
      scope: Object.freeze(
        scope.global
          ? ["All jurisdictions"]
          : jurisdictions
              .filter((j) => scope.jurisdictions.has(j.id))
              .map((j) => j.label),
      ),
      entries: Object.freeze(sorted.map((entry) => Object.freeze(entry))),
      page,
      pageSize: QUEUE_PAGE_SIZE,
      previousPage: page > 1 ? page - 1 : null,
      nextPage: more ? page + 1 : null,
      tab,
      name,
      counts,
      asOf: new Date(sources.clock()).toISOString(),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 release 4 (pass 15a): the practice-area names of the attorneys
// one queue page shows, from their authorisations (asked or held: never a
// refused, withdrawn or revoked one), or null when either read is not
// usable, so the column says it could not be read instead of guessing.
const QUEUE_AREA_STATUSES: readonly string[] = Object.freeze([
  "requested",
  "authorised",
  "suspended",
]);

async function queueAreasOf(
  reads: StaffReads,
  attorneyIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  if (attorneyIds.length === 0) {
    return new Map();
  }
  const read = reads.authorisationsOfAttorneys;
  if (read === undefined) {
    return null;
  }
  const [authorisationRows, areaRows] = await Promise.all([
    attempt(() => read(attorneyIds, QUEUE_RECORD_BOUND + 1)),
    attempt(() => reads.practiceAreas()),
  ]);
  const authorisations = listOf(authorisationRows, readPracticeAuthorisation);
  const areas = listOf(areaRows, readPracticeArea);
  if (
    authorisations === null ||
    areas === null ||
    authorisations.length > QUEUE_RECORD_BOUND ||
    authorisations.some((a) => !attorneyIds.includes(a.attorneyId))
  ) {
    return null;
  }
  const names = new Map(areas.map((a) => [a.id, a.name]));
  const byAttorney = new Map<string, string[]>();
  for (const authorisation of authorisations) {
    const name = names.get(authorisation.practiceAreaId);
    if (
      name === undefined ||
      !QUEUE_AREA_STATUSES.includes(authorisation.status)
    ) {
      continue;
    }
    const list = byAttorney.get(authorisation.attorneyId) ?? [];
    if (!list.includes(name)) {
      byAttorney.set(authorisation.attorneyId, [...list, name].sort());
    }
  }
  return byAttorney;
}

type Submission = {
  readonly submittedAt: string | null;
  readonly returned: boolean;
};

// One row of a profile's audit history. DEV-001 release 6 pass 18f: with
// its before snapshot where the read carries it (the row holds exactly these
// columns either way).
function readHistoryRow(row: unknown): ReadonlyMap<string, unknown> | null {
  return (
    readExact(row, [
      "occurred_at",
      "action_code",
      "before_snapshot",
      "after_snapshot",
    ]) ?? readExact(row, ["occurred_at", "action_code", "after_snapshot"])
  );
}

// The latest submission in one profile's audit history, and whether review
// staff asked for more information after it; null when the history is not
// readable.
export function submissionOf(rows: readonly unknown[]): Submission | null {
  let submitted: number | null = null;
  let submittedAt: string | null = null;
  let requested: number | null = null;
  for (const row of rows) {
    const f = readHistoryRow(row);
    const at = f?.get("occurred_at");
    const action = f?.get("action_code");
    if (
      f === null ||
      typeof at !== "string" ||
      typeof action !== "string" ||
      Number.isNaN(Date.parse(at))
    ) {
      return null;
    }
    const ms = Date.parse(at);
    if (
      action === AUDIT_ACTIONS.applicationSubmitted &&
      (submitted === null || ms > submitted)
    ) {
      submitted = ms;
      submittedAt = at;
    }
    if (
      action === AUDIT_ACTIONS.informationRequested &&
      (requested === null || ms > requested)
    ) {
      requested = ms;
    }
  }
  return Object.freeze({
    submittedAt,
    returned:
      requested !== null && (submitted === null || requested >= submitted),
  });
}

async function queueSubmissionsOf(
  provisioning: StaffProvisioning,
  attorneyIds: readonly string[],
): Promise<ReadonlyMap<string, Submission>> {
  const answers = await Promise.all(
    attorneyIds.map(async (attorneyId) => {
      const rows = rowsOf(
        await attempt(() => provisioning.profileHistoryOf(attorneyId)),
      );
      const submission = rows === null ? null : submissionOf(rows);
      return [attorneyId, submission] as const;
    }),
  );
  const map = new Map<string, Submission>();
  for (const [attorneyId, submission] of answers) {
    if (submission !== null) {
      map.set(attorneyId, submission);
    }
  }
  return map;
}

const COUNTED_STAGES = Object.freeze([
  "under_review",
  "applicant",
  "approved",
  "suspended",
] as const satisfies readonly Exclude<QueueStageTab, "all">[]);

// Each stage tab's count (and "all", their sum), or null when the counts
// are not readable in full.
async function queueCountsOf(
  reads: StaffReads,
  excludedAttorneyId: string | null,
  name: string | null,
): Promise<QueueStageCounts | null> {
  const read = reads.queueStageCounts;
  if (read === undefined) {
    return null;
  }
  const rows = rowsOf(await attempt(() => read(excludedAttorneyId, name)));
  if (rows === null || rows.length !== COUNTED_STAGES.length) {
    return null;
  }
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const f = readExact(row, ["profile_state", "profiles"]);
    const stage = f?.get("profile_state");
    const count = f?.get("profiles");
    if (
      f === null ||
      !isOneOf(COUNTED_STAGES, stage) ||
      Object.hasOwn(counts, stage) ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return null;
    }
    counts[stage] = count;
  }
  // DEV-001 release 6 (pass 18a): the approved profiles listed nowhere (a
  // part of Approved, so not added to All).
  const unlisted = await unlistedOf(reads, name);
  if (unlisted === null) {
    return null;
  }
  return Object.freeze({
    under_review: counts.under_review,
    applicant: counts.applicant,
    approved: counts.approved,
    unlisted: unlisted.filter((row) => row.id !== excludedAttorneyId).length,
    suspended: counts.suspended,
    all:
      counts.under_review +
      counts.applicant +
      counts.approved +
      counts.suspended,
  });
}

export type EvidenceView = {
  readonly id: string;
  readonly sourceType: string;
  readonly sourceReference: string;
  // MVP-001 S3: the uploaded artifact the finding refers to, if any.
  readonly artifactId: string | null;
  readonly sourceUri: string;
  readonly method: string;
  readonly retrievedAt: string;
  readonly reviewer: "you" | "another reviewer" | "not recorded";
  readonly discrepancy: boolean;
  readonly summary: string;
};

export type RecordView = {
  readonly kind: SubjectKind;
  readonly id: string;
  // DEV-001 release 4 (pass 15a): the record's own status as recorded (a
  // practice area's authorisation status, a licence's source-observed
  // status, a discipline record's status), or null when none is recorded.
  readonly status: string | null;
  readonly jurisdictionId: string | null;
  readonly jurisdiction: string;
  readonly title: string;
  readonly details: readonly (readonly [string, string])[];
  readonly evidence: readonly EvidenceView[];
  readonly canRecordFinding: boolean;
  readonly canDecide: boolean;
  // DEV-001 release 5: a licence or insurance claim the applicant withdrew
  // after a flag (and the claim that replaced it, if any), or the claim a
  // correction replaced; null otherwise. A withdrawn claim takes no evidence.
  readonly withdrawal?: {
    readonly withdrawnAt: string;
    readonly replacementId: string | null;
  } | null;
  readonly replacesId?: string | null;
  // DEV-001 release 5, pass 16d: a corrected licence that keeps the
  // jurisdiction and number of the withdrawn licence it replaces (both read
  // in the caller's scope); false otherwise.
  readonly replacesSameNumber?: boolean;
  // DEV-001 release 5, pass 16e: a licence added as a plain new claim (not a
  // correction) with the jurisdiction and number of one of the attorney's
  // own withdrawn licences (both in the caller's scope): that withdrawn
  // licence's id (the most recently withdrawn when there are several); null
  // otherwise.
  readonly sameNumberAsId?: string | null;
};

// DEV-001 release 5: the account an application belongs to (the name it was
// registered with and its email address), for a global verifier only.
export type AccountIdentityView =
  | {
      readonly status: "ready";
      readonly name: string | null;
      readonly email: string;
    }
  | { readonly status: "unavailable" };

// DEV-001 release 4: the reported licence statuses the eligibility policy in
// force names (the qualifying list first, then every other status its lists
// name, which do not qualify a licence), for the staff finding form's choice;
// null when no policy is selected for the jurisdiction at that instant.
export type LicenceStatusChoices = {
  readonly qualifying: readonly string[];
  readonly other: readonly string[];
};

export type AssessmentView = {
  readonly jurisdictionId: string;
  readonly jurisdiction: string;
  readonly assessment: EligibilityAssessment;
  readonly canRecord: boolean;
  readonly licenceStatuses: LicenceStatusChoices | null;
  // DEV-001 release 4 (pass 15a): the discipline statuses the same policy
  // names (cleared, and disqualifying), for a discipline finding's choice;
  // null when no policy is selected.
  readonly disciplineStatuses: DisciplineStatusChoices | null;
};

export type DisciplineStatusChoices = {
  readonly cleared: readonly string[];
  readonly disqualifying: readonly string[];
};

export type EvaluationView = {
  readonly id: string;
  readonly jurisdiction: string;
  readonly context: string;
  readonly result: string;
  readonly evaluatedAt: string;
  readonly factors: readonly {
    readonly factor: string;
    readonly outcome: string;
    readonly reason: string;
  }[];
};

export type HistoryView = {
  readonly occurredAt: string;
  readonly action: string;
  readonly detail: string;
};

export type StaffReviewView =
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | {
      readonly status: "ready";
      readonly attorneyId: string;
      readonly global: boolean;
      // Present only to the global scope, which the profile policy admits.
      readonly profile: {
        readonly name: string;
        readonly headline: string;
        readonly yearsExperience: string;
        readonly stage: ProfileState;
        readonly transitions: readonly ReviewIntent[];
      } | null;
      // DEV-001 release 5: with the global scope only (else null).
      readonly account?: AccountIdentityView | null;
      readonly records: readonly RecordView[];
      readonly assessments: readonly AssessmentView[];
      readonly evaluations: readonly EvaluationView[];
      readonly history: readonly HistoryView[];
      // DEV-001 release 4 (pass 15a): from the same history (jurisdiction-
      // free access only): the latest submission and whether review staff
      // asked for more information since; null otherwise.
      readonly submission: {
        readonly submittedAt: string | null;
        readonly returned: boolean;
      } | null;
      // The instant the review was read at (its "Time waiting").
      readonly asOf: string;
      readonly disciplineJurisdictions: readonly {
        readonly value: string;
        readonly label: string;
      }[];
      readonly practiceAreas: readonly {
        readonly value: string;
        readonly label: string;
      }[];
    };

// Profile stages in which staff may record findings and decisions: never
// while the applicant is editing, and never on a removed profile.
const FINDING_STAGES: readonly ProfileState[] = Object.freeze([
  "under_review",
  "approved",
  "suspended",
]);
const DECISION_STAGES: readonly ProfileState[] = Object.freeze([
  "under_review",
  "approved",
]);

export const REVIEW_INTENTS = Object.freeze([
  "approve",
  "request_information",
  "suspend",
  // DEV-001 release 5: decline an application under review (removed, final).
  "decline",
] as const);
export type ReviewIntent = (typeof REVIEW_INTENTS)[number];

// The only profile transitions staff can make here, each from exactly one
// existing stage to exactly one existing stage.
const TRANSITIONS: Readonly<Record<ReviewIntent, ReviewTransition>> =
  Object.freeze({
    approve: Object.freeze({ from: "under_review", to: "approved" }),
    request_information: Object.freeze({
      from: "under_review",
      to: "applicant",
    }),
    suspend: Object.freeze({ from: "approved", to: "suspended" }),
    decline: Object.freeze({ from: "under_review", to: "removed" }),
  });

function intentsFrom(stage: ProfileState): readonly ReviewIntent[] {
  return Object.freeze(
    REVIEW_INTENTS.filter((intent) => TRANSITIONS[intent].from === stage),
  );
}

function shown(value: string | number | null): string {
  return value === null ? "Not stated" : String(value);
}

// DEV-001 (hosted E2E D11): an instant as the staff pages show times
// ("2026-11-29 20:36 UTC"); a date or any other value as it is.
const INSTANT_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export function instantShown(value: string | null): string {
  if (value === null) {
    return "Not stated";
  }
  if (!INSTANT_TEXT.test(value) || Number.isNaN(Date.parse(value))) {
    return value;
  }
  return `${new Date(value).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

// DEV-001 (hosted E2E D11): a period with either end possibly unstated,
// never "Not stated to Not stated".
export function periodShown(from: string | null, until: string | null): string {
  if (from === null && until === null) {
    return "Not stated";
  }
  if (until === null) {
    return `From ${instantShown(from)}`;
  }
  if (from === null) {
    return `Until ${instantShown(until)}`;
  }
  return `${instantShown(from)} to ${instantShown(until)}`;
}

// DEV-001 release 4 (pass 15a): an amount in minor units in its currency
// ("$1,000,000.00"), as stated when no currency is.
function amountShown(minor: number | null, currency: string | null): string {
  if (minor === null) {
    return "Not stated";
  }
  if (currency === null || !/^[A-Z]{3}$/.test(currency)) {
    return `${minor} (minor units, no currency stated)`;
  }
  try {
    const format = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(minor / 10 ** digits);
  } catch {
    return `${minor} (minor units, ${currency})`;
  }
}

// DEV-001 release 4 (pass 15a): an authorisation's status in plain words.
export const AUTHORISATION_STATUS_WORDS: Readonly<Record<string, string>> =
  Object.freeze({
    requested: "Requested",
    authorised: "Authorised",
    refused: "Not authorised",
    withdrawn: "Withdrawn",
    suspended: "Suspended",
    revoked: "Revoked",
  });

// DEV-001 release 4 (pass 15a): a profile stage in plain words, for the
// history's details.
const STAGE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  applicant: "With the applicant",
  under_review: "Under review",
  approved: "Approved",
  suspended: "Suspended",
  removed: "Removed",
});

function recordDetails(
  kind: SubjectKind,
  record: AnyRecord,
  areaNames: ReadonlyMap<string, string>,
) {
  switch (kind) {
    case "license": {
      const r = record as LicenseRecord;
      return {
        title: `License ${r.licenseNumber}`,
        details: [
          ["License type", shown(r.licenseType)],
          ["Effective from", shown(r.effectiveFrom)],
          ["Effective until", shown(r.effectiveUntil)],
          // DEV-001 release 6 pass 18f (RECONCILE 14-4): plain wording.
          ["Status at the source", r.reportedStatus ?? "Not checked yet"],
        ] as const,
      };
    }
    case "insurance": {
      const r = record as InsuranceRecord;
      // DEV-001 release 4 (pass 15a): limits as amounts in their currency,
      // never as minor units.
      return {
        title: `Insurance with ${shown(r.carrierName)}`,
        details: [
          ["Policy reference", shown(r.policyReference)],
          ["Coverage type", shown(r.coverageType)],
          [
            "Per-claim limit",
            amountShown(r.perOccurrenceLimitMinor, r.currencyCode),
          ],
          [
            "Aggregate limit",
            amountShown(r.aggregateLimitMinor, r.currencyCode),
          ],
          ["Coverage", periodShown(r.coverageFrom, r.coverageUntil)],
        ] as const,
      };
    }
    case "discipline": {
      const r = record as DisciplineRecord;
      return {
        title: `Discipline record ${shown(r.externalReference)}`,
        details: [
          ["Finding type", shown(r.findingType)],
          ["Opened", shown(r.openedAt)],
          ["Resolved", shown(r.resolvedAt)],
          ["Status", shown(r.status)],
        ] as const,
      };
    }
    default: {
      const r = record as PracticeAuthorisationRecord;
      return {
        title: `Practice area: ${areaNames.get(r.practiceAreaId) ?? "Unavailable"}`,
        details: [
          ["Status", AUTHORISATION_STATUS_WORDS[r.status] ?? "Recorded"],
          ["Requested", instantShown(r.requestedAt)],
          ["Decided", instantShown(r.decidedAt)],
          ["Effective", periodShown(r.effectiveFrom, r.effectiveUntil)],
        ] as const,
      };
    }
  }
}

// DEV-001 release 4 (pass 15a): a record's own recorded status.
function recordStatusOf(kind: SubjectKind, record: AnyRecord): string | null {
  switch (kind) {
    case "license":
      return (record as LicenseRecord).reportedStatus;
    case "discipline":
      return (record as DisciplineRecord).status;
    case "practice_area_authorisation":
      return (record as PracticeAuthorisationRecord).status;
    default:
      return null;
  }
}

// The privileged facts of one attorney in one jurisdiction, read for a
// server-side assessment only, and the assessment at asOfMs.
async function assessmentOf(
  provisioning: StaffProvisioning,
  attorneyId: string,
  jurisdictionId: string,
  practiceAreaId: string | null,
  asOfMs: number,
  environment: EnvironmentBinding,
): Promise<EligibilityAssessment> {
  return (
    await assessedWithPolicy(
      provisioning,
      attorneyId,
      jurisdictionId,
      practiceAreaId,
      asOfMs,
      environment,
    )
  ).assessment;
}

// DEV-001 release 4: the same assessment and, from the same policy reads,
// the licence statuses the selected policy names (the pure selection the
// assessment itself makes, at the same instant and environment).
async function assessedWithPolicy(
  provisioning: StaffProvisioning,
  attorneyId: string,
  jurisdictionId: string,
  practiceAreaId: string | null,
  asOfMs: number,
  environment: EnvironmentBinding,
): Promise<{
  readonly assessment: EligibilityAssessment;
  readonly licenceStatuses: LicenceStatusChoices | null;
  readonly disciplineStatuses: DisciplineStatusChoices | null;
}> {
  const profileRows = rowsOf(
    await attempt(() => provisioning.attorneyProfileOf(attorneyId)),
  );
  const profile =
    profileRows?.length === 1 ? readProfile(profileRows[0]) : null;
  let accountState: unknown = undefined;
  if (profile !== null) {
    const accountRows = rowsOf(
      await attempt(() => provisioning.accountStateOf(profile.userId)),
    );
    const account =
      accountRows?.length === 1
        ? readExact(accountRows[0], ["id", "account_state"])
        : null;
    accountState =
      account?.get("id") === profile.userId
        ? account.get("account_state")
        : undefined;
  }
  const [licenses, insurance, discipline, authorisations, versions] =
    await Promise.all([
      attempt(() => provisioning.licensesIn(attorneyId, jurisdictionId)),
      attempt(() => provisioning.insuranceIn(attorneyId, jurisdictionId)),
      attempt(() => provisioning.disciplineIn(attorneyId, jurisdictionId)),
      attempt(() => provisioning.authorisationsIn(attorneyId, jurisdictionId)),
      attempt(() =>
        provisioning.policyVersionsFor(ELIGIBILITY_POLICY_TYPE, jurisdictionId),
      ),
    ]);
  const lists = {
    license: rowsOf(licenses),
    insurance: rowsOf(insurance),
    discipline: rowsOf(discipline),
    practice_area_authorisation: rowsOf(authorisations),
  };
  const subjects: unknown[] = [];
  let subjectsReadable = true;
  for (const kind of SUBJECT_KINDS) {
    const ids = (lists[kind] ?? [])
      .map((row) => READERS[kind](row)?.id)
      .filter(isUuid);
    if (ids.length === 0) {
      continue;
    }
    const rows = rowsOf(
      await attempt(() => provisioning.evidenceSubjectsOf(kind, ids)),
    );
    if (rows === null) {
      subjectsReadable = false;
      break;
    }
    subjects.push(...rows);
  }
  const evidenceIds = [
    ...new Set(
      subjects
        .map((row) => readEvidenceSubject(row)?.evidenceId)
        .filter(isUuid),
    ),
  ];
  const evidence =
    evidenceIds.length === 0
      ? []
      : rowsOf(await attempt(() => provisioning.evidenceOf(evidenceIds)));
  const versionRows = rowsOf(versions);
  const versionIds = (versionRows ?? [])
    .map((row) => readExact(row, POLICY_VERSION_COLUMNS.split(", "))?.get("id"))
    .filter(isUuid);
  const authorities =
    versionRows === null
      ? null
      : versionIds.length === 0
        ? []
        : rowsOf(
            await attempt(() =>
              provisioning.authorityReferencesFor(versionIds),
            ),
          );
  const assessment = assessEligibility(
    {
      attorneyId,
      jurisdictionId,
      practiceAreaId,
      accountState,
      profile: profileRows?.length === 1 ? profileRows[0] : null,
      licenses: lists.license,
      insurance: lists.insurance,
      discipline: lists.discipline,
      authorisations: lists.practice_area_authorisation,
      evidence: subjectsReadable ? evidence : null,
      subjects: subjectsReadable ? subjects : null,
      policyVersions: versionRows,
      authorityReferences: authorities,
      environment,
    },
    asOfMs,
  );
  const selection = selectEligibilityPolicy(
    jurisdictionId,
    asOfMs,
    versionRows,
    authorities,
    environment,
  );
  if (selection.status !== "selected") {
    return { assessment, licenceStatuses: null, disciplineStatuses: null };
  }
  const qualifying = [...selection.policy.license.qualifyingReportedStatuses];
  const other = [
    ...new Set([
      ...selection.policy.discipline.disqualifyingStatuses,
      ...selection.policy.discipline.clearedStatuses,
    ]),
  ].filter((status) => !qualifying.includes(status));
  return {
    assessment,
    licenceStatuses: Object.freeze({
      qualifying: Object.freeze(qualifying),
      other: Object.freeze(other),
    }),
    disciplineStatuses: Object.freeze({
      cleared: Object.freeze([...selection.policy.discipline.clearedStatuses]),
      disqualifying: Object.freeze([
        ...selection.policy.discipline.disqualifyingStatuses,
      ]),
    }),
  };
}

// The privileged profile of an attorney, read for gating a change only.
async function gatingProfileOf(
  provisioning: StaffProvisioning,
  attorneyId: string,
): Promise<ProfileRecord | null> {
  const rows = rowsOf(
    await attempt(() => provisioning.attorneyProfileOf(attorneyId)),
  );
  const profile = rows?.length === 1 ? readProfile(rows[0]) : null;
  return profile?.id === attorneyId ? profile : null;
}

// Each audit row is written in the same transaction as the change it
// records, so every label names a change that happened.
// DEV-001 release 6 pass 18f (RECONCILE 14-2): each event says what it
// changed: the labels name the change, a profile-details revision names the
// fields whose values differ between the event's before and after snapshots,
// and an action without a label of its own is named from its code rather
// than as an unnamed "recorded change".
const HISTORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  [AUDIT_ACTIONS.applicationSubmitted]: "Application submitted for review",
  [AUDIT_ACTIONS.profileStateChanged]: "Profile stage changed by review staff",
  [AUDIT_ACTIONS.informationRequested]: "Additional information requested",
  [AUDIT_ACTIONS.profileDetailsRevised]: "Applicant edited their profile",
  [AUDIT_ACTIONS.claimRecorded]: "Applicant added a licence or insurance claim",
  [AUDIT_ACTIONS.claimRevised]:
    "Applicant corrected a licence or insurance claim",
  [AUDIT_ACTIONS.eligibilityRecorded]: "Eligibility determination recorded",
  [AUDIT_ACTIONS.evidenceRecorded]: "Verification evidence recorded",
  [AUDIT_ACTIONS.practiceAreaDecided]: "Practice-area decision recorded",
  [AUDIT_ACTIONS.practiceAreaRequestChanged]: "Practice-area request changed",
});

// The profile fields a details revision records, in words.
const PROFILE_FIELD_WORDS: readonly (readonly [string, string])[] = [
  ["display_name", "name"],
  ["headline", "headline"],
  ["bio", "biography"],
  ["years_experience", "years of experience"],
];

// An action code in words, for an action with no label of its own.
function actionWords(code: string): string {
  const words = code.replace(/[._]+/g, " ").trim();
  return words === ""
    ? "Change recorded"
    : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

// The fields of a details revision whose values differ, in words, or null
// when the snapshots don't say.
function changedFieldsOf(before: unknown, after: unknown): string | null {
  if (
    before === null ||
    after === null ||
    typeof before !== "object" ||
    typeof after !== "object" ||
    Array.isArray(before) ||
    Array.isArray(after)
  ) {
    return null;
  }
  const own = (value: object, key: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor
      ? JSON.stringify(descriptor.value ?? null)
      : undefined;
  };
  const changed = PROFILE_FIELD_WORDS.filter(([key]) => {
    const a = own(before, key);
    const b = own(after, key);
    return a !== undefined && b !== undefined && a !== b;
  }).map(([, words]) => words);
  if (changed.length === 0) {
    return null;
  }
  return changed.length === 1
    ? `Changed: ${changed[0]}`
    : `Changed: ${changed.slice(0, -1).join(", ")} and ${changed.at(-1)}`;
}

// One own string field of a snapshot object, or undefined.
function snapshotText(snapshot: unknown, key: string): string | undefined {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
  const value =
    descriptor !== undefined && "value" in descriptor
      ? descriptor.value
      : undefined;
  return typeof value === "string" ? value : undefined;
}

// The profile's audit history, newest first. Every row is a committed
// change, recorded by the database together with it.
function historyOf(rows: readonly unknown[]): readonly HistoryView[] | null {
  const views: { at: number; view: HistoryView }[] = [];
  for (const row of rows) {
    const f = readHistoryRow(row);
    const at = f?.get("occurred_at");
    const action = f?.get("action_code");
    if (
      f === null ||
      typeof at !== "string" ||
      typeof action !== "string" ||
      Number.isNaN(Date.parse(at))
    ) {
      return null;
    }
    const after = f.get("after_snapshot");
    const state = snapshotText(after, "profile_state");
    const message = snapshotText(after, "message_to_applicant");
    // DEV-001 release 5: a stage change to removed carrying a message to the
    // applicant is a declined application (staff_change_profile_stage).
    const declined =
      action === AUDIT_ACTIONS.profileStateChanged &&
      state === "removed" &&
      typeof message === "string";
    const changed =
      action === AUDIT_ACTIONS.profileDetailsRevised
        ? changedFieldsOf(f.get("before_snapshot") ?? null, after)
        : null;
    const detail = [
      typeof state === "string"
        ? `Stage: ${STAGE_WORDS[state] ?? "Recorded"}`
        : "",
      changed ?? "",
      typeof message === "string" ? `Message: ${message}` : "",
    ];
    views.push({
      at: Date.parse(at),
      view: Object.freeze({
        occurredAt: at,
        action: declined
          ? "Application declined by review staff"
          : (HISTORY_LABELS[action] ?? actionWords(action)),
        detail: detail.filter((part) => part !== "").join(". "),
      }),
    });
  }
  return Object.freeze(
    views.sort((a, b) => b.at - a.at).map((entry) => entry.view),
  );
}

function evaluationViewOf(
  evaluation: NonNullable<ReturnType<typeof readEvaluation>>,
  jurisdictions: ReadonlyMap<string, string>,
  areas: ReadonlyMap<string, string>,
): EvaluationView {
  const factors = Array.isArray(evaluation.factorResults)
    ? evaluation.factorResults.flatMap((entry: unknown) => {
        const f = readExact(entry, ["factor", "outcome", "reason", "records"]);
        const name = f?.get("factor");
        const outcome = f?.get("outcome");
        const reason = f?.get("reason");
        return typeof name === "string" &&
          typeof outcome === "string" &&
          typeof reason === "string"
          ? [Object.freeze({ factor: name, outcome, reason })]
          : [];
      })
    : [];
  return Object.freeze({
    id: evaluation.id,
    jurisdiction: jurisdictions.get(evaluation.jurisdictionId) ?? "Unavailable",
    context:
      evaluation.contextType === "practice_area" &&
      evaluation.contextId !== null
        ? `Practice area: ${areas.get(evaluation.contextId) ?? "Unavailable"}`
        : "Jurisdiction",
    result: evaluation.result,
    evaluatedAt: evaluation.evaluatedAt,
    factors: Object.freeze(factors),
  });
}

// DEV-001 release 5: the one row of staff_attorney_account_identity, read
// strictly: the name the account registered with (its first and last name,
// else its display name) and its email address.
export const ACCOUNT_IDENTITY_COLUMNS = Object.freeze([
  "attorney_id",
  "user_id",
  "display_name",
  "first_name",
  "last_name",
  "email",
]);

const ACCOUNT_UNAVAILABLE: AccountIdentityView = Object.freeze({
  status: "unavailable",
});

export function accountIdentityOf(
  result: unknown,
  attorneyId: string,
): AccountIdentityView {
  const rows = rowsOf(result);
  if (rows === null || rows.length !== 1) {
    return ACCOUNT_UNAVAILABLE;
  }
  const f = readExact(rows[0], ACCOUNT_IDENTITY_COLUMNS);
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  const email = f?.get("email");
  if (
    f === null ||
    f.get("attorney_id") !== attorneyId ||
    !isUuid(f.get("user_id")) ||
    typeof email !== "string" ||
    email.trim() === "" ||
    ![f.get("display_name"), f.get("first_name"), f.get("last_name")].every(
      (value) => value === null || typeof value === "string",
    )
  ) {
    return ACCOUNT_UNAVAILABLE;
  }
  const first = text(f.get("first_name"));
  const last = text(f.get("last_name"));
  return Object.freeze({
    status: "ready",
    name:
      first !== null && last !== null
        ? `${first} ${last}`
        : text(f.get("display_name")),
    email: email.trim(),
  });
}

// Resolves one attorney's review for the current request. It reads only
// what the caller's own session may read, computes current assessments for
// the jurisdictions in scope without persisting them, and never throws.
export async function resolveStaffReview(
  sources: StaffSources,
  attorneyIdParam: unknown,
): Promise<StaffReviewView> {
  try {
    const reads = await portFrom(sources.reads);
    const provisioning = await portFrom(sources.provisioning);
    // Without the trusted write boundary no review form could be recorded,
    // so the review is not offered at all.
    const writes = await portFrom(sources.writes);
    if (reads === null || provisioning === null || writes === null) {
      return UNAVAILABLE;
    }
    const staff = await staffContextOf(sources, reads);
    if (!("userId" in staff)) {
      return staff;
    }
    if (!isUuid(attorneyIdParam)) {
      return DENIED;
    }
    const attorneyId = attorneyIdParam;
    if (attorneyId === staff.ownAttorneyId) {
      return DENIED;
    }
    const jurisdictions = await jurisdictionsOf(provisioning);
    if (jurisdictions === null) {
      return UNAVAILABLE;
    }
    const scope = await scopeOf(
      reads,
      jurisdictions.map((j) => j.id),
    );
    if (scope === null) {
      return UNAVAILABLE;
    }
    if (!scope.global && scope.jurisdictions.size === 0) {
      return DENIED;
    }
    const [
      profileRows,
      licenseRows,
      insuranceRows,
      disciplineRows,
      authorisationRows,
      evaluationRows,
      areaRows,
    ] = await Promise.all([
      scope.global
        ? attempt(() => reads.attorneyProfileById(attorneyId))
        : Promise.resolve(Object.freeze({ kind: "rows", rows: [] })),
      attempt(() => reads.licensesOf(attorneyId)),
      attempt(() => reads.insuranceOf(attorneyId)),
      attempt(() => reads.disciplineOf(attorneyId)),
      attempt(() => reads.authorisationsOf(attorneyId)),
      attempt(() => reads.evaluationsOf(attorneyId)),
      attempt(() => reads.practiceAreas()),
    ]);
    const profiles = listOf(profileRows, readProfile);
    const byKind = {
      license: listOf(licenseRows, readLicense),
      insurance: listOf(insuranceRows, readInsurance),
      discipline: listOf(disciplineRows, readDiscipline),
      practice_area_authorisation: listOf(
        authorisationRows,
        readPracticeAuthorisation,
      ),
    };
    const evaluations = listOf(evaluationRows, readEvaluation);
    const areas = listOf(areaRows, readPracticeArea);
    if (
      profiles === null ||
      profiles.length > 1 ||
      SUBJECT_KINDS.some((kind) => byKind[kind] === null) ||
      evaluations === null ||
      areas === null
    ) {
      return UNAVAILABLE;
    }
    const profile = profiles.length === 1 ? profiles[0] : null;
    if (profile !== null && profile.id !== attorneyId) {
      return UNAVAILABLE;
    }
    const inScope = (jurisdictionId: string | null) =>
      scope.global ||
      (jurisdictionId !== null && scope.jurisdictions.has(jurisdictionId));
    const visible = SUBJECT_KINDS.flatMap((kind) =>
      (byKind[kind] ?? [])
        .filter(
          (record) =>
            record.attorneyId === attorneyId && inScope(record.jurisdictionId),
        )
        .map((record) => ({ kind, record })),
    );
    // Nothing readable for this attorney in the caller's scope looks exactly
    // like an attorney that does not exist.
    if (profile === null && visible.length === 0) {
      return DENIED;
    }
    const gating = await gatingProfileOf(provisioning, attorneyId);
    if (gating === null) {
      return UNAVAILABLE;
    }
    const jurisdictionNames = new Map(
      jurisdictions.map((j) => [j.id, j.label]),
    );
    const areaNames = new Map(areas.map((a) => [a.id, a.name]));
    const evidenceByRecord = new Map<string, EvidenceRecord[]>();
    for (const kind of SUBJECT_KINDS) {
      const ids = visible
        .filter((v) => v.kind === kind)
        .map((v) => v.record.id);
      if (ids.length === 0) {
        continue;
      }
      const subjects = listOf(
        await attempt(() => reads.evidenceSubjectsFor(kind, ids)),
        readEvidenceSubject,
      );
      if (subjects === null) {
        return UNAVAILABLE;
      }
      const evidenceIds = [...new Set(subjects.map((s) => s.evidenceId))];
      const evidence =
        evidenceIds.length === 0
          ? []
          : listOf(
              await attempt(() => reads.evidenceByIds(evidenceIds)),
              readEvidence,
            );
      if (evidence === null) {
        return UNAVAILABLE;
      }
      const byId = new Map(evidence.map((e) => [e.id, e]));
      for (const subject of subjects) {
        const entry = byId.get(subject.evidenceId);
        if (
          entry === undefined ||
          subject.kind !== kind ||
          !ids.includes(subject.subjectId)
        ) {
          continue;
        }
        evidenceByRecord.set(subject.subjectId, [
          ...(evidenceByRecord.get(subject.subjectId) ?? []),
          entry,
        ]);
      }
    }
    const findingsOpen = FINDING_STAGES.includes(gating.state);
    const decisionsOpen = DECISION_STAGES.includes(gating.state);
    // DEV-001 release 5: the claims the applicant withdrew after a flag,
    // under the withdrawals' own row policy (the claim's jurisdiction).
    const withdrawals =
      reads.claimWithdrawalsOf === undefined
        ? []
        : listOf(
            await attempt(() => reads.claimWithdrawalsOf!(attorneyId)),
            readClaimWithdrawal,
          );
    if (withdrawals === null) {
      return UNAVAILABLE;
    }
    const withdrawalOf = (recordId: string) =>
      withdrawals.find(
        (entry) =>
          entry.attorneyId === attorneyId && entry.recordId === recordId,
      ) ?? null;
    const replacedBy = (recordId: string) =>
      withdrawals.find(
        (entry) =>
          entry.attorneyId === attorneyId && entry.replacementId === recordId,
      )?.recordId ?? null;
    // DEV-001 release 5, pass 16d: whether a corrected licence keeps the
    // jurisdiction and number of the withdrawn licence it replaces (both in
    // the caller's scope).
    const keepsNumberOf = (record: AnyRecord, replacedId: string | null) => {
      const replaced =
        replacedId === null
          ? undefined
          : visible.find(
              (v) => v.kind === "license" && v.record.id === replacedId,
            );
      return (
        replaced !== undefined &&
        replaced.record.jurisdictionId === record.jurisdictionId &&
        (replaced.record as LicenseRecord).licenseNumber ===
          (record as LicenseRecord).licenseNumber
      );
    };
    // DEV-001 release 5, pass 16e: the attorney's own withdrawn licence with
    // the same jurisdiction and number as a licence added as a plain new
    // claim (not a correction, and not itself withdrawn), both in the
    // caller's scope; the most recently withdrawn when there are several.
    const sameNumberAsOf = (record: AnyRecord): string | null => {
      if (withdrawalOf(record.id) !== null || replacedBy(record.id) !== null) {
        return null;
      }
      const number = (record as LicenseRecord).licenseNumber;
      const matches = visible
        .filter(
          (v) =>
            v.kind === "license" &&
            v.record.id !== record.id &&
            v.record.jurisdictionId === record.jurisdictionId &&
            (v.record as LicenseRecord).licenseNumber === number &&
            withdrawalOf(v.record.id) !== null,
        )
        .map((v) => ({
          id: v.record.id,
          at: Date.parse(withdrawalOf(v.record.id)?.withdrawnAt ?? ""),
        }))
        .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
      return matches[0]?.id ?? null;
    };
    const records: RecordView[] = visible.map(({ kind, record }) => {
      const { title, details } = recordDetails(kind, record, areaNames);
      const withdrawal =
        kind === "license" || kind === "insurance"
          ? withdrawalOf(record.id)
          : null;
      const evidence = [...(evidenceByRecord.get(record.id) ?? [])].sort(
        (a, b) => Date.parse(b.retrievedAt) - Date.parse(a.retrievedAt),
      );
      return Object.freeze({
        kind,
        id: record.id,
        status: recordStatusOf(kind, record),
        jurisdictionId: record.jurisdictionId,
        jurisdiction:
          record.jurisdictionId === null
            ? "No jurisdiction stated"
            : (jurisdictionNames.get(record.jurisdictionId) ?? "Unavailable"),
        title,
        details: Object.freeze(
          details.map((pair) => Object.freeze([pair[0], pair[1]] as const)),
        ),
        evidence: Object.freeze(
          evidence.map((e) =>
            Object.freeze({
              id: e.id,
              sourceType: e.sourceType ?? "Not recorded",
              sourceReference: e.sourceReference ?? "Not recorded",
              artifactId:
                e.sourceType === UPLOADED_ARTIFACT && isUuid(e.sourceReference)
                  ? e.sourceReference
                  : null,
              sourceUri: e.sourceUri ?? "",
              method: e.method ?? "Not recorded",
              retrievedAt: e.retrievedAt,
              reviewer:
                e.retrievedByUserId === null
                  ? "not recorded"
                  : e.retrievedByUserId === staff.userId
                    ? "you"
                    : "another reviewer",
              discrepancy: e.discrepancy,
              summary: e.summary ?? "",
            } satisfies EvidenceView),
          ),
        ),
        canRecordFinding: findingsOpen && withdrawal === null,
        canDecide:
          kind === "practice_area_authorisation" &&
          decisionsOpen &&
          (record as PracticeAuthorisationRecord).status === "requested",
        withdrawal:
          withdrawal === null
            ? null
            : Object.freeze({
                withdrawnAt: withdrawal.withdrawnAt,
                replacementId: withdrawal.replacementId,
              }),
        replacesId:
          kind === "license" || kind === "insurance"
            ? replacedBy(record.id)
            : null,
        replacesSameNumber:
          kind === "license" && keepsNumberOf(record, replacedBy(record.id)),
        sameNumberAsId: kind === "license" ? sameNumberAsOf(record) : null,
      } satisfies RecordView);
    });
    const assessedJurisdictions = [
      ...new Set(
        visible
          .map((v) => v.record.jurisdictionId)
          .filter((id): id is string => id !== null && inScope(id)),
      ),
    ];
    const asOfMs = sources.clock();
    const environment = bindEnvironment(
      rowsOf(await attempt(() => reads.environmentIdentity())),
      sources.environment(),
    );
    const assessments: AssessmentView[] = [];
    for (const jurisdictionId of assessedJurisdictions) {
      const assessed = await assessedWithPolicy(
        provisioning,
        attorneyId,
        jurisdictionId,
        null,
        asOfMs,
        environment,
      );
      assessments.push(
        Object.freeze({
          jurisdictionId,
          jurisdiction: jurisdictionNames.get(jurisdictionId) ?? "Unavailable",
          assessment: assessed.assessment,
          canRecord: environment !== "unrecorded" && environment !== "mismatch",
          licenceStatuses: assessed.licenceStatuses,
          disciplineStatuses: assessed.disciplineStatuses,
        }),
      );
    }
    let history: readonly HistoryView[] = Object.freeze([]);
    let submission: Submission | null = null;
    // DEV-001 release 5: the account the application belongs to, with the
    // global scope only; a read that fails says so on its own line.
    let account: AccountIdentityView | null = null;
    if (scope.global && reads.accountIdentityOf !== undefined) {
      account = accountIdentityOf(
        await attempt(() => reads.accountIdentityOf!(attorneyId)),
        attorneyId,
      );
    }
    if (scope.global) {
      const rows = rowsOf(
        await attempt(() => provisioning.profileHistoryOf(attorneyId)),
      );
      const read = rows === null ? null : historyOf(rows);
      if (rows === null || read === null) {
        return UNAVAILABLE;
      }
      history = read;
      submission = submissionOf(rows);
    }
    return Object.freeze({
      status: "ready",
      attorneyId,
      global: scope.global,
      profile:
        profile === null
          ? null
          : Object.freeze({
              name: profile.displayName?.trim() || "Name not provided",
              headline: profile.headline ?? "",
              yearsExperience: shown(profile.yearsExperience),
              stage: profile.state,
              transitions: intentsFrom(profile.state),
            }),
      account,
      records: Object.freeze(records),
      assessments: Object.freeze(assessments),
      evaluations: Object.freeze(
        evaluations
          .filter(
            (e) => e.attorneyId === attorneyId && inScope(e.jurisdictionId),
          )
          .sort((a, b) => Date.parse(b.evaluatedAt) - Date.parse(a.evaluatedAt))
          .map((e) => evaluationViewOf(e, jurisdictionNames, areaNames)),
      ),
      history,
      submission,
      asOf: new Date(asOfMs).toISOString(),
      disciplineJurisdictions: Object.freeze(
        jurisdictions
          .filter((j) => inScope(j.id))
          .map((j) => Object.freeze({ value: j.id, label: j.label })),
      ),
      practiceAreas: Object.freeze(
        areas.map((a) => Object.freeze({ value: a.id, label: a.name })),
      ),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export type FieldErrors = Readonly<Record<string, readonly string[]>>;

// "recorded": a fresh read shows the change and its audit row was written.
// "locked": the profile stage or record state does not allow it now.
// "not-saved": nothing changed (a concurrent change won). "unconfirmed": a
// write was attempted but could not be shown complete; nothing is claimed.
// "step-up-required" (MVP-001 S2): the session is not stepped up, so
// nothing was sent.
export type StaffActionState =
  | { readonly status: "idle" }
  | { readonly status: "recorded" }
  | { readonly status: "invalid"; readonly fieldErrors: FieldErrors }
  | { readonly status: "locked" }
  | { readonly status: "not-saved" }
  | { readonly status: "unconfirmed" }
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | StepUpRequired;

export const INITIAL_STAFF_STATE: StaffActionState = Object.freeze({
  status: "idle",
});

const RECORDED = Object.freeze({ status: "recorded" } as const);
const LOCKED = Object.freeze({ status: "locked" } as const);
const NOT_SAVED = Object.freeze({ status: "not-saved" } as const);
const UNCONFIRMED = Object.freeze({ status: "unconfirmed" } as const);

function invalid(errors: Record<string, string[]>): StaffActionState {
  const copy: Record<string, readonly string[]> = {};
  for (const [field, messages] of Object.entries(errors)) {
    copy[field] = Object.freeze([...messages]);
  }
  return Object.freeze({ status: "invalid", fieldErrors: Object.freeze(copy) });
}

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length === 0) {
    return "";
  }
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

type Collected = { readonly errors: Record<string, string[]> };

function fail(collected: Collected, field: string, message: string): null {
  (collected.errors[field] ??= []).push(message);
  return null;
}

function requiredText(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  max: number,
): string | null {
  const raw = single(formData, field);
  const value = raw === null ? null : textField(raw, max);
  if (value === null) {
    return fail(
      collected,
      field,
      `${label} must be ${max} characters or fewer.`,
    );
  }
  return value === ""
    ? fail(collected, field, `Enter ${label.toLowerCase()}.`)
    : value;
}

function optionalText(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  max: number,
): string | null | undefined {
  const raw = single(formData, field);
  const value = raw === null ? null : textField(raw, max);
  if (value === null) {
    fail(collected, field, `${label} must be ${max} characters or fewer.`);
    return undefined;
  }
  return value === "" ? null : value;
}

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

// A YYYY-MM-DDTHH:MM value, read as UTC, as epoch milliseconds, or null.
function dateTimeOf(raw: string): number | null {
  const match = DATE_TIME.exec(raw.trim());
  if (match === null) {
    return null;
  }
  const ms = Date.parse(`${match[1]}T${match[2]}:${match[3]}:00Z`);
  return Number.isNaN(ms) ||
    new Date(ms).toISOString().slice(0, 16) !==
      `${match[1]}T${match[2]}:${match[3]}`
    ? null
    : ms;
}

function requiredInstant(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
  notAfterMs: number,
): number | null {
  const raw = single(formData, field);
  const ms = raw === null ? null : dateTimeOf(raw);
  if (ms === null) {
    return fail(collected, field, `${label} must be a date and time (UTC).`);
  }
  if (ms > notAfterMs) {
    return fail(collected, field, `${label} cannot be in the future.`);
  }
  return ms;
}

function optionalDay(
  collected: Collected,
  formData: FormData,
  field: string,
  label: string,
): string | null | undefined {
  const raw = single(formData, field);
  if (raw === "") {
    return null;
  }
  const value = raw?.trim() ?? "";
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    fail(collected, field, `${label} must be a real date.`);
    return undefined;
  }
  return value;
}

// MVP-001 S3: the source type of a finding whose source is a document the
// reviewer uploaded; its source reference is that document's resource id.
// It is never typed by a reviewer.
export const UPLOADED_ARTIFACT = "uploaded_artifact";

const ATTACHED_SOURCE =
  "Leave this empty when you attach the source document; the document is the source.";

// The source type and reference a reviewer typed: both required, the
// uploaded-document type reserved; or, when a document is attached, both
// left empty (the database fills them from the document).
function sourceFieldsOf(
  collected: Collected,
  formData: FormData,
  artifactAttached: boolean,
): { readonly type: string; readonly reference: string } | null {
  if (artifactAttached) {
    for (const field of ["source_type", "source_reference"]) {
      if (single(formData, field) !== "") {
        fail(collected, field, ATTACHED_SOURCE);
      }
    }
    return { type: UPLOADED_ARTIFACT, reference: "" };
  }
  const type = requiredText(
    collected,
    formData,
    "source_type",
    "Source type",
    80,
  );
  const reference = requiredText(
    collected,
    formData,
    "source_reference",
    "Source reference",
    200,
  );
  if (type === UPLOADED_ARTIFACT) {
    return fail(
      collected,
      "source_type",
      "Attach the document instead of naming this source type.",
    );
  }
  return type === null || reference === null ? null : { type, reference };
}

// The source-grounded evidence a reviewer submits: what source, which
// record at that source, when it was retrieved, how, what it showed, and
// whether it contradicts the claim.
function evidenceFieldsOf(
  collected: Collected,
  formData: FormData,
  nowMs: number,
  artifactAttached = false,
): EvidenceFields | null {
  const source = sourceFieldsOf(collected, formData, artifactAttached);
  const sourceUri = optionalText(
    collected,
    formData,
    "source_uri",
    "Source address",
    500,
  );
  if (typeof sourceUri === "string" && !/^https:\/\/[^\s]+$/.test(sourceUri)) {
    fail(collected, "source_uri", "Source address must be an https address.");
  }
  const retrieved = requiredInstant(
    collected,
    formData,
    "retrieved_at",
    "Retrieved at",
    nowMs,
  );
  const method = requiredText(
    collected,
    formData,
    "verification_method",
    "Method",
    80,
  );
  const summary = requiredText(
    collected,
    formData,
    "evidence_summary",
    "Finding summary",
    2000,
  );
  const digest = optionalText(
    collected,
    formData,
    "evidence_digest",
    "Document digest",
    128,
  );
  const outcome = single(formData, "outcome");
  if (outcome !== "consistent" && outcome !== "discrepancy") {
    fail(collected, "outcome", "Choose whether the source matches the claim.");
  }
  if (
    source === null ||
    sourceUri === undefined ||
    retrieved === null ||
    method === null ||
    summary === null ||
    digest === undefined ||
    (outcome !== "consistent" && outcome !== "discrepancy")
  ) {
    return null;
  }
  return {
    source_type: source.type,
    source_uri: sourceUri,
    source_reference: source.reference,
    retrieved_at: new Date(retrieved).toISOString(),
    evidence_summary: summary,
    evidence_digest: digest,
    verification_method: method,
    discrepancy_flag: outcome === "discrepancy",
  };
}

type Authorized = {
  readonly staff: StaffContext;
  readonly reads: StaffReads;
  readonly provisioning: StaffProvisioning;
  readonly writes: StaffWrites;
};

async function authorizedStaffOf(
  sources: StaffSources,
): Promise<Authorized | Refusal> {
  const reads = await portFrom(sources.reads);
  if (reads === null) {
    return UNAVAILABLE;
  }
  const staff = await staffContextOf(sources, reads);
  if (!("userId" in staff)) {
    return staff;
  }
  const provisioning = await portFrom(sources.provisioning);
  const writes = await portFrom(sources.writes);
  if (provisioning === null || writes === null) {
    return UNAVAILABLE;
  }
  return { staff, reads, provisioning, writes };
}

// One record the caller's own session can read, by kind and id, or null.
async function visibleRecordOf(
  reads: StaffReads,
  kind: SubjectKind,
  recordId: string,
): Promise<AnyRecord | null | undefined> {
  const rows = rowsOf(await attempt(() => reads.recordById(kind, recordId)));
  if (rows === null || rows.length > 1) {
    return undefined;
  }
  if (rows.length === 0) {
    return null;
  }
  const record = READERS[kind](rows[0]);
  return record === null || record.id !== recordId ? undefined : record;
}

// The scope check for one record's jurisdiction, then the gating profile.
async function checkedRecordOf(
  authorized: Authorized,
  kind: SubjectKind,
  recordId: string,
  stages: readonly ProfileState[],
): Promise<
  | { readonly record: AnyRecord; readonly profile: ProfileRecord }
  | StaffActionState
> {
  const { staff, reads, provisioning } = authorized;
  const record = await visibleRecordOf(reads, kind, recordId);
  if (record === undefined) {
    return UNAVAILABLE;
  }
  if (record === null || record.attorneyId === staff.ownAttorneyId) {
    return DENIED;
  }
  const granted = await holds(reads, record.jurisdictionId);
  if (granted === null) {
    return UNAVAILABLE;
  }
  if (!granted) {
    return DENIED;
  }
  const profile = await gatingProfileOf(provisioning, record.attorneyId);
  if (profile === null) {
    return UNAVAILABLE;
  }
  if (!stages.includes(profile.state)) {
    return LOCKED;
  }
  return { record, profile };
}

function subjectKindOf(raw: string | null): SubjectKind | null {
  return isOneOf(SUBJECT_KINDS, raw) ? raw : null;
}

// D-6 (MVP-001 S1): the review page's visibility rule, applied before a
// record action. True when the caller could review this attorney, false when
// the review page would treat the attorney as non-existent, null when any
// answer is unreadable.
async function reviewableBy(
  reads: StaffReads,
  provisioning: StaffProvisioning,
  attorneyId: string,
): Promise<boolean | null> {
  const jurisdictions = await jurisdictionsOf(provisioning);
  if (jurisdictions === null) {
    return null;
  }
  const scope = await scopeOf(
    reads,
    jurisdictions.map((j) => j.id),
  );
  if (scope === null) {
    return null;
  }
  const [profileRows, licenseRows, insuranceRows, disciplineRows, authRows] =
    await Promise.all([
      scope.global
        ? attempt(() => reads.attorneyProfileById(attorneyId))
        : Promise.resolve(Object.freeze({ kind: "rows", rows: [] })),
      attempt(() => reads.licensesOf(attorneyId)),
      attempt(() => reads.insuranceOf(attorneyId)),
      attempt(() => reads.disciplineOf(attorneyId)),
      attempt(() => reads.authorisationsOf(attorneyId)),
    ]);
  const profiles = listOf(profileRows, readProfile);
  const lists: readonly (readonly AnyRecord[] | null)[] = [
    listOf(licenseRows, readLicense),
    listOf(insuranceRows, readInsurance),
    listOf(disciplineRows, readDiscipline),
    listOf(authRows, readPracticeAuthorisation),
  ];
  if (profiles === null || lists.some((list) => list === null)) {
    return null;
  }
  if (profiles.some((profile) => profile.id === attorneyId)) {
    return true;
  }
  const inScope = (jurisdictionId: string | null) =>
    scope.global ||
    (jurisdictionId !== null && scope.jurisdictions.has(jurisdictionId));
  return lists.some((list) =>
    (list ?? []).some(
      (record) =>
        record.attorneyId === attorneyId && inScope(record.jurisdictionId),
    ),
  );
}

// The fixed state shown for one write call. Only the database's own
// "applied" answer, given after the change and its audit row committed
// together, is reported recorded. A refusal by the database committed
// nothing. An unknown outcome is never claimed either way.
function stateOf(result: WriteResult): StaffActionState {
  switch (result) {
    case "applied":
      return RECORDED;
    case "denied":
      return DENIED;
    case "locked":
      return LOCKED;
    case "conflict":
    case "invalid":
    case "rejected":
      return NOT_SAVED;
    default:
      return UNCONFIRMED;
  }
}

const ARTIFACT_LIMIT_MESSAGE = `Attach a PDF, PNG, or JPEG file of at most ${RESOURCE_BYTE_CEILING / 1_000_000} MB.`;

// MVP-001 S3: the source document attached to a finding, read and checked on
// the server: none, its bytes and recognized type, or a field error.
async function artifactOf(
  collected: Collected,
  formData: FormData,
): Promise<
  | { readonly kind: "none" }
  | {
      readonly kind: "file";
      readonly bytes: Uint8Array;
      readonly type: ArtifactType;
    }
  | null
> {
  const field = uploadFieldOf(formData, "artifact");
  if (field.kind === "none") {
    return { kind: "none" };
  }
  if (field.kind === "invalid") {
    return fail(collected, "artifact", ARTIFACT_LIMIT_MESSAGE);
  }
  const bytes = await bytesOf(field.file);
  if (typeof bytes === "string") {
    return fail(collected, "artifact", ARTIFACT_LIMIT_MESSAGE);
  }
  const type = artifactTypeOf(bytes);
  if (type === null) {
    return fail(collected, "artifact", ARTIFACT_LIMIT_MESSAGE);
  }
  return { kind: "file", bytes, type };
}

// MVP-001 S3: stores an attached source document as a verification artifact
// of this record, for the caller's own session: the database starts it (the
// caller's verification scope for the record's jurisdiction, the stage, and
// that the record is not the caller's own), the bytes are stored at its own
// opaque path, and the database completes it. Answers its resource id, or
// the state to show when no finding may be written.
async function storedArtifactOf(
  sources: StaffSources,
  kind: SubjectKind,
  recordId: string,
  artifact: { readonly bytes: Uint8Array; readonly type: ArtifactType },
): Promise<string | StaffActionState> {
  const digest = await digestOf(sources.digest, artifact.bytes);
  const calls = await portFrom(sources.resources);
  if (digest === null || calls === null) {
    return UNAVAILABLE;
  }
  const started = resourceOutcomeOf(
    await attempt(() =>
      calls.beginVerificationArtifact(
        Object.freeze({
          subjectKind: kind,
          subjectId: recordId,
          mimeType: artifact.type,
          byteSize: artifact.bytes.length,
          contentDigest: digest,
        }),
      ),
    ),
    BEGIN_ARTIFACT_OUTCOMES,
  );
  if (started === "rejected" || started === "unknown") {
    return UNAVAILABLE;
  }
  if (started.outcome === "denied") {
    return DENIED;
  }
  if (started.outcome === "locked") {
    return LOCKED;
  }
  if (started.outcome !== "created" || !isUuid(started.value)) {
    return UNAVAILABLE;
  }
  const completion = await storeAndComplete(
    calls,
    await portFrom(sources.storage),
    started.value,
    artifact.bytes,
    artifact.type,
  );
  if (completion === "available") {
    return started.value;
  }
  return completion === "denied" ? DENIED : UNAVAILABLE;
}

// ---------------------------------------------------------------------------
// DEV-001 release 4 (pass 15a): the review's one "Record verification
// evidence" form (the owner's design, Applications & verification record).
// It names the claim, the kind of source, the result, the source reference,
// when it was checked, the resulting status where the record has one and an
// optional summary, and is mapped here onto the existing finding or
// source-unavailable form, field for field; those use cases then decide
// exactly as before (the same validation, authorization, step-up and
// database write). Nothing is chosen for the reviewer: every choice starts
// empty, and an unknown value is a field error.
// ---------------------------------------------------------------------------

export const EVIDENCE_SOURCE_KINDS = Object.freeze([
  "official_record",
  "applicant_document",
  "uploaded_document",
  "other",
] as const);
export type EvidenceSourceKind = (typeof EVIDENCE_SOURCE_KINDS)[number];

// What each kind of source records as the evidence's source type and
// method (the uploaded document is its own source type, set by the
// database from the stored document).
export const EVIDENCE_SOURCE_VALUES: Readonly<
  Record<
    EvidenceSourceKind,
    { readonly sourceType: string | null; readonly method: string }
  >
> = Object.freeze({
  official_record: {
    sourceType: "Official record",
    method: "Looked up by hand",
  },
  applicant_document: {
    sourceType: "Document provided by the applicant",
    method: "Document review",
  },
  uploaded_document: { sourceType: null, method: "Document review" },
  other: { sourceType: "Other source", method: "Manual review" },
});

export const EVIDENCE_RESULTS = Object.freeze([
  "matches",
  "discrepancy",
  "not_found",
  "unavailable",
] as const);
export type EvidenceResult = (typeof EVIDENCE_RESULTS)[number];

// The summary recorded when the reviewer writes none: the chosen result in
// words, never more.
export const EVIDENCE_RESULT_SUMMARIES: Readonly<
  Record<Exclude<EvidenceResult, "unavailable">, string>
> = Object.freeze({
  matches: "Matches what the applicant provided.",
  discrepancy: "Doesn't match what the applicant provided.",
  not_found: "No record found at the source.",
});

export type EvidenceSubmission =
  | { readonly kind: "finding"; readonly form: FormData }
  | { readonly kind: "unavailable"; readonly form: FormData }
  | { readonly kind: "invalid"; readonly state: StaffActionState };

const CLAIM_VALUE =
  /^(license|insurance|discipline|practice_area_authorisation):([0-9a-f-]{36})$/;

// The claim a value names ("license:<id>"), or null.
export function claimOf(
  value: unknown,
): { readonly kind: SubjectKind; readonly record: string } | null {
  const match = typeof value === "string" ? CLAIM_VALUE.exec(value) : null;
  if (match === null || !isUuid(match[2])) {
    return null;
  }
  const kind = subjectKindOf(match[1]);
  return kind === null ? null : { kind, record: match[2] };
}

export function evidenceSubmissionOf(formData: unknown): EvidenceSubmission {
  if (!(formData instanceof FormData)) {
    return { kind: "invalid", state: UNAVAILABLE };
  }
  const collected: Collected = { errors: {} };
  const claim = claimOf(single(formData, "claim"));
  if (claim === null) {
    fail(collected, "claim", "Choose the record this evidence is for.");
  }
  const sourceKind = single(formData, "source_kind");
  if (!isOneOf(EVIDENCE_SOURCE_KINDS, sourceKind)) {
    fail(collected, "source_kind", "Choose the kind of source.");
  }
  const result = single(formData, "result");
  if (!isOneOf(EVIDENCE_RESULTS, result)) {
    fail(collected, "result", "Choose what the source showed.");
  }
  const attached = uploadFieldOf(formData, "artifact").kind !== "none";
  if (sourceKind === "uploaded_document" && result !== "unavailable") {
    if (!attached) {
      fail(collected, "artifact", "Attach the source document.");
    }
  }
  if (
    claim === null ||
    !isOneOf(EVIDENCE_SOURCE_KINDS, sourceKind) ||
    !isOneOf(EVIDENCE_RESULTS, result) ||
    Object.keys(collected.errors).length > 0
  ) {
    return { kind: "invalid", state: invalid(collected.errors) };
  }
  const summary = single(formData, "summary") ?? "";
  const form = new FormData();
  form.set("subject_kind", claim.kind);
  form.set("record", claim.record);
  if (result === "unavailable") {
    // An unavailable source is an audit note only: what could not be
    // consulted (the summary), never evidence.
    form.set("note", summary);
    return { kind: "unavailable", form };
  }
  const values = EVIDENCE_SOURCE_VALUES[sourceKind];
  const copy = (from: string, to: string = from) => {
    const value = single(formData, from);
    form.set(to, value ?? "");
  };
  if (values.sourceType === null) {
    // The document is the source: the type and reference stay empty and
    // the database records them from the stored document.
    form.set("source_type", "");
    form.set("source_reference", "");
    const file = formData.get("artifact");
    if (file !== null) {
      form.set("artifact", file);
    }
  } else {
    form.set("source_type", values.sourceType);
    copy("source_reference");
  }
  form.set("verification_method", values.method);
  copy("checked_at", "retrieved_at");
  copy("source_uri");
  copy("evidence_digest");
  form.set(
    "evidence_summary",
    summary.trim() === "" ? EVIDENCE_RESULT_SUMMARIES[result] : summary,
  );
  form.set("outcome", result === "matches" ? "consistent" : "discrepancy");
  if (claim.kind === "license") {
    copy("observed_status");
  }
  if (claim.kind === "discipline") {
    copy("discipline_status");
    copy("resolved_at");
  }
  return { kind: "finding", form };
}

// DEV-001 release 4 (pass 15a): the design's "Prepare an information
// request": the standard items the reviewer ticked (offered from the
// application's own claims), "Something else" and a message, composed into
// the one message the existing request for more information carries; that
// use case then decides exactly as before (its message limit included).
export const INFORMATION_ASK_LIMIT = 12;

export function informationRequestOf(
  formData: unknown,
): FormData | StaffActionState {
  if (!(formData instanceof FormData)) {
    return UNAVAILABLE;
  }
  const collected: Collected = { errors: {} };
  const asks = formData.getAll("ask");
  const items: string[] = [];
  for (const ask of asks) {
    const text = typeof ask === "string" ? textField(ask, 200) : null;
    if (text === null || text === "") {
      fail(collected, "ask", "One of the items could not be read.");
      break;
    }
    items.push(text);
  }
  if (items.length > INFORMATION_ASK_LIMIT) {
    fail(collected, "ask", `Choose at most ${INFORMATION_ASK_LIMIT} items.`);
  }
  const other = optionalText(
    collected,
    formData,
    "ask_other",
    "Something else",
    300,
  );
  const message = optionalText(
    collected,
    formData,
    "ask_message",
    "Message to the applicant",
    1000,
  );
  if (
    Object.keys(collected.errors).length === 0 &&
    items.length === 0 &&
    other === null &&
    message === null
  ) {
    fail(
      collected,
      "ask",
      "Choose at least one item, describe something else, or write a message.",
    );
  }
  if (
    other === undefined ||
    message === undefined ||
    Object.keys(collected.errors).length > 0
  ) {
    return invalid(collected.errors);
  }
  const listed = [...items, ...(other === null ? [] : [other])];
  const lines = [
    ...(listed.length === 0
      ? []
      : // DEV-001 pass 15c: the items are what the applicant can do.
        ["Please:", ...listed.map((item) => `- ${item}`)]),
    ...(message === null
      ? []
      : listed.length === 0
        ? [message]
        : ["", message]),
  ];
  const form = new FormData();
  form.set("attorney", single(formData, "attorney") ?? "");
  form.set("intent", "request_information");
  form.set("message", lines.join("\n"));
  return form;
}

// DEV-001 release 4 (pass 15a): the one evidence form: an invalid choice is
// answered as a field error before anything is read; otherwise the mapped
// form goes to the finding, or for a source that could not be consulted to
// the source-unavailable change, which decide everything again.
export async function recordVerificationEvidence(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    const submission = evidenceSubmissionOf(formData);
    if (submission.kind === "invalid") {
      return submission.state;
    }
    return submission.kind === "unavailable"
      ? await recordSourceUnavailable(sources, submission.form)
      : await recordVerificationFinding(sources, submission.form);
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 release 4 (pass 15a): the prepared information request: composed,
// then the existing request for more information decides it.
export async function requestApplicantInformation(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    const composed = informationRequestOf(formData);
    return composed instanceof FormData
      ? await changeProfileStage(sources, composed)
      : composed;
  } catch {
    return UNAVAILABLE;
  }
}

// Records a source-grounded verification finding for one professional
// record: an immutable evidence row linked to that record, and, for a
// license, the status the source reported, or, for a discipline record, its
// current status. Evidence is written before any status, so a status never
// changes without the evidence that supports it. MVP-001 S3: the source may
// be a document the reviewer attaches; it is stored as a verification
// artifact first, and the finding refers to it as its source (the database
// checks that reference on the evidence row itself).
export async function recordVerificationFinding(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const kind = subjectKindOf(single(formData, "subject_kind"));
    const recordId = single(formData, "record");
    if (kind === null || !isUuid(recordId)) {
      return UNAVAILABLE;
    }
    const nowMs = sources.clock();
    const collected: Collected = { errors: {} };
    const artifact = await artifactOf(collected, formData);
    const fields = evidenceFieldsOf(
      collected,
      formData,
      nowMs,
      uploadFieldOf(formData, "artifact").kind !== "none",
    );
    const observed =
      kind === "license"
        ? optionalText(
            collected,
            formData,
            "observed_status",
            "Status reported by the source",
            40,
          )
        : null;
    const disciplineStatus =
      kind === "discipline"
        ? optionalText(
            collected,
            formData,
            "discipline_status",
            "Discipline status",
            40,
          )
        : null;
    const resolvedAt =
      kind === "discipline"
        ? optionalDay(collected, formData, "resolved_at", "Resolved date")
        : null;
    if (
      fields === null ||
      artifact === null ||
      observed === undefined ||
      disciplineStatus === undefined ||
      resolvedAt === undefined ||
      Object.keys(collected.errors).length > 0
    ) {
      return invalid(collected.errors);
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const checked = await checkedRecordOf(
      authorized,
      kind,
      recordId,
      FINDING_STAGES,
    );
    if (!("record" in checked)) {
      return checked;
    }
    const record = checked.record;
    let evidence = fields;
    if (artifact.kind === "file") {
      const stored = await storedArtifactOf(sources, kind, recordId, artifact);
      if (typeof stored !== "string") {
        return stored;
      }
      evidence = { ...fields, source_reference: stored };
    }
    // The evidence, its link, any status the source reported, and the audit
    // event are one database transaction: a finding is never left partial.
    return stateOf(
      await writeOnce(() =>
        authorized.writes.recordFinding({
          subjectKind: kind,
          subjectId: recordId,
          expectedUpdatedAt: record.updatedAt,
          evidence,
          observedStatus: kind === "license" ? observed : null,
          disciplineStatus: kind === "discipline" ? disciplineStatus : null,
          resolvedAt:
            kind === "discipline" && disciplineStatus !== null
              ? resolvedAt
              : null,
        }),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Records that a verification source could not be consulted. It is an audit
// event only: no evidence row, no status, and no verification. The audit row
// is itself the whole record, appended by the database after it decides the
// caller's authority on locked rows.
export async function recordSourceUnavailable(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const kind = subjectKindOf(single(formData, "subject_kind"));
    const recordId = single(formData, "record");
    if (kind === null || !isUuid(recordId)) {
      return UNAVAILABLE;
    }
    const collected: Collected = { errors: {} };
    const note = requiredText(
      collected,
      formData,
      "note",
      "What was unavailable",
      500,
    );
    if (note === null) {
      return invalid(collected.errors);
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const checked = await checkedRecordOf(
      authorized,
      kind,
      recordId,
      FINDING_STAGES,
    );
    if (!("record" in checked)) {
      return checked;
    }
    return stateOf(
      await writeOnce(() =>
        authorized.writes.recordSourceUnavailable(kind, recordId, note),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Records a discipline finding from a named source: a new discipline record
// in a jurisdiction the caller holds, and the evidence it rests on.
export async function recordDisciplineFinding(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const attorneyId = single(formData, "attorney");
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const nowMs = sources.clock();
    const collected: Collected = { errors: {} };
    const jurisdictionId = single(formData, "jurisdiction_id");
    if (!isUuid(jurisdictionId)) {
      fail(
        collected,
        "jurisdiction_id",
        "Choose the jurisdiction of the record.",
      );
    }
    const externalReference = optionalText(
      collected,
      formData,
      "external_reference",
      "Regulator reference",
      120,
    );
    const findingType = optionalText(
      collected,
      formData,
      "finding_type",
      "Finding type",
      80,
    );
    const openedAt = optionalDay(
      collected,
      formData,
      "opened_at",
      "Opened date",
    );
    const resolvedAt = optionalDay(
      collected,
      formData,
      "resolved_at",
      "Resolved date",
    );
    if (
      typeof openedAt === "string" &&
      typeof resolvedAt === "string" &&
      resolvedAt < openedAt
    ) {
      fail(
        collected,
        "resolved_at",
        "Resolved date cannot be before the opened date.",
      );
    }
    const status = requiredText(
      collected,
      formData,
      "discipline_status",
      "Status reported by the source",
      40,
    );
    const fields = evidenceFieldsOf(collected, formData, nowMs);
    if (
      !isUuid(jurisdictionId) ||
      externalReference === undefined ||
      findingType === undefined ||
      openedAt === undefined ||
      resolvedAt === undefined ||
      status === null ||
      fields === null ||
      Object.keys(collected.errors).length > 0
    ) {
      return invalid(collected.errors);
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const { staff, reads, provisioning } = authorized;
    if (attorneyId === staff.ownAttorneyId) {
      return DENIED;
    }
    const granted = await holds(reads, jurisdictionId);
    if (granted === null) {
      return UNAVAILABLE;
    }
    if (!granted) {
      return DENIED;
    }
    const reviewable = await reviewableBy(reads, provisioning, attorneyId);
    if (reviewable === null) {
      return UNAVAILABLE;
    }
    if (!reviewable) {
      return DENIED;
    }
    const profile = await gatingProfileOf(provisioning, attorneyId);
    if (profile === null) {
      return DENIED;
    }
    if (!FINDING_STAGES.includes(profile.state)) {
      return LOCKED;
    }
    const insert: DisciplineInsert = {
      jurisdiction_id: jurisdictionId,
      external_reference: externalReference,
      finding_type: findingType,
      opened_at: openedAt,
      resolved_at: resolvedAt,
      status,
    };
    // The discipline record, its evidence, their link, and the audit event
    // are one database transaction.
    return stateOf(
      await writeOnce(() =>
        authorized.writes.recordDisciplineFinding({
          attorneyId,
          record: insert,
          evidence: fields,
        }),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Decides one pending practice-area request: authorised, with an explicit
// effective start, or refused. Authorisation is not panel membership.
export async function decidePracticeArea(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const recordId = single(formData, "record");
    const decision = single(formData, "decision");
    if (
      !isUuid(recordId) ||
      (decision !== "authorised" && decision !== "refused")
    ) {
      return UNAVAILABLE;
    }
    const nowMs = sources.clock();
    const collected: Collected = { errors: {} };
    const note = requiredText(
      collected,
      formData,
      "note",
      "Basis for the decision",
      500,
    );
    let effectiveFrom: number | null = null;
    let effectiveUntil: number | null = null;
    if (decision === "authorised") {
      const fromRaw = single(formData, "effective_from");
      effectiveFrom = fromRaw === null ? null : dateTimeOf(fromRaw);
      if (effectiveFrom === null) {
        fail(
          collected,
          "effective_from",
          "Effective from must be a date and time (UTC).",
        );
      }
      const untilRaw = single(formData, "effective_until");
      if (untilRaw !== "") {
        effectiveUntil = untilRaw === null ? null : dateTimeOf(untilRaw);
        if (effectiveUntil === null) {
          fail(
            collected,
            "effective_until",
            "Effective until must be a date and time (UTC).",
          );
        } else if (effectiveFrom !== null && effectiveUntil < effectiveFrom) {
          fail(
            collected,
            "effective_until",
            "Effective until cannot be before effective from.",
          );
        }
      }
    }
    if (note === null || Object.keys(collected.errors).length > 0) {
      return invalid(collected.errors);
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const checked = await checkedRecordOf(
      authorized,
      "practice_area_authorisation",
      recordId,
      DECISION_STAGES,
    );
    if (!("record" in checked)) {
      return checked;
    }
    const entry = checked.record as PracticeAuthorisationRecord;
    if (entry.status !== "requested") {
      return LOCKED;
    }
    const outcome: AuthorisationDecision = {
      status: decision,
      effective_from:
        effectiveFrom === null ? null : new Date(effectiveFrom).toISOString(),
      effective_until:
        effectiveUntil === null ? null : new Date(effectiveUntil).toISOString(),
    };
    return stateOf(
      await writeOnce(() =>
        authorized.writes.decidePracticeArea(
          recordId,
          entry.updatedAt,
          outcome,
          note,
        ),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Makes one supported profile review transition. It needs the global scope,
// exactly as reading another attorney's profile does.
export async function changeProfileStage(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const attorneyId = single(formData, "attorney");
    const intent = single(formData, "intent");
    if (!isUuid(attorneyId) || !isOneOf(REVIEW_INTENTS, intent)) {
      return UNAVAILABLE;
    }
    const collected: Collected = { errors: {} };
    // A request for information carries only its message to the applicant;
    // approval and suspension carry an optional staff-only note. DEV-001
    // release 5: a decline carries both, the message required.
    const message =
      intent === "request_information" || intent === "decline"
        ? requiredText(
            collected,
            formData,
            "message",
            "Message to the applicant",
            1000,
          )
        : null;
    const note =
      intent === "request_information"
        ? null
        : optionalText(collected, formData, "note", "Staff note", 500);
    if (note === undefined || Object.keys(collected.errors).length > 0) {
      return invalid(collected.errors);
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const { staff, reads } = authorized;
    if (attorneyId === staff.ownAttorneyId) {
      return DENIED;
    }
    const global = await holds(reads, null);
    if (global === null) {
      return UNAVAILABLE;
    }
    if (!global) {
      return DENIED;
    }
    const visible = listOf(
      await attempt(() => reads.attorneyProfileById(attorneyId)),
      readProfile,
    );
    if (visible === null || visible.length > 1) {
      return UNAVAILABLE;
    }
    if (visible.length === 0 || visible[0].id !== attorneyId) {
      return DENIED;
    }
    const transition = TRANSITIONS[intent];
    if (visible[0].state !== transition.from) {
      return LOCKED;
    }
    return stateOf(
      await writeOnce(() =>
        authorized.writes.changeProfileStage(attorneyId, intent, message, note),
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Records one consequential Eligibility determination: the current
// assessment for one attorney in one jurisdiction the caller holds,
// optionally for one practice area, persisted as a new immutable evaluation.
// Earlier evaluations are never changed.
export async function recordEligibilityDetermination(
  sources: StaffSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const attorneyId = single(formData, "attorney");
    const jurisdictionId = single(formData, "jurisdiction_id");
    const practiceRaw = single(formData, "practice_area_id");
    if (
      !isUuid(attorneyId) ||
      !isUuid(jurisdictionId) ||
      practiceRaw === null
    ) {
      return UNAVAILABLE;
    }
    const practiceAreaId = practiceRaw === "" ? null : practiceRaw;
    if (practiceAreaId !== null && !isUuid(practiceAreaId)) {
      return invalid({ practice_area_id: ["Choose a practice area or none."] });
    }
    const authorized = await authorizedStaffOf(sources);
    if (!("staff" in authorized)) {
      return authorized;
    }
    const { staff, reads, provisioning } = authorized;
    if (attorneyId === staff.ownAttorneyId) {
      return DENIED;
    }
    const granted = await holds(reads, jurisdictionId);
    if (granted === null) {
      return UNAVAILABLE;
    }
    if (!granted) {
      return DENIED;
    }
    if (practiceAreaId !== null) {
      const areas = listOf(
        await attempt(() => reads.practiceAreas()),
        readPracticeArea,
      );
      if (areas === null) {
        return UNAVAILABLE;
      }
      if (!areas.some((area) => area.id === practiceAreaId)) {
        return invalid({
          practice_area_id: ["Choose a practice area or none."],
        });
      }
    }
    const reviewable = await reviewableBy(reads, provisioning, attorneyId);
    if (reviewable === null) {
      return UNAVAILABLE;
    }
    if (!reviewable) {
      return DENIED;
    }
    const profile = await gatingProfileOf(provisioning, attorneyId);
    if (profile === null) {
      return DENIED;
    }
    const asOfMs = sources.clock();
    const environment = bindEnvironment(
      rowsOf(await attempt(() => reads.environmentIdentity())),
      sources.environment(),
    );
    if (environment === "unrecorded" || environment === "mismatch") {
      // PS-A2 section 6: no policy-driven step runs on a misbound or
      // unrecorded environment.
      return UNAVAILABLE;
    }
    const assessment = await assessmentOf(
      provisioning,
      attorneyId,
      jurisdictionId,
      practiceAreaId,
      asOfMs,
      environment,
    );
    const row = evaluationRowOf(assessment, asOfMs);
    if (row === null) {
      return UNAVAILABLE;
    }
    // The evaluation and its audit event are one database transaction. The
    // database records the evaluation time and keeps the evaluation only when
    // this determination equals the assessment it derives itself from the
    // canonical rows (P3-904 §4.2a); otherwise it answers invalid and
    // nothing is saved.
    return stateOf(
      await writeOnce(() => authorized.writes.recordEvaluation(row)),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// MVP-001 S3: opening an uploaded verification artifact
// ---------------------------------------------------------------------------

// "ready": a download URL for the one authorized artifact, valid for a fixed
// short lifetime. "not-found" covers an unknown artifact and one outside the
// caller's verification scope alike.
export type ArtifactAccessState =
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "not-found" }
  | { readonly status: "not-available" }
  | { readonly status: "held" }
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | StepUpRequired;

export const INITIAL_ARTIFACT_ACCESS: ArtifactAccessState = Object.freeze({
  status: "idle",
});

// A fresh Staff identity first; then the database decides, for the caller's
// own stepped-up session, whether it holds the verification scope for the
// jurisdiction of the finding that refers to the artifact (and is not the
// attorney concerned), and only then is that artifact's own path signed.
export async function openVerificationArtifact(
  sources: StaffSources,
  formData: unknown,
): Promise<ArtifactAccessState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = single(formData, "artifact");
    if (!isUuid(resourceId)) {
      return Object.freeze({ status: "not-found" });
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const staff = await staffContextOf(sources, reads);
    if (!("userId" in staff)) {
      return staff;
    }
    const calls = await portFrom(sources.resources);
    if (calls === null) {
      return UNAVAILABLE;
    }
    const access = await signedAccess(
      calls,
      sources.storage,
      resourceId,
      "verification_artifact",
      "attachment",
    );
    switch (access.kind) {
      case "url":
        return Object.freeze({ status: "ready", url: access.url });
      case "not-available":
        return Object.freeze({ status: "not-available" });
      case "held":
        return Object.freeze({ status: "held" });
      case "refused":
        return Object.freeze({ status: "not-found" });
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 release 6 (pass 18a; decision register row 38): the attorney's
// own marketplace activation, for the record's "What remains before
// listing" (staff_attorney_marketplace_listings: a global verification grant
// at aal2; nothing for anyone else): not_live, live or paused, or null when
// it could not be read.
export async function resolveStaffListingState(
  sources: Pick<StaffSources, "reads">,
  attorneyId: string,
): Promise<"not_live" | "live" | "paused" | null> {
  try {
    if (!isUuid(attorneyId)) {
      return null;
    }
    const reads = await portFrom(sources.reads);
    const read = reads?.marketplaceListings;
    if (read === undefined) {
      return null;
    }
    const rows = rowsOf(await attempt(() => read([attorneyId])));
    if (rows === null || rows.length !== 1) {
      return null;
    }
    const f = readExact(rows[0], [
      "attorney_id",
      "listing_state",
      "listing_changed_at",
    ]);
    const state = f?.get("listing_state");
    return f !== null &&
      f.get("attorney_id") === attorneyId &&
      (state === "not_live" || state === "live" || state === "paused")
      ? state
      : null;
  } catch {
    return null;
  }
}
