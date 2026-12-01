// Attorney practice areas and specializations (DEV-001 pass 5; the owner's
// requirement keeping licensure, Rosuno-approved practice areas,
// subcategories and certifications apart).
//
// Provider-neutral and injectable, on the attorney professional setup's
// pattern: for every read and change the server establishes afresh the
// trusted session subject, a fresh Auth read with a confirmed email, the
// account's one active Rosuno User and that User's own Attorney Profile.
// Nothing the browser sends chooses an identity, profile, membership status
// or decision: a submitted request id only names which of the attorney's own
// requests to change, and the jurisdiction, practice area and kind of an
// existing request are always the stored ones.
//
// Rosuno's approval of a practice area in one jurisdiction (the membership)
// is decided only by review staff; it is not a licence and not a specialist
// certification. What an attorney sends here are requests and their
// supporting information: the database's attorney functions decide again,
// on locked rows and for the session's own identity, whether a change
// happens, and write it with its event and audit event in one transaction.
// The checks here (the completeness pre-check against the requirements the
// request was last saved with) only decide what the page says first.

import {
  activeUserOf,
  attempt,
  confirmedAccountOf,
  DENIED,
  portFrom,
  rowsOf,
  SIGN_IN_REQUIRED,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readJurisdiction,
  readProfile,
  readRows,
  type ProfileRecord,
  type ProfileState,
} from "./professional-records.ts";
import {
  artifactTypeOf,
  bytesOf,
  digestOf,
  resourceOutcomeOf,
  signedAccess,
  storeAndComplete,
  uploadFieldOf,
  type ArtifactType,
  type ContentDigest,
  type ProtectedStorage,
  type ResourceAnswer,
  type ResourceCalls,
} from "./protected-resources.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const MEMBERSHIP_STATUSES = Object.freeze([
  "requested",
  "authorised",
  "refused",
  "withdrawn",
  "suspended",
  "revoked",
] as const);
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const REQUEST_STATES = Object.freeze([
  "draft",
  "submitted",
  "under_review",
  "information_requested",
  "approved",
  "denied",
  "withdrawn",
] as const);
export type RequestState = (typeof REQUEST_STATES)[number];

export const OPEN_REQUEST_STATES: readonly RequestState[] = Object.freeze([
  "draft",
  "submitted",
  "under_review",
  "information_requested",
]);
export const EDITABLE_REQUEST_STATES: readonly RequestState[] = Object.freeze([
  "draft",
  "information_requested",
]);

export const REQUEST_KINDS = Object.freeze(["area", "subcategories"] as const);
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const REQUEST_ORIGINS = Object.freeze([
  "application",
  "supplemental",
] as const);
export type RequestOrigin = (typeof REQUEST_ORIGINS)[number];

export const EVENT_TYPES = Object.freeze([
  "submitted",
  "resubmitted",
  "review_started",
  "information_requested",
  "approved",
  "denied",
  "withdrawn",
  "suspended",
  "reinstated",
  "revoked",
] as const);
export type EventType = (typeof EVENT_TYPES)[number];

// The fixed outcomes of the attorney functions.
export const PRACTICE_AREA_OUTCOMES = Object.freeze([
  "applied",
  "created",
  "unchanged",
  "invalid",
  "denied",
  "locked",
  "conflict",
  "incomplete",
  "requirements_changed",
  "configuration_unavailable",
  "rate_limited",
  "not_found",
] as const);
export type PracticeAreaOutcome = (typeof PRACTICE_AREA_OUTCOMES)[number];

// One attorney function's answer as the adapter reports it: its own outcome
// (with the request id and version of a save), "rejected" when the database
// reported an error inside the call (nothing committed), or "unreadable"
// when the answer was lost, late or malformed.
export type PracticeAreaAnswer =
  | {
      readonly kind: "outcome";
      readonly outcome: PracticeAreaOutcome;
      readonly requestId: string | null;
      readonly updatedAt: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

// Bounds the database checks again.
export const STATEMENT_MAX = 8000;
export const ANSWER_KEY = /^[a-z][a-z0-9_]{1,39}$/;
export const SUBCATEGORY_MAX = 20;

// ---------------------------------------------------------------------------
// Requirements (the snapshot a request was last saved with)
// ---------------------------------------------------------------------------

export type RequirementQuestion = {
  readonly key: string;
  readonly label: string;
  readonly help: string | null;
  readonly required: boolean;
  readonly maxLength: number;
};

export type Requirements = {
  readonly statementRequired: boolean;
  readonly questions: readonly RequirementQuestion[];
  readonly documentsRequired: boolean;
  readonly documentsMax: number;
  readonly acknowledgments: readonly {
    readonly key: string;
    readonly text: string;
  }[];
};

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

// The requirements object read strictly (the database validated it when the
// version was approvable); null for none, undefined when unreadable.
export function requirementsOf(
  value: unknown,
): Requirements | null | undefined {
  if (value === null) {
    return null;
  }
  const fields = readExact(value, [
    "statement_required",
    "questions",
    "documents",
    "acknowledgments",
  ]);
  if (fields === null) {
    return undefined;
  }
  const questions = fields.get("questions");
  const acknowledgments = fields.get("acknowledgments");
  const documents = readExact(fields.get("documents"), [
    "required",
    "max_count",
  ]);
  if (
    typeof fields.get("statement_required") !== "boolean" ||
    !Array.isArray(questions) ||
    !Array.isArray(acknowledgments) ||
    documents === null ||
    typeof documents.get("required") !== "boolean" ||
    !Number.isSafeInteger(documents.get("max_count"))
  ) {
    return undefined;
  }
  const readQuestions: RequirementQuestion[] = [];
  for (const question of questions) {
    const q = readExact(question, [
      "key",
      "label",
      "help",
      "required",
      "max_length",
    ]);
    const key = q?.get("key");
    const label = q?.get("label");
    const help = q?.get("help");
    const maxLength = q?.get("max_length");
    if (
      q === null ||
      typeof key !== "string" ||
      !ANSWER_KEY.test(key) ||
      !isText(label) ||
      !(help === null || typeof help === "string") ||
      typeof q.get("required") !== "boolean" ||
      !Number.isSafeInteger(maxLength) ||
      (maxLength as number) < 1
    ) {
      return undefined;
    }
    readQuestions.push(
      Object.freeze({
        key,
        label,
        help: help as string | null,
        required: q.get("required") as boolean,
        maxLength: maxLength as number,
      }),
    );
  }
  const readAcks: { readonly key: string; readonly text: string }[] = [];
  for (const acknowledgment of acknowledgments) {
    const a = readExact(acknowledgment, ["key", "text"]);
    const key = a?.get("key");
    const text = a?.get("text");
    if (
      a === null ||
      typeof key !== "string" ||
      !ANSWER_KEY.test(key) ||
      !isText(text)
    ) {
      return undefined;
    }
    readAcks.push(Object.freeze({ key, text }));
  }
  return Object.freeze({
    statementRequired: fields.get("statement_required") as boolean,
    questions: Object.freeze(readQuestions),
    documentsRequired: documents.get("required") as boolean,
    documentsMax: documents.get("max_count") as number,
    acknowledgments: Object.freeze(readAcks),
  });
}

export type CompletenessGap =
  | { readonly kind: "statement" }
  | { readonly kind: "answer"; readonly key: string; readonly label: string }
  | {
      readonly kind: "acknowledgment";
      readonly key: string;
    }
  | { readonly kind: "documents" };

// What a request still lacks for submission under its requirements (the
// database's practice_area_request_submit_check decides again).
export function completenessGaps(
  requirements: Requirements | null,
  request: {
    readonly statement: string | null;
    readonly answers: Readonly<Record<string, string>>;
    readonly acknowledgedKeys: readonly string[];
    readonly documents: number;
  },
): readonly CompletenessGap[] {
  if (requirements === null) {
    return Object.freeze([]);
  }
  const gaps: CompletenessGap[] = [];
  if (requirements.statementRequired && request.statement === null) {
    gaps.push({ kind: "statement" });
  }
  for (const question of requirements.questions) {
    if (
      question.required &&
      (request.answers[question.key] ?? "").trim() === ""
    ) {
      gaps.push({ kind: "answer", key: question.key, label: question.label });
    }
  }
  for (const acknowledgment of requirements.acknowledgments) {
    if (!request.acknowledgedKeys.includes(acknowledgment.key)) {
      gaps.push({ kind: "acknowledgment", key: acknowledgment.key });
    }
  }
  if (
    (requirements.documentsRequired && request.documents < 1) ||
    request.documents > requirements.documentsMax
  ) {
    gaps.push({ kind: "documents" });
  }
  return Object.freeze(gaps);
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

// Request-scoped, unprivileged reads under the database's own-row policies
// (and the caller's own standing read), keyed only by the verified account,
// User and profile.
export type PracticeAreaReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly profilesOf: (userId: string) => Promise<RowsResult>;
  readonly standing: () => Promise<RowsResult>;
  readonly requestsOf: (attorneyId: string) => Promise<RowsResult>;
  readonly eventsOf: (requestId: string) => Promise<RowsResult>;
  readonly documentsOf: (requestId: string) => Promise<RowsResult>;
  // DEV-001 pass 6: the stored state of the given document resources (1 to
  // 20 ids), under the resource metadata policy (the owner at aal2).
  readonly documentResourcesOf?: (
    resourceIds: readonly string[],
  ) => Promise<RowsResult>;
  readonly licensesOf: (attorneyId: string) => Promise<RowsResult>;
  readonly practiceAreas: () => Promise<RowsResult>;
  readonly subcategories: () => Promise<RowsResult>;
};

// The jurisdiction names (the existing privileged professional read).
export type PracticeAreaDirectory = {
  readonly jurisdictions: () => Promise<RowsResult>;
};

export type SaveInput = {
  readonly requestId: string | null;
  readonly expectedUpdatedAt: string | null;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly kind: RequestKind;
  readonly statement: string | null;
  readonly answers: Readonly<Record<string, string>>;
  readonly acknowledgedKeys: readonly string[];
  readonly subcategoryIds: readonly string[];
};

// Request-scoped write port: each call is one attorney function for the
// request's own authenticated session; none takes an actor, User or profile.
export type PracticeAreaWrites = {
  readonly save: (input: SaveInput) => Promise<PracticeAreaAnswer>;
  readonly submit: (
    requestId: string,
    expectedUpdatedAt: string,
  ) => Promise<PracticeAreaAnswer>;
  readonly withdraw: (
    requestId: string,
    expectedUpdatedAt: string,
  ) => Promise<PracticeAreaAnswer>;
  readonly setSubcategory: (
    authorisationId: string,
    subcategoryId: string,
    selected: boolean,
  ) => Promise<PracticeAreaAnswer>;
  // DEV-001 pass 6: resource_begin_practice_area_document (outcome and
  // resource id) and attorney_detach_practice_area_document (outcome).
  readonly beginDocument?: (
    start: PracticeAreaDocumentStart,
  ) => Promise<ResourceAnswer>;
  readonly detachDocument?: (
    requestId: string,
    resourceId: string,
  ) => Promise<PracticeAreaAnswer>;
};

// DEV-001 pass 6: one supporting document upload of one request.
export type PracticeAreaDocumentStart = {
  readonly requestId: string;
  readonly mimeType: ArtifactType;
  readonly byteSize: number;
  readonly contentDigest: string;
};

export type PracticeAreaSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<PracticeAreaReads | null>;
  readonly directory: () => Promise<PracticeAreaDirectory | null>;
  readonly writes: () => Promise<PracticeAreaWrites | null>;
  // DEV-001 pass 6: the shared protected resource functions (completion,
  // abandonment, access), the private storage port and the content digest,
  // for supporting documents.
  readonly resources?: () => Promise<ResourceCalls | null>;
  readonly storage?: () => Promise<ProtectedStorage | null>;
  readonly digest?: ContentDigest;
};

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export const STANDING_COLUMNS = Object.freeze([
  "authorisation_id",
  "jurisdiction_id",
  "jurisdiction_code",
  "jurisdiction_name",
  "jurisdiction_waitlist",
  "license_on_file",
  "practice_area_id",
  "practice_area_name",
  "status",
  "effective_from",
  "effective_until",
  "updated_at",
  "held_subcategories",
  "open_request_id",
  "open_request_state",
  "area_result",
  "area_reasons",
  "listed",
]);

export type Membership = {
  readonly id: string;
  readonly jurisdictionId: string;
  readonly jurisdiction: string;
  readonly waitlist: boolean;
  readonly licenseOnFile: boolean;
  readonly practiceAreaId: string;
  readonly practiceArea: string;
  readonly status: MembershipStatus | "other";
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly heldSubcategories: readonly string[];
  readonly openRequestId: string | null;
  readonly openRequestState: RequestState | null;
  readonly result: "eligible" | "not_eligible" | "undetermined" | "other";
  readonly reasons: readonly string[];
  readonly listed: boolean;
};

const isTextArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");
const nullableTimestamp = (value: unknown): value is string | null =>
  value === null || isTimestamp(value);

export function readMembership(row: unknown): Membership | null {
  const f = readExact(row, STANDING_COLUMNS);
  if (f === null) {
    return null;
  }
  const status = f.get("status");
  const openState = f.get("open_request_state");
  const result = f.get("area_result");
  if (
    !isUuid(f.get("authorisation_id")) ||
    !isUuid(f.get("jurisdiction_id")) ||
    !isText(f.get("jurisdiction_name")) ||
    typeof f.get("jurisdiction_waitlist") !== "boolean" ||
    typeof f.get("license_on_file") !== "boolean" ||
    !isUuid(f.get("practice_area_id")) ||
    !isText(f.get("practice_area_name")) ||
    !isText(status) ||
    !nullableTimestamp(f.get("effective_from")) ||
    !nullableTimestamp(f.get("effective_until")) ||
    !isTimestamp(f.get("updated_at")) ||
    !isTextArray(f.get("held_subcategories")) ||
    !(f.get("open_request_id") === null || isUuid(f.get("open_request_id"))) ||
    !(openState === null || isOneOf(REQUEST_STATES, openState)) ||
    !(result === null || typeof result === "string") ||
    !isTextArray(f.get("area_reasons")) ||
    typeof f.get("listed") !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("authorisation_id") as string,
    jurisdictionId: f.get("jurisdiction_id") as string,
    jurisdiction: f.get("jurisdiction_name") as string,
    waitlist: f.get("jurisdiction_waitlist") as boolean,
    licenseOnFile: f.get("license_on_file") as boolean,
    practiceAreaId: f.get("practice_area_id") as string,
    practiceArea: f.get("practice_area_name") as string,
    status: isOneOf(MEMBERSHIP_STATUSES, status) ? status : "other",
    effectiveFrom: f.get("effective_from") as string | null,
    effectiveUntil: f.get("effective_until") as string | null,
    heldSubcategories: Object.freeze([
      ...(f.get("held_subcategories") as string[]),
    ]),
    openRequestId: f.get("open_request_id") as string | null,
    openRequestState: openState as RequestState | null,
    result:
      result === "eligible" ||
      result === "not_eligible" ||
      result === "undetermined"
        ? result
        : "other",
    reasons: Object.freeze([...(f.get("area_reasons") as string[])]),
    listed: f.get("listed") as boolean,
  });
}

export const REQUEST_COLUMNS = Object.freeze([
  "id",
  "attorney_id",
  "jurisdiction_id",
  "practice_area_id",
  "authorisation_id",
  "origin",
  "request_kind",
  "state",
  "statement",
  "answers",
  "acknowledged_keys",
  "subcategory_ids",
  "requirements",
  "requirements_policy_version_id",
  "submitted_at",
  "decided_at",
  "created_at",
  "updated_at",
]);

export type PracticeAreaRequest = {
  readonly id: string;
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly authorisationId: string | null;
  readonly origin: RequestOrigin;
  readonly kind: RequestKind;
  readonly state: RequestState;
  readonly statement: string | null;
  readonly answers: Readonly<Record<string, string>>;
  readonly acknowledgedKeys: readonly string[];
  readonly subcategoryIds: readonly string[];
  readonly requirements: Requirements | null;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

function answersOf(value: unknown): Readonly<Record<string, string>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [key, answer] of Object.entries(value)) {
    if (!ANSWER_KEY.test(key) || typeof answer !== "string") {
      return null;
    }
    out[key] = answer;
  }
  return Object.freeze(out);
}

export function readRequest(row: unknown): PracticeAreaRequest | null {
  const f = readExact(row, REQUEST_COLUMNS);
  if (f === null) {
    return null;
  }
  const answers = answersOf(f.get("answers"));
  const acks = f.get("acknowledged_keys");
  const subs = f.get("subcategory_ids");
  const requirements = requirementsOf(f.get("requirements"));
  if (
    !isUuid(f.get("id")) ||
    !isUuid(f.get("attorney_id")) ||
    !isUuid(f.get("jurisdiction_id")) ||
    !isUuid(f.get("practice_area_id")) ||
    !(
      f.get("authorisation_id") === null || isUuid(f.get("authorisation_id"))
    ) ||
    !isOneOf(REQUEST_ORIGINS, f.get("origin")) ||
    !isOneOf(REQUEST_KINDS, f.get("request_kind")) ||
    !isOneOf(REQUEST_STATES, f.get("state")) ||
    !(f.get("statement") === null || typeof f.get("statement") === "string") ||
    answers === null ||
    !isTextArray(acks) ||
    !Array.isArray(subs) ||
    !subs.every(isUuid) ||
    requirements === undefined ||
    !nullableTimestamp(f.get("submitted_at")) ||
    !nullableTimestamp(f.get("decided_at")) ||
    !isTimestamp(f.get("created_at")) ||
    !isTimestamp(f.get("updated_at"))
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("id") as string,
    attorneyId: f.get("attorney_id") as string,
    jurisdictionId: f.get("jurisdiction_id") as string,
    practiceAreaId: f.get("practice_area_id") as string,
    authorisationId: f.get("authorisation_id") as string | null,
    origin: f.get("origin") as RequestOrigin,
    kind: f.get("request_kind") as RequestKind,
    state: f.get("state") as RequestState,
    statement: f.get("statement") as string | null,
    answers,
    acknowledgedKeys: Object.freeze([...acks]),
    subcategoryIds: Object.freeze([...(subs as string[])]),
    requirements,
    submittedAt: f.get("submitted_at") as string | null,
    decidedAt: f.get("decided_at") as string | null,
    createdAt: f.get("created_at") as string,
    updatedAt: f.get("updated_at") as string,
  });
}

export const EVENT_COLUMNS = Object.freeze([
  "id",
  "request_id",
  "authorisation_id",
  "event_type",
  "actor_kind",
  "message_to_attorney",
  "occurred_at",
]);

export type PracticeAreaEvent = {
  readonly id: string;
  readonly type: EventType;
  readonly actor: "attorney" | "staff" | "system";
  readonly message: string | null;
  readonly occurredAt: string;
};

export function readEvent(row: unknown): PracticeAreaEvent | null {
  const f = readExact(row, EVENT_COLUMNS);
  const actor = f?.get("actor_kind");
  if (
    f === null ||
    !isUuid(f.get("id")) ||
    !isOneOf(EVENT_TYPES, f.get("event_type")) ||
    !(actor === "attorney" || actor === "staff" || actor === "system") ||
    !(
      f.get("message_to_attorney") === null ||
      typeof f.get("message_to_attorney") === "string"
    ) ||
    !isTimestamp(f.get("occurred_at"))
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("id") as string,
    type: f.get("event_type") as EventType,
    actor,
    message: f.get("message_to_attorney") as string | null,
    occurredAt: f.get("occurred_at") as string,
  });
}

export const SUBCATEGORY_COLUMNS = Object.freeze([
  "id",
  "practice_area_id",
  "code",
  "name",
  "active",
  "approval_required",
  "updated_at",
]);

export type Subcategory = {
  readonly id: string;
  readonly practiceAreaId: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly approvalRequired: boolean;
  readonly updatedAt: string;
};

export function readSubcategory(row: unknown): Subcategory | null {
  const f = readExact(row, SUBCATEGORY_COLUMNS);
  if (
    f === null ||
    !isUuid(f.get("id")) ||
    !isUuid(f.get("practice_area_id")) ||
    !isText(f.get("code")) ||
    !isText(f.get("name")) ||
    typeof f.get("active") !== "boolean" ||
    typeof f.get("approval_required") !== "boolean" ||
    !isTimestamp(f.get("updated_at"))
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("id") as string,
    practiceAreaId: f.get("practice_area_id") as string,
    code: f.get("code") as string,
    name: f.get("name") as string,
    active: f.get("active") as boolean,
    approvalRequired: f.get("approval_required") as boolean,
    updatedAt: f.get("updated_at") as string,
  });
}

export const DOCUMENT_COLUMNS = Object.freeze(["resource_id", "created_at"]);

// DEV-001 pass 6: a document resource's stored state, and the begin
// function's own outcomes.
export const DOCUMENT_RESOURCE_COLUMNS = Object.freeze([
  "id",
  "mime_type",
  "byte_size",
  "visibility_state",
]);
export const BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "locked",
] as const);
// The most documents one request lists.
export const MAX_REQUEST_DOCUMENTS = 20;
export const DOCUMENT_STATES = Object.freeze([
  "available",
  "pending",
  "rejected",
] as const);
export type DocumentState = (typeof DOCUMENT_STATES)[number] | "unknown";

// ---------------------------------------------------------------------------
// The verified attorney
// ---------------------------------------------------------------------------

type Context = {
  readonly profile: ProfileRecord;
  readonly reads: PracticeAreaReads;
};

async function contextOf(
  sources: PracticeAreaSources,
): Promise<Context | Refusal> {
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const reads = await portFrom(sources.reads);
  if (reads === null) {
    return UNAVAILABLE;
  }
  const user = await activeUserOf(reads.usersOf, account.accountId);
  if (!("userId" in user)) {
    return user;
  }
  const profiles = rowsOf(await attempt(() => reads.profilesOf(user.userId)));
  if (profiles === null || profiles.length > 1) {
    return UNAVAILABLE;
  }
  if (profiles.length === 0) {
    return DENIED;
  }
  const profile = readProfile(profiles[0]);
  if (profile === null || profile.userId !== user.userId) {
    return UNAVAILABLE;
  }
  if (profile.state === "suspended" || profile.state === "removed") {
    return DENIED;
  }
  return { profile, reads };
}

async function readAll<T>(
  call: () => Promise<RowsResult>,
  reader: (row: unknown) => T | null,
): Promise<readonly T[] | null> {
  const rows = rowsOf(await attempt(call));
  return rows === null ? null : readRows(rows, reader);
}

async function ownRequests(
  context: Context,
): Promise<readonly PracticeAreaRequest[] | null> {
  const requests = await readAll(
    () => context.reads.requestsOf(context.profile.id),
    readRequest,
  );
  return requests === null ||
    requests.some((request) => request.attorneyId !== context.profile.id)
    ? null
    : requests;
}

type Named = { readonly id: string; readonly name: string };

function namedOf(row: unknown): Named | null {
  const f = readExact(row, ["id", "code", "name", "active"]);
  if (
    f === null ||
    !isUuid(f.get("id")) ||
    !isText(f.get("name")) ||
    f.get("active") !== true
  ) {
    return null;
  }
  return { id: f.get("id") as string, name: f.get("name") as string };
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

export type Option = { readonly value: string; readonly label: string };

export type RequestSummary = {
  readonly id: string;
  readonly jurisdiction: string;
  readonly practiceArea: string;
  readonly kind: RequestKind;
  readonly origin: RequestOrigin;
  readonly state: RequestState;
  readonly submittedAt: string | null;
  readonly updatedAt: string;
  readonly complete: boolean;
  readonly lastMessage: string | null;
  // DEV-001 release 4: the pair the request concerns and, for filling it in
  // where it is listed, its own saved details and the requirements it was
  // last saved with (the attorney's own request, as the request page reads
  // it).
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly statement: string | null;
  readonly answers: Readonly<Record<string, string>>;
  readonly acknowledgedKeys: readonly string[];
  readonly subcategoryIds: readonly string[];
  readonly requirements: Requirements | null;
  // DEV-001 release 4 (pass 15c): whether the request's jurisdiction is on
  // the waitlist (Rosuno is not open there yet: the database refuses to
  // send a request there, an application draft included).
  readonly waitlist: boolean;
};

export type JurisdictionRestriction = {
  readonly id: string;
  readonly name: string;
  readonly waitlist: boolean;
  // DEV-001 release 5, pass 16b: Rosuno is paused there (restricted or
  // suspended), from the same lifecycle state; requests there are not
  // offered after approval, and approved areas there are kept as they are.
  readonly paused?: boolean;
};

export type PracticeAreaOverview =
  | Refusal
  | {
      readonly status: "ready";
      readonly stage: ProfileState;
      readonly memberships: readonly Membership[];
      readonly requests: readonly RequestSummary[];
      readonly jurisdictions: readonly JurisdictionRestriction[];
      readonly practiceAreas: readonly Option[];
      readonly subcategories: readonly Subcategory[];
      readonly canRequest: boolean;
      // DEV-001 hosted E2E r116 O-f: the jurisdiction and practice-area
      // pairs a new practice-area request cannot be started for.
      readonly startBlocked: readonly StartBlockedPair[];
    };

export type StartBlockedPair = {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
};

// DEV-001 hosted E2E r116 O-f: the pairs "Request a practice area" must not
// offer, exactly those the database refuses to start an area request for:
// a membership already approved (or suspended), or an open area request
// (a draft, or one submitted, under review or waiting for information).
// The database still decides on every submission.
export function startBlockedPairs(
  memberships: readonly Pick<
    Membership,
    "jurisdictionId" | "practiceAreaId" | "status"
  >[],
  requests: readonly Pick<
    PracticeAreaRequest,
    "jurisdictionId" | "practiceAreaId" | "kind" | "state"
  >[],
): readonly StartBlockedPair[] {
  const pairs = new Map<string, StartBlockedPair>();
  const add = (jurisdictionId: string, practiceAreaId: string) =>
    pairs.set(
      `${jurisdictionId}:${practiceAreaId}`,
      Object.freeze({ jurisdictionId, practiceAreaId }),
    );
  for (const m of memberships) {
    if (m.status === "authorised" || m.status === "suspended") {
      add(m.jurisdictionId, m.practiceAreaId);
    }
  }
  for (const r of requests) {
    if (r.kind === "area" && OPEN_REQUEST_STATES.includes(r.state)) {
      add(r.jurisdictionId, r.practiceAreaId);
    }
  }
  return Object.freeze([...pairs.values()]);
}

// DEV-001 hosted E2E r116 O-f: the practice areas "Request a practice area"
// offers: those a request can still be started for in the chosen
// jurisdiction, or, before one is chosen (and without script), in at least
// one of the attorney's jurisdictions.
export function startableAreas(
  practiceAreas: readonly Option[],
  jurisdictions: readonly Option[],
  blocked: readonly StartBlockedPair[],
  jurisdiction: string,
): readonly Option[] {
  const isBlocked = (j: string, a: string) =>
    blocked.some((p) => p.jurisdictionId === j && p.practiceAreaId === a);
  const among = jurisdictions.some((j) => j.value === jurisdiction)
    ? [jurisdiction]
    : jurisdictions.map((j) => j.value);
  return practiceAreas.filter((a) => among.some((j) => !isBlocked(j, a.value)));
}

// Whether a new request can be started in this stage (applicant or
// approved; never while the application is under review).
export function canStartRequest(stage: ProfileState): boolean {
  return stage === "applicant" || stage === "approved";
}

export async function resolvePracticeAreaOverview(
  sources: PracticeAreaSources,
): Promise<PracticeAreaOverview> {
  try {
    const context = await contextOf(sources);
    if ("status" in context) {
      return context;
    }
    const { reads, profile } = context;
    const directory = await portFrom(sources.directory);
    if (directory === null) {
      return UNAVAILABLE;
    }
    const [memberships, requests, areas, subcategories, licenses, names] =
      await Promise.all([
        readAll(() => reads.standing(), readMembership),
        ownRequests(context),
        readAll(() => reads.practiceAreas(), namedOf),
        readAll(() => reads.subcategories(), readSubcategory),
        readAll(
          () => reads.licensesOf(profile.id),
          (row) => {
            const f = readExact(row, ["jurisdiction_id"]);
            return f !== null && isUuid(f.get("jurisdiction_id"))
              ? (f.get("jurisdiction_id") as string)
              : null;
          },
        ),
        readAll(
          () => directory.jurisdictions(),
          (row) => {
            const record = readJurisdiction(row);
            const f = readExact(row, ["id", "code", "name", "lifecycle_state"]);
            return record === null || f === null
              ? null
              : {
                  ...record,
                  waitlist: f.get("lifecycle_state") === "waitlist",
                  // DEV-001 pass 16b: restricted or suspended.
                  paused:
                    f.get("lifecycle_state") === "restricted" ||
                    f.get("lifecycle_state") === "suspended",
                };
          },
        ),
      ]);
    if (
      memberships === null ||
      requests === null ||
      areas === null ||
      subcategories === null ||
      licenses === null ||
      names === null
    ) {
      return UNAVAILABLE;
    }
    const nameOf = new Map(names.map((j) => [j.id, j]));
    // DEV-001 release 4 (pass 15c): the supporting documents of each request
    // the attorney can still change whose requirements ask for one, counted
    // as the request page counts them (an available document; every listed
    // one while their stored state cannot be read), so a missing required
    // document makes the request unfinished. A list that cannot be read
    // leaves the count unknown, and the documents then decide nothing here
    // (as before); the database checks every request again on submission.
    const documentCounts = new Map<string, number>();
    await Promise.all(
      requests
        .filter(
          (request) =>
            request.requirements?.documentsRequired === true &&
            EDITABLE_REQUEST_STATES.includes(request.state),
        )
        .map(async (request) => {
          const listed = await readAll(
            () => reads.documentsOf(request.id),
            documentRowOf,
          );
          if (listed === null || listed.length > MAX_REQUEST_DOCUMENTS) {
            return;
          }
          const documents = await documentsWithState(reads, listed);
          documentCounts.set(
            request.id,
            documents.every((d) => d.state !== "unknown")
              ? documents.filter((d) => d.state === "available").length
              : documents.length,
          );
        }),
    );
    const areaOf = new Map(areas.map((a) => [a.id, a.name]));
    for (const m of memberships) {
      areaOf.set(m.practiceAreaId, m.practiceArea);
    }
    const jurisdictions = [...new Set(licenses)]
      .map((id) => nameOf.get(id))
      .filter((j) => j !== undefined)
      .map((j) =>
        Object.freeze({
          id: j.id,
          name: j.name,
          waitlist: j.waitlist,
          paused: j.paused,
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    const summaries = requests
      .map((request) => {
        const events: string | null = null;
        return Object.freeze({
          id: request.id,
          jurisdiction: nameOf.get(request.jurisdictionId)?.name ?? "—",
          practiceArea: areaOf.get(request.practiceAreaId) ?? "—",
          kind: request.kind,
          origin: request.origin,
          state: request.state,
          submittedAt: request.submittedAt,
          updatedAt: request.updatedAt,
          complete:
            completenessGaps(request.requirements, {
              statement: request.statement,
              answers: request.answers,
              acknowledgedKeys: request.acknowledgedKeys,
              documents: documentCounts.get(request.id) ?? 0,
            }).filter(
              (gap) =>
                gap.kind !== "documents" || documentCounts.has(request.id),
            ).length === 0,
          lastMessage: events,
          jurisdictionId: request.jurisdictionId,
          practiceAreaId: request.practiceAreaId,
          statement: request.statement,
          answers: request.answers,
          acknowledgedKeys: request.acknowledgedKeys,
          subcategoryIds: request.subcategoryIds,
          requirements: request.requirements,
          waitlist: nameOf.get(request.jurisdictionId)?.waitlist === true,
        });
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return Object.freeze({
      status: "ready",
      stage: profile.state,
      memberships: Object.freeze([...memberships]),
      requests: Object.freeze(summaries),
      jurisdictions: Object.freeze(jurisdictions),
      practiceAreas: Object.freeze(
        areas
          .map((a) => Object.freeze({ value: a.id, label: a.name }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      ),
      subcategories: Object.freeze(subcategories.filter((s) => s.active)),
      canRequest: canStartRequest(profile.state),
      startBlocked: startBlockedPairs(memberships, requests),
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type DocumentView = {
  readonly resourceId: string;
  readonly createdAt: string;
  // DEV-001 pass 6: the stored state, type and size, when readable.
  readonly state: DocumentState;
  readonly mimeType: ArtifactType | null;
  readonly byteSize: number | null;
};

export type PracticeAreaRequestView =
  | Refusal
  | { readonly status: "not-found" }
  | {
      readonly status: "ready";
      readonly stage: ProfileState;
      readonly request: PracticeAreaRequest;
      readonly jurisdiction: string;
      readonly practiceArea: string;
      readonly editable: boolean;
      readonly canSubmit: boolean;
      readonly canWithdraw: boolean;
      readonly events: readonly PracticeAreaEvent[];
      readonly subcategories: readonly Subcategory[];
      readonly documents: readonly DocumentView[];
      // DEV-001 pass 6: whether another document can be uploaded now (the
      // request is editable and below its requirements' maximum).
      readonly canUpload: boolean;
      readonly documentsMax: number;
      readonly gaps: readonly CompletenessGap[];
    };

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

function readDocumentResource(row: unknown): {
  readonly id: string;
  readonly state: DocumentState;
  readonly mimeType: ArtifactType | null;
  readonly byteSize: number | null;
} | null {
  const f = readExact(row, DOCUMENT_RESOURCE_COLUMNS);
  const state = f?.get("visibility_state");
  const mime = f?.get("mime_type");
  const size = f?.get("byte_size");
  if (
    f === null ||
    !isUuid(f.get("id")) ||
    typeof state !== "string" ||
    typeof mime !== "string" ||
    !Number.isSafeInteger(size)
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("id") as string,
    state: isOneOf(DOCUMENT_STATES, state) ? state : "unknown",
    mimeType: isOneOf(
      ["application/pdf", "image/png", "image/jpeg"] as const,
      mime,
    )
      ? mime
      : null,
    byteSize: size as number,
  });
}

// One listed document of a request (its resource and when it was linked),
// or null.
function documentRowOf(row: unknown): {
  readonly resourceId: string;
  readonly createdAt: string;
} | null {
  const f = readExact(row, DOCUMENT_COLUMNS);
  return f !== null &&
    isUuid(f.get("resource_id")) &&
    isTimestamp(f.get("created_at"))
    ? Object.freeze({
        resourceId: f.get("resource_id") as string,
        createdAt: f.get("created_at") as string,
      })
    : null;
}

// The documents with their stored state. Without a readable state every
// document is "unknown" (the page still lists them).
async function documentsWithState(
  reads: PracticeAreaReads,
  documents: readonly {
    readonly resourceId: string;
    readonly createdAt: string;
  }[],
): Promise<readonly DocumentView[]> {
  const read = reads.documentResourcesOf;
  const ids = documents.map((d) => d.resourceId);
  const rows =
    read === undefined || ids.length === 0 || ids.length > MAX_REQUEST_DOCUMENTS
      ? null
      : rowsOf(await attempt(() => read(ids)));
  const resources =
    rows === null || rows.length > ids.length
      ? null
      : readRows(rows, readDocumentResource);
  return Object.freeze(
    documents.map((d) => {
      const resource = resources?.find((r) => r.id === d.resourceId);
      return Object.freeze({
        resourceId: d.resourceId,
        createdAt: d.createdAt,
        state: resource?.state ?? "unknown",
        mimeType: resource?.mimeType ?? null,
        byteSize: resource?.byteSize ?? null,
      });
    }),
  );
}

export async function resolvePracticeAreaRequest(
  sources: PracticeAreaSources,
  requestId: unknown,
): Promise<PracticeAreaRequestView> {
  try {
    if (!isUuid(requestId)) {
      return NOT_FOUND;
    }
    const context = await contextOf(sources);
    if ("status" in context) {
      return context;
    }
    const overview = await resolvePracticeAreaOverview(sources);
    if (overview.status !== "ready") {
      return overview;
    }
    const requests = await ownRequests(context);
    if (requests === null) {
      return UNAVAILABLE;
    }
    const request = requests.find((r) => r.id === requestId);
    if (request === undefined) {
      return NOT_FOUND;
    }
    const [events, documents] = await Promise.all([
      readAll(() => context.reads.eventsOf(request.id), readEvent),
      readAll(() => context.reads.documentsOf(request.id), documentRowOf),
    ]);
    if (events === null || documents === null) {
      return UNAVAILABLE;
    }
    const summary = overview.requests.find((r) => r.id === request.id);
    const editable = EDITABLE_REQUEST_STATES.includes(request.state);
    // DEV-001 pass 6: an available document counts toward completeness (as
    // the database's submission check counts it), and every document not
    // rejected counts toward the maximum (as the begin function counts it).
    const listed = await documentsWithState(context.reads, documents);
    const known = listed.every((d) => d.state !== "unknown");
    const available = known
      ? listed.filter((d) => d.state === "available").length
      : listed.length;
    const occupied = listed.filter((d) => d.state !== "rejected").length;
    const documentsMax = request.requirements?.documentsMax ?? 0;
    const gaps = completenessGaps(request.requirements, {
      statement: request.statement,
      answers: request.answers,
      acknowledgedKeys: request.acknowledgedKeys,
      documents: available,
    });
    return Object.freeze({
      status: "ready",
      stage: context.profile.state,
      request,
      jurisdiction: summary?.jurisdiction ?? "—",
      practiceArea: summary?.practiceArea ?? "—",
      editable,
      canSubmit:
        (request.state === "information_requested" ||
          (request.state === "draft" &&
            request.origin === "supplemental" &&
            context.profile.state === "approved")) &&
        gaps.length === 0,
      canWithdraw: OPEN_REQUEST_STATES.includes(request.state),
      events: Object.freeze(
        [...events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)),
      ),
      subcategories: Object.freeze(
        overview.subcategories.filter(
          (s) =>
            s.practiceAreaId === request.practiceAreaId &&
            (request.kind === "area" || s.approvalRequired),
        ),
      ),
      documents: listed,
      canUpload:
        editable &&
        known &&
        documentsMax > 0 &&
        occupied < documentsMax &&
        listed.length < MAX_REQUEST_DOCUMENTS,
      documentsMax,
      gaps,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export type PracticeAreaActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly outcome: PracticeAreaOutcome | "unknown";
      readonly requestId: string | null;
    }
  | {
      readonly status: "invalid";
      readonly errors: Readonly<Record<string, readonly string[]>>;
    }
  // DEV-001 pass 6: a supporting document's upload or opening.
  | {
      readonly status: "document";
      readonly result: "uploaded" | "upload_failed" | "not_available" | "held";
    }
  | { readonly status: "download"; readonly url: string }
  // DEV-001 release 4: several practice areas requested at once, each with
  // its own result (the draft's, then its submission's when one is made).
  | {
      readonly status: "batch";
      readonly results: readonly BatchResult[];
    }
  | Refusal
  | StepUpRequired;

export type BatchResult = {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly saved: PracticeAreaOutcome | "unknown" | "unavailable";
  readonly submitted: PracticeAreaOutcome | "unknown" | "unavailable" | null;
  readonly requestId: string | null;
};

export const INITIAL_PRACTICE_AREA_STATE: PracticeAreaActionState =
  Object.freeze({ status: "idle" });

function outcomeState(
  answer: PracticeAreaAnswer,
  fallbackRequest: string | null = null,
): PracticeAreaActionState {
  if (answer.kind === "outcome") {
    return Object.freeze({
      status: "outcome",
      outcome: answer.outcome,
      requestId: answer.requestId ?? fallbackRequest,
    });
  }
  if (answer.kind === "rejected") {
    return UNAVAILABLE;
  }
  return Object.freeze({
    status: "outcome",
    outcome: "unknown",
    requestId: fallbackRequest,
  });
}

function invalid(
  errors: Record<string, readonly string[]>,
): PracticeAreaActionState {
  return Object.freeze({ status: "invalid", errors: Object.freeze(errors) });
}

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1 || typeof values[0] !== "string") {
    return null;
  }
  return values[0];
}

function uuidsOf(formData: FormData, name: string): string[] | null {
  const values = formData.getAll(name);
  if (values.length > SUBCATEGORY_MAX || values.some((v) => !isUuid(v))) {
    return null;
  }
  return [...new Set(values as string[])];
}

async function writesOf(
  sources: PracticeAreaSources,
): Promise<{ context: Context; writes: PracticeAreaWrites } | Refusal> {
  const context = await contextOf(sources);
  if ("status" in context) {
    return context;
  }
  const writes = await portFrom(sources.writes);
  if (writes === null) {
    return UNAVAILABLE;
  }
  return { context, writes };
}

async function ownRequest(
  context: Context,
  formData: FormData,
): Promise<PracticeAreaRequest | Refusal | null> {
  const id = single(formData, "request");
  if (!isUuid(id)) {
    return null;
  }
  const requests = await ownRequests(context);
  if (requests === null) {
    return UNAVAILABLE;
  }
  return requests.find((r) => r.id === id) ?? DENIED;
}

// Starts a request: a new draft for a licensed jurisdiction and an active
// practice area (kind area), or for one approval-required subcategory of an
// approved membership (kind subcategories).
export async function startPracticeAreaRequest(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const overview = await resolvePracticeAreaOverview(sources);
    if (overview.status !== "ready") {
      return overview;
    }
    const kind = single(formData, "kind") ?? "area";
    if (!isOneOf(REQUEST_KINDS, kind)) {
      return invalid({ kind: ["Choose what to request."] });
    }
    const jurisdiction = single(formData, "jurisdiction");
    const area = single(formData, "practice_area");
    const errors: Record<string, string[]> = {};
    if (
      jurisdiction === null ||
      !overview.jurisdictions.some((j) => j.id === jurisdiction)
    ) {
      errors.jurisdiction = ["Choose a jurisdiction where you hold a licence."];
    }
    if (
      area === null ||
      !overview.practiceAreas.some((a) => a.value === area)
    ) {
      errors.practice_area = ["Choose a practice area."];
    }
    let subcategories: string[] = [];
    if (kind === "subcategories") {
      const chosen = uuidsOf(formData, "subcategory");
      if (
        chosen === null ||
        chosen.length === 0 ||
        !chosen.every((id) =>
          overview.subcategories.some(
            (s) =>
              s.id === id && s.practiceAreaId === area && s.approvalRequired,
          ),
        )
      ) {
        errors.subcategory = ["Choose a specialization that needs review."];
      } else {
        subcategories = chosen;
      }
    }
    if (Object.keys(errors).length > 0) {
      return invalid(errors);
    }
    return outcomeState(
      await ready.writes.save({
        requestId: null,
        expectedUpdatedAt: null,
        jurisdictionId: jurisdiction as string,
        practiceAreaId: area as string,
        kind,
        statement: null,
        answers: {},
        acknowledgedKeys: [],
        subcategoryIds: subcategories,
      }),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 release 4 (UX plan WP2): several practice areas at once, from the
// catalog picker: each chosen jurisdiction and practice area (a pair the
// database would not refuse to start: never one already approved, suspended
// or with an open request), with its chosen specializations (active ones of
// that area) and an optional statement. Each pair is one draft through the
// existing attorney_save_practice_area_request, in order, and, for an
// approved attorney (a supplemental request), then submitted through the
// existing attorney_submit_practice_area_request at the version the save
// answered (an application draft goes with the application instead). Every
// pair answers its own outcome; one pair's refusal never stops the others,
// and each approval stays separate: the database decides each request on
// its own.
export const MAX_BATCH_AREAS = 20;

export async function startPracticeAreaRequests(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const overview = await resolvePracticeAreaOverview(sources);
    if (overview.status !== "ready") {
      return overview;
    }
    if (!overview.canRequest) {
      return outcomeState({
        kind: "outcome",
        outcome: "locked",
        requestId: null,
        updatedAt: null,
      });
    }
    const raw = formData.getAll("area");
    if (
      raw.length === 0 ||
      raw.length > MAX_BATCH_AREAS ||
      raw.some((value) => typeof value !== "string")
    ) {
      return invalid({ area: ["Choose at least one practice area."] });
    }
    const pairs = [...new Set(raw as string[])].map((value) => {
      const [jurisdictionId, practiceAreaId, extra] = value.split(":");
      return { value, jurisdictionId, practiceAreaId, extra };
    });
    const errors: Record<string, string[]> = {};
    const chosen: {
      readonly jurisdictionId: string;
      readonly practiceAreaId: string;
      readonly statement: string | null;
      readonly subcategoryIds: string[];
    }[] = [];
    for (const pair of pairs) {
      if (
        pair.extra !== undefined ||
        !overview.jurisdictions.some((j) => j.id === pair.jurisdictionId) ||
        !overview.practiceAreas.some((a) => a.value === pair.practiceAreaId) ||
        overview.startBlocked.some(
          (b) =>
            b.jurisdictionId === pair.jurisdictionId &&
            b.practiceAreaId === pair.practiceAreaId,
        )
      ) {
        errors.area = ["One of the chosen practice areas can’t be requested."];
        continue;
      }
      const subcategories = uuidsOf(formData, `subcategory.${pair.value}`);
      if (
        subcategories === null ||
        !subcategories.every((id) =>
          overview.subcategories.some(
            (s) => s.id === id && s.practiceAreaId === pair.practiceAreaId,
          ),
        )
      ) {
        errors[`subcategory.${pair.value}`] = [
          "Choose at most 20 specializations of this area.",
        ];
        continue;
      }
      const statementRaw = single(formData, `statement.${pair.value}`) ?? "";
      const statement = statementRaw.trim() === "" ? null : statementRaw.trim();
      if (statement !== null && statement.length > STATEMENT_MAX) {
        errors[`statement.${pair.value}`] = [
          `Use at most ${STATEMENT_MAX} characters.`,
        ];
        continue;
      }
      chosen.push({
        jurisdictionId: pair.jurisdictionId,
        practiceAreaId: pair.practiceAreaId,
        statement,
        subcategoryIds: subcategories,
      });
    }
    if (Object.keys(errors).length > 0) {
      return invalid(errors);
    }
    const supplemental = overview.stage === "approved";
    const results: BatchResult[] = [];
    for (const pair of chosen) {
      const saved = await ready.writes.save({
        requestId: null,
        expectedUpdatedAt: null,
        jurisdictionId: pair.jurisdictionId,
        practiceAreaId: pair.practiceAreaId,
        kind: "area",
        statement: pair.statement,
        answers: {},
        acknowledgedKeys: [],
        subcategoryIds: pair.subcategoryIds,
      });
      const savedOutcome =
        saved.kind === "outcome"
          ? saved.outcome
          : saved.kind === "rejected"
            ? "unavailable"
            : "unknown";
      let submitted: BatchResult["submitted"] = null;
      if (
        supplemental &&
        saved.kind === "outcome" &&
        saved.outcome === "created" &&
        saved.requestId !== null &&
        saved.updatedAt !== null
      ) {
        const answer = await ready.writes.submit(
          saved.requestId,
          saved.updatedAt,
        );
        submitted =
          answer.kind === "outcome"
            ? answer.outcome
            : answer.kind === "rejected"
              ? "unavailable"
              : "unknown";
      }
      results.push(
        Object.freeze({
          jurisdictionId: pair.jurisdictionId,
          practiceAreaId: pair.practiceAreaId,
          saved: savedOutcome,
          submitted,
          requestId: saved.kind === "outcome" ? saved.requestId : null,
        }),
      );
    }
    return Object.freeze({ status: "batch", results: Object.freeze(results) });
  } catch {
    return UNAVAILABLE;
  }
}

// Saves an editable request's supporting information: the statement, the
// answers to its configured questions (only those, within each maximum), its
// acknowledgments and its subcategories. The key of the request is the
// stored one.
export async function savePracticeAreaRequest(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const request = await ownRequest(ready.context, formData);
    if (request === null) {
      return UNAVAILABLE;
    }
    if ("status" in request) {
      return request;
    }
    if (!EDITABLE_REQUEST_STATES.includes(request.state)) {
      return outcomeState(
        {
          kind: "outcome",
          outcome: "locked",
          requestId: request.id,
          updatedAt: null,
        },
        request.id,
      );
    }
    const errors: Record<string, string[]> = {};
    const statementRaw = single(formData, "statement") ?? "";
    const statement = statementRaw.trim() === "" ? null : statementRaw.trim();
    if (statement !== null && statement.length > STATEMENT_MAX) {
      errors.statement = [`Use at most ${STATEMENT_MAX} characters.`];
    }
    const answers: Record<string, string> = {};
    for (const question of request.requirements?.questions ?? []) {
      const value = (single(formData, `answer.${question.key}`) ?? "").trim();
      if (value === "") {
        continue;
      }
      if (value.length > question.maxLength) {
        errors[`answer.${question.key}`] = [
          `Use at most ${question.maxLength} characters.`,
        ];
        continue;
      }
      answers[question.key] = value;
    }
    const acknowledged = (request.requirements?.acknowledgments ?? [])
      .filter((a) => single(formData, `ack.${a.key}`) === "yes")
      .map((a) => a.key);
    const subcategories = uuidsOf(formData, "subcategory");
    if (subcategories === null) {
      errors.subcategory = ["Choose at most 20 specializations."];
    } else if (request.kind === "subcategories" && subcategories.length === 0) {
      errors.subcategory = ["Choose at least one specialization."];
    }
    if (Object.keys(errors).length > 0) {
      return invalid(errors);
    }
    return outcomeState(
      await ready.writes.save({
        requestId: request.id,
        expectedUpdatedAt: request.updatedAt,
        jurisdictionId: request.jurisdictionId,
        practiceAreaId: request.practiceAreaId,
        kind: request.kind,
        statement,
        answers,
        acknowledgedKeys: acknowledged,
        subcategoryIds: subcategories ?? [],
      }),
      request.id,
    );
  } catch {
    return UNAVAILABLE;
  }
}

async function versioned(
  sources: PracticeAreaSources,
  formData: unknown,
  call: (
    writes: PracticeAreaWrites,
    request: PracticeAreaRequest,
  ) => Promise<PracticeAreaAnswer>,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const request = await ownRequest(ready.context, formData);
    if (request === null) {
      return UNAVAILABLE;
    }
    if ("status" in request) {
      return request;
    }
    return outcomeState(await call(ready.writes, request), request.id);
  } catch {
    return UNAVAILABLE;
  }
}

// Submits a supplemental draft or a request returned for more information.
export function submitPracticeAreaRequest(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  return versioned(sources, formData, (writes, request) =>
    writes.submit(request.id, request.updatedAt),
  );
}

// Withdraws one of the attorney's own open requests.
export function withdrawPracticeAreaRequest(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  return versioned(sources, formData, (writes, request) =>
    writes.withdraw(request.id, request.updatedAt),
  );
}

// Selects or removes one ordinary subcategory (or removes an approved one) on
// one of the attorney's own approved memberships.
export async function setPracticeSubcategory(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const membership = single(formData, "membership");
    const subcategory = single(formData, "subcategory");
    const selected = single(formData, "selected");
    if (
      !isUuid(membership) ||
      !isUuid(subcategory) ||
      (selected !== "yes" && selected !== "no")
    ) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const memberships = await readAll(
      () => ready.context.reads.standing(),
      readMembership,
    );
    if (memberships === null) {
      return UNAVAILABLE;
    }
    if (!memberships.some((m) => m.id === membership)) {
      return DENIED;
    }
    return outcomeState(
      await ready.writes.setSubcategory(
        membership,
        subcategory,
        selected === "yes",
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Supporting documents (DEV-001 pass 6)
// ---------------------------------------------------------------------------

const DOCUMENT_ERROR = Object.freeze({
  document: Object.freeze(["Choose a PDF, PNG or JPEG file of at most 1 MB."]),
});

const documentState = (
  result: "uploaded" | "upload_failed" | "not_available" | "held",
): PracticeAreaActionState => Object.freeze({ status: "document", result });

const lockedState = (requestId: string): PracticeAreaActionState =>
  outcomeState(
    { kind: "outcome", outcome: "locked", requestId, updatedAt: null },
    requestId,
  );

// Uploads one supporting document to one of the attorney's own editable
// requests: the file is checked by its own bytes (PDF, PNG or JPEG, at most
// 1 MB), the database starts a pending resource linked to the request (it
// checks ownership, state and the requirements' maximum again), the bytes
// are stored at that resource's own private path, and the upload is
// completed; anything short of completion marks it rejected, so nothing is
// ever listed as available that was not stored and confirmed.
export async function uploadPracticeAreaDocument(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const field = uploadFieldOf(formData, "document");
    if (field.kind !== "file") {
      return invalid(DOCUMENT_ERROR);
    }
    const bytes = await bytesOf(field.file);
    if (bytes === "empty" || bytes === "too-large") {
      return invalid(DOCUMENT_ERROR);
    }
    const type = artifactTypeOf(bytes);
    if (type === null) {
      return invalid(DOCUMENT_ERROR);
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const request = await ownRequest(ready.context, formData);
    if (request === null) {
      return UNAVAILABLE;
    }
    if ("status" in request) {
      return request;
    }
    if (!EDITABLE_REQUEST_STATES.includes(request.state)) {
      return lockedState(request.id);
    }
    const begin = ready.writes.beginDocument;
    const calls =
      sources.resources === undefined
        ? null
        : await portFrom(sources.resources);
    const contentDigest =
      sources.digest === undefined
        ? null
        : await digestOf(sources.digest, bytes);
    if (begin === undefined || calls === null || contentDigest === null) {
      return UNAVAILABLE;
    }
    const begun = resourceOutcomeOf(
      await attempt(() =>
        begin({
          requestId: request.id,
          mimeType: type,
          byteSize: bytes.length,
          contentDigest,
        }),
      ),
      BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES,
    );
    if (begun === "rejected") {
      return UNAVAILABLE;
    }
    if (begun === "unknown") {
      return outcomeState({ kind: "unreadable" }, request.id);
    }
    switch (begun.outcome) {
      case "created":
        break;
      case "invalid":
        return invalid(DOCUMENT_ERROR);
      case "denied":
        return DENIED;
      default:
        return lockedState(request.id);
    }
    if (!isUuid(begun.value)) {
      return outcomeState({ kind: "unreadable" }, request.id);
    }
    const storage =
      sources.storage === undefined ? null : await portFrom(sources.storage);
    const completion = await storeAndComplete(
      calls,
      storage,
      begun.value,
      bytes,
      type,
    );
    switch (completion) {
      case "available":
        return documentState("uploaded");
      case "not_editable":
        return lockedState(request.id);
      case "denied":
        return DENIED;
      case "unknown":
        return outcomeState({ kind: "unreadable" }, request.id);
      default:
        return documentState("upload_failed");
    }
  } catch {
    return UNAVAILABLE;
  }
}

// Detaches one document from one of the attorney's own editable requests
// (the link only; the stored resource and its history stay).
export async function detachPracticeAreaDocument(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = single(formData, "resource");
    if (!isUuid(resourceId)) {
      return UNAVAILABLE;
    }
    const ready = await writesOf(sources);
    if (!("writes" in ready)) {
      return ready;
    }
    const request = await ownRequest(ready.context, formData);
    if (request === null) {
      return UNAVAILABLE;
    }
    if ("status" in request) {
      return request;
    }
    const detach = ready.writes.detachDocument;
    if (detach === undefined) {
      return UNAVAILABLE;
    }
    return outcomeState(await detach(request.id, resourceId), request.id);
  } catch {
    return UNAVAILABLE;
  }
}

// Opens one of the attorney's own supporting documents: the database
// authorizes the exact resource for the caller (the owner at aal2) and only
// then is a short-lived download address signed for its own path.
export async function openPracticeAreaDocument(
  sources: PracticeAreaSources,
  formData: unknown,
): Promise<PracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = single(formData, "resource");
    if (!isUuid(resourceId)) {
      return UNAVAILABLE;
    }
    const context = await contextOf(sources);
    if ("status" in context) {
      return context;
    }
    const calls =
      sources.resources === undefined
        ? null
        : await portFrom(sources.resources);
    if (calls === null || sources.storage === undefined) {
      return UNAVAILABLE;
    }
    const access = await signedAccess(
      calls,
      sources.storage,
      resourceId,
      "practice_area_document",
      "attachment",
    );
    switch (access.kind) {
      case "url":
        return Object.freeze({ status: "download", url: access.url });
      case "not-available":
        return documentState("not_available");
      case "held":
        return documentState("held");
      case "refused":
        return DENIED;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// Whether the application can be submitted with its practice areas: at
// least one application draft, every one complete (DEV-001 pass 5; the
// application layer's rule, the database checks each draft again), or, for
// an application returned for more information, a membership already
// requested or decided.
export type ApplicationAreas =
  | { readonly status: "ready" }
  | {
      readonly status: "incomplete";
      readonly drafts: readonly RequestSummary[];
    }
  | { readonly status: "none" }
  | Refusal;

export function applicationAreasFrom(
  overview: PracticeAreaOverview,
): ApplicationAreas {
  if (overview.status !== "ready") {
    return overview;
  }
  const drafts = overview.requests.filter(
    (r) => r.state === "draft" && r.origin === "application",
  );
  const incomplete = drafts.filter((r) => !r.complete);
  if (incomplete.length > 0) {
    return Object.freeze({
      status: "incomplete",
      drafts: Object.freeze(incomplete),
    });
  }
  if (
    drafts.length > 0 ||
    overview.memberships.some(
      (m) => m.status === "requested" || m.status === "authorised",
    )
  ) {
    return Object.freeze({ status: "ready" });
  }
  return Object.freeze({ status: "none" });
}

// DEV-001 release 4 (pass 15c): the application drafts in a jurisdiction
// that is on the waitlist; the database refuses to send any of them with
// the application (the whole submission answers invalid), so the steps say
// so before submission. Empty when the overview could not be read.
export function waitlistedDraftsOf(
  overview: PracticeAreaOverview,
): readonly RequestSummary[] {
  return overview.status !== "ready"
    ? Object.freeze([])
    : Object.freeze(
        overview.requests.filter(
          (r) =>
            r.state === "draft" && r.origin === "application" && r.waitlist,
        ),
      );
}

export async function applicationAreasOf(
  sources: PracticeAreaSources,
): Promise<ApplicationAreas> {
  return applicationAreasFrom(await resolvePracticeAreaOverview(sources));
}
