// Client intake (P5-001, M5 first slice).
//
// Provider-neutral and injectable: each request hands in its own ports.
// Every read and change first asks the unchanged Security Shell for the
// client principal context, then establishes afresh, on the server, the
// trusted session subject, a fresh Auth read of that account with a
// confirmed email, the account's one active Rosuno User, and that User's own
// Client Profile. Nothing the browser sends chooses an identity, User,
// profile, lifecycle state, or authority: a submitted Intake id only names
// which of the client's own Intakes to act on, the expected revision is a
// stale-page token, and the version choice is one of exactly two named
// options (the draft's own version, or the current one) that the server
// resolves itself.
//
// Intake content is append-only: each save is one immutable revision, and
// nothing here edits, deletes, or reinterprets an earlier one. Questions and
// limits are read from the published, immutable question-set versions; this
// module holds no question wording, choice, or limit of its own. Every change
// is one call of one client database function through the request's own
// authenticated session; the database decides again, on locked rows and for
// the session's own identity, and only its own answer is reported. Category
// and jurisdiction answers are the client's statements: nothing here
// classifies, routes, decides eligibility, or decides which law applies.
//
// MVP-001 S3 part 2. The Intake view also shows the AI suggestions presented
// on the Intake (PS section 13; read under the own-row policy), lets the
// client confirm or reject each one once, and pre-fills the form with a
// confirmed suggestion of the current revision: canonical content changes
// only when the client saves (MB section 102). The routing category is the
// practice area the client saved, shown as theirs; a missing or "not sure"
// category is shown as unresolved, never guessed, and no attorney is named.
// Post-submission changes go to the database's change seam, which answers
// that they are not yet available while gate D-3 is open.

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
  readRows,
} from "./professional-records.ts";
import {
  answersProblem,
  carryOver,
  characterCount,
  NOT_SURE,
  readQuestionSet,
  type AnswerProblem,
  type Answers,
  type AnswerValue,
  type Definition,
  type QuestionSet,
} from "./intake-question-set.ts";
import {
  authorize,
  type CapabilitySource,
  type PrincipalContextSource,
  type SecurityRequirement,
} from "./security.ts";
import type { ServerSessionSource } from "./session.ts";

export { QUESTION_SET_COLUMNS } from "./intake-question-set.ts";

export const CLIENT_PROFILE_COLUMNS = "id, user_id";
export const INTAKE_COLUMNS = "id, client_id, state, created_at, closed_at";
// DEV-001 pass 10 (PASS3 C-INT-2): with the latest version's practice area,
// so each listed legal matter is titled by it.
export const REVISION_SUMMARY_COLUMNS =
  "intake_id, revision_number, practice_area_id, created_at";
export const REVISION_COLUMNS =
  "intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers, created_at";
export const ASSESSMENT_COLUMNS =
  "jurisdiction_id, source_type, review_status, created_at";
// MVP-001 S3 part 2: the presented AI suggestions of an Intake.
export const SUGGESTION_COLUMNS =
  "id, suggestion_type, suggestion_value, model_reference, generated_at, presented_at, confirmed_at, rejected_at";
// The two TA section 30 permitted classes this slice suggests.
export const SUGGESTION_TYPES = Object.freeze([
  "practice_category",
  "potentially_relevant_jurisdictions",
] as const);
export type SuggestionType = (typeof SUGGESTION_TYPES)[number];
// DEV-001 release 6 (pass 18d): the client's matter form offers only the
// jurisdictions open for booking (client_intake_jurisdictions); a saved
// answer or suggestion naming another one stays valid and is named this way.
export const JURISDICTION_NOT_OFFERED =
  "A jurisdiction not open for booking now";

// The most jurisdictions one suggestion names (the database's own bound).
export const MAX_SUGGESTED_JURISDICTIONS = 10;
// The post-submission changes a client may ask for (gate D-3).
export const INTAKE_CHANGES = Object.freeze([
  "revise",
  "replace",
  "resume",
] as const);
export type IntakeChange = (typeof INTAKE_CHANGES)[number];

export const INTAKE_STATES = Object.freeze([
  "draft",
  "submitted",
  "active",
  "expired",
  "superseded",
  "closed",
] as const);

export type IntakeState = (typeof INTAKE_STATES)[number];

// Request-scoped, unprivileged reads under the database's own-row policies,
// keyed only by the verified account, User, Client Profile, and Intake, plus
// the two client catalog functions.
export type ClientIntakeReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly clientProfilesOf: (userId: string) => Promise<RowsResult>;
  // At most `count` of the client's Intakes, newest first, after skipping the
  // `offset` newest.
  readonly intakesOf: (
    clientId: string,
    offset: number,
    count: number,
  ) => Promise<RowsResult>;
  readonly intakeOf: (
    clientId: string,
    intakeId: string,
  ) => Promise<RowsResult>;
  // The one latest revision summary of an Intake, or none.
  readonly latestRevisionSummaryOf: (intakeId: string) => Promise<RowsResult>;
  readonly latestRevisionOf: (intakeId: string) => Promise<RowsResult>;
  readonly questionSets: () => Promise<RowsResult>;
  readonly assessmentsOf: (intakeId: string) => Promise<RowsResult>;
  readonly practiceAreas: () => Promise<RowsResult>;
  readonly jurisdictions: () => Promise<RowsResult>;
  // MVP-001 S3 part 2: the Intake's presented AI suggestions, newest first.
  readonly suggestionsOf: (intakeId: string) => Promise<RowsResult>;
};

export type RevisionInput = {
  readonly intakeId: string;
  readonly expectedRevision: number | null;
  readonly questionSetId: string;
  readonly practiceAreaId: string | null;
  readonly description: string | null;
  readonly answers: Answers;
};

// One write call's answer as the adapter reports it: the function's own
// outcome (with its identifier or revision number, when it returns one);
// "rejected" when the database raised an error inside the call, so nothing
// committed; or "unreadable" when the outcome is unknown.
export type CallAnswer =
  | {
      readonly kind: "answer";
      readonly outcome: string;
      readonly value: string | number | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export const CREATE_OUTCOMES = Object.freeze([
  "created",
  "rate_limited",
  "unavailable",
] as const);
export const SAVE_OUTCOMES = Object.freeze([
  "saved",
  "unchanged",
  "conflict",
  "version_not_allowed",
  "invalid",
  "not_editable",
  "rate_limited",
  "not_found",
  "unavailable",
] as const);
export const SUBMIT_OUTCOMES = Object.freeze([
  "submitted",
  "already_submitted",
  "conflict",
  "incomplete",
  "needs_update",
  "not_editable",
  "not_found",
  "unavailable",
] as const);
export const CLOSE_OUTCOMES = Object.freeze([
  "closed",
  "already_closed",
  "not_found",
  "unavailable",
] as const);
// MVP-001 S3 part 2: client_confirm_ai_suggestion, client_reject_ai_suggestion
// and client_request_intake_change.
export const CONFIRM_SUGGESTION_OUTCOMES = Object.freeze([
  "confirmed",
  "already_confirmed",
  "already_rejected",
  "not_found",
  "not_editable",
] as const);
export const REJECT_SUGGESTION_OUTCOMES = Object.freeze([
  "rejected",
  "already_rejected",
  "already_confirmed",
  "not_found",
  "not_editable",
] as const);
export const CHANGE_OUTCOMES = Object.freeze([
  "not_configured",
  "not_applicable",
  "expired",
  "not_found",
  "invalid",
] as const);

// Request-scoped write port: each call is one client database function run
// for the request's own authenticated session. None takes an actor, User, or
// Client Profile; the database derives the caller itself.
export type ClientIntakeWrites = {
  readonly createIntake: () => Promise<CallAnswer>;
  readonly saveRevision: (input: RevisionInput) => Promise<CallAnswer>;
  readonly submitIntake: (
    intakeId: string,
    expectedRevision: number | null,
  ) => Promise<CallAnswer>;
  readonly closeIntake: (intakeId: string) => Promise<CallAnswer>;
  // MVP-001 S3 part 2: one decision on a presented suggestion, and one
  // post-submission change request.
  readonly decideSuggestion: (
    suggestionId: string,
    decision: "confirm" | "reject",
  ) => Promise<CallAnswer>;
  readonly requestChange: (
    intakeId: string,
    change: IntakeChange,
  ) => Promise<CallAnswer>;
};

export type ClientIntakeSources = {
  readonly session: ServerSessionSource;
  // The trusted client principal source the Security Shell consults.
  readonly contexts: PrincipalContextSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<ClientIntakeReads | null>;
  readonly writes: () => Promise<ClientIntakeWrites | null>;
};

const CLIENT_REQUIREMENT: SecurityRequirement = Object.freeze({
  context: "client",
});

// No client intake operation requires a capability.
const NO_CAPABILITIES: CapabilitySource = Object.freeze({
  isGranted: async () => false,
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

type ClientContext = { readonly userId: string; readonly clientId: string };

// The verified client of the request, or a fixed refusal. The Security Shell
// decides the client context first; the Client Profile is then read only by
// the verified User id.
async function clientContextOf(
  sources: ClientIntakeSources,
  reads: ClientIntakeReads,
): Promise<ClientContext | Refusal> {
  const authorization = await authorize(
    {
      session: sources.session,
      contexts: sources.contexts,
      capabilities: NO_CAPABILITIES,
    },
    CLIENT_REQUIREMENT,
  );
  if (authorization.status === "unauthenticated") {
    return SIGN_IN_REQUIRED;
  }
  if (authorization.status === "forbidden") {
    return DENIED;
  }
  if (authorization.status !== "authorized") {
    return UNAVAILABLE;
  }
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const user = await activeUserOf(reads.usersOf, account.accountId);
  if (!("userId" in user)) {
    return user;
  }
  const profiles = rowsOf(
    await attempt(() => reads.clientProfilesOf(user.userId)),
  );
  if (profiles === null || profiles.length > 1) {
    return UNAVAILABLE;
  }
  if (profiles.length === 0) {
    return DENIED;
  }
  const profile = readExact(profiles[0], CLIENT_PROFILE_COLUMNS.split(", "));
  const clientId = profile?.get("id");
  if (!isUuid(clientId) || profile?.get("user_id") !== user.userId) {
    return UNAVAILABLE;
  }
  return { userId: user.userId, clientId };
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

type IntakeRecord = {
  readonly id: string;
  readonly clientId: string;
  readonly state: IntakeState;
  readonly createdAt: string;
  readonly closedAt: string | null;
};

function readIntake(row: unknown): IntakeRecord | null {
  const fields = readExact(row, INTAKE_COLUMNS.split(", "));
  if (fields === null) {
    return null;
  }
  const id = fields.get("id");
  const clientId = fields.get("client_id");
  const state = fields.get("state");
  const createdAt = fields.get("created_at");
  const closedAt = fields.get("closed_at");
  if (
    !isUuid(id) ||
    !isUuid(clientId) ||
    !isOneOf(INTAKE_STATES, state) ||
    !isTimestamp(createdAt) ||
    (closedAt !== null && !isTimestamp(closedAt))
  ) {
    return null;
  }
  return Object.freeze({
    id,
    clientId,
    state,
    createdAt,
    closedAt: closedAt as string | null,
  });
}

type RevisionSummary = {
  readonly intakeId: string;
  readonly revisionNumber: number;
  readonly practiceAreaId: string | null;
  readonly createdAt: string;
};

function readRevisionSummary(row: unknown): RevisionSummary | null {
  const fields = readExact(row, REVISION_SUMMARY_COLUMNS.split(", "));
  const intakeId = fields?.get("intake_id");
  const revisionNumber = fields?.get("revision_number");
  const practiceAreaId = fields?.get("practice_area_id");
  const createdAt = fields?.get("created_at");
  if (
    !isUuid(intakeId) ||
    !Number.isSafeInteger(revisionNumber) ||
    (revisionNumber as number) < 1 ||
    !(practiceAreaId === null || isUuid(practiceAreaId)) ||
    !isTimestamp(createdAt)
  ) {
    return null;
  }
  return Object.freeze({
    intakeId,
    revisionNumber: revisionNumber as number,
    practiceAreaId: practiceAreaId as string | null,
    createdAt,
  });
}

type RevisionRecord = RevisionSummary & {
  readonly questionSetId: string;
  readonly practiceAreaId: string | null;
  readonly description: string | null;
  readonly answers: Answers;
};

function readAnswerValue(value: unknown): AnswerValue | null {
  if (typeof value === "string") {
    return value;
  }
  if (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
  ) {
    return Object.freeze([...value]);
  }
  return null;
}

function readRevision(row: unknown): RevisionRecord | null {
  const fields = readExact(row, REVISION_COLUMNS.split(", "));
  if (fields === null) {
    return null;
  }
  const summary = readRevisionSummary({
    intake_id: fields.get("intake_id"),
    revision_number: fields.get("revision_number"),
    practice_area_id: fields.get("practice_area_id"),
    created_at: fields.get("created_at"),
  });
  const questionSetId = fields.get("question_set_id");
  const practiceAreaId = fields.get("practice_area_id");
  const description = fields.get("description");
  const raw = fields.get("structured_answers");
  if (
    summary === null ||
    !isUuid(questionSetId) ||
    (practiceAreaId !== null && !isUuid(practiceAreaId)) ||
    (description !== null && typeof description !== "string") ||
    raw === null ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    return null;
  }
  const answers: Record<string, AnswerValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    const read = readAnswerValue(value);
    if (read === null) {
      return null;
    }
    answers[key] = read;
  }
  return Object.freeze({
    ...summary,
    questionSetId,
    practiceAreaId: practiceAreaId as string | null,
    description: description as string | null,
    answers: Object.freeze(answers),
  });
}

export type CatalogEntry = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
};

function readPracticeAreaEntry(row: unknown): CatalogEntry | null {
  const fields = readExact(row, ["id", "code", "name", "active"]);
  const id = fields?.get("id");
  const code = fields?.get("code");
  const name = fields?.get("name");
  const active = fields?.get("active");
  return isUuid(id) &&
    typeof code === "string" &&
    typeof name === "string" &&
    name.trim() !== "" &&
    typeof active === "boolean"
    ? Object.freeze({ id, code, name, active })
    : null;
}

function readJurisdictionEntry(row: unknown): CatalogEntry | null {
  const fields = readExact(row, ["id", "code", "name"]);
  const id = fields?.get("id");
  const code = fields?.get("code");
  const name = fields?.get("name");
  return isUuid(id) &&
    typeof code === "string" &&
    typeof name === "string" &&
    name.trim() !== ""
    ? Object.freeze({ id, code, name, active: true })
    : null;
}

type Assessment = {
  readonly jurisdictionId: string;
  readonly sourceType: string;
  readonly reviewStatus: string | null;
};

function readAssessment(row: unknown): Assessment | null {
  const fields = readExact(row, ASSESSMENT_COLUMNS.split(", "));
  const jurisdictionId = fields?.get("jurisdiction_id");
  const sourceType = fields?.get("source_type");
  const reviewStatus = fields?.get("review_status");
  const createdAt = fields?.get("created_at");
  return isUuid(jurisdictionId) &&
    typeof sourceType === "string" &&
    (reviewStatus === null || typeof reviewStatus === "string") &&
    isTimestamp(createdAt)
    ? Object.freeze({
        jurisdictionId,
        sourceType,
        reviewStatus: reviewStatus as string | null,
      })
    : null;
}

// MVP-001 S3 part 2: one presented AI suggestion, read strictly against the
// database's own value shape. Its status is derived from its one decision.
export type SuggestionStatus = "pending" | "confirmed" | "rejected";

type SuggestionRecord = {
  readonly id: string;
  readonly type: SuggestionType;
  readonly practiceAreaId: string | null;
  readonly jurisdictionIds: readonly string[];
  readonly revisionNumber: number;
  readonly status: SuggestionStatus;
};

export function isRevisionNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

export function readSuggestedJurisdictions(
  value: unknown,
): readonly string[] | null {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > MAX_SUGGESTED_JURISDICTIONS ||
    !value.every(isUuid) ||
    new Set(value).size !== value.length
  ) {
    return null;
  }
  return Object.freeze([...value]);
}

function readSuggestion(row: unknown): SuggestionRecord | null {
  const fields = readExact(row, SUGGESTION_COLUMNS.split(", "));
  if (fields === null) {
    return null;
  }
  const id = fields.get("id");
  const type = fields.get("suggestion_type");
  const model = fields.get("model_reference");
  const confirmed = fields.get("confirmed_at");
  const rejected = fields.get("rejected_at");
  if (
    !isUuid(id) ||
    !isOneOf(SUGGESTION_TYPES, type) ||
    typeof model !== "string" ||
    model === "" ||
    !isTimestamp(fields.get("generated_at")) ||
    !isTimestamp(fields.get("presented_at")) ||
    (confirmed !== null && !isTimestamp(confirmed)) ||
    (rejected !== null && !isTimestamp(rejected)) ||
    (confirmed !== null && rejected !== null)
  ) {
    return null;
  }
  const status: SuggestionStatus =
    confirmed !== null
      ? "confirmed"
      : rejected !== null
        ? "rejected"
        : "pending";
  const value = fields.get("suggestion_value");
  if (type === "practice_category") {
    const shape = readExact(value, ["practice_area_id", "revision_number"]);
    const area = shape?.get("practice_area_id");
    const revisionNumber = shape?.get("revision_number");
    return isUuid(area) && isRevisionNumber(revisionNumber)
      ? Object.freeze({
          id,
          type,
          practiceAreaId: area,
          jurisdictionIds: Object.freeze([]),
          revisionNumber,
          status,
        })
      : null;
  }
  const shape = readExact(value, ["jurisdiction_ids", "revision_number"]);
  const jurisdictionIds = readSuggestedJurisdictions(
    shape?.get("jurisdiction_ids"),
  );
  const revisionNumber = shape?.get("revision_number");
  return jurisdictionIds !== null && isRevisionNumber(revisionNumber)
    ? Object.freeze({
        id,
        type,
        practiceAreaId: null,
        jurisdictionIds,
        revisionNumber,
        status,
      })
    : null;
}

function listOf<T>(
  result: unknown,
  reader: (row: unknown) => T | null,
): readonly T[] | null {
  const rows = rowsOf(result);
  return rows === null ? null : readRows(rows, reader);
}

// Every published version, newest first, or null when any is unreadable.
async function questionSetsOf(
  reads: ClientIntakeReads,
): Promise<readonly QuestionSet[] | null> {
  const sets = listOf(
    await attempt(() => reads.questionSets()),
    readQuestionSet,
  );
  if (sets === null) {
    return null;
  }
  return Object.freeze(
    [...sets].sort(
      (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
    ),
  );
}

async function ownIntakeOf(
  reads: ClientIntakeReads,
  context: ClientContext,
  intakeId: string,
): Promise<IntakeRecord | null | "unreadable"> {
  const intakes = listOf(
    await attempt(() => reads.intakeOf(context.clientId, intakeId)),
    readIntake,
  );
  if (intakes === null || intakes.length > 1) {
    return "unreadable";
  }
  const [intake] = intakes;
  if (intake === undefined) {
    return null;
  }
  return intake.id === intakeId && intake.clientId === context.clientId
    ? intake
    : "unreadable";
}

async function latestRevisionOf(
  reads: ClientIntakeReads,
  intakeId: string,
): Promise<RevisionRecord | null | "unreadable"> {
  const revisions = listOf(
    await attempt(() => reads.latestRevisionOf(intakeId)),
    readRevision,
  );
  if (revisions === null || revisions.length > 1) {
    return "unreadable";
  }
  const [revision] = revisions;
  if (revision === undefined) {
    return null;
  }
  return revision.intakeId === intakeId ? revision : "unreadable";
}

// ---------------------------------------------------------------------------
// Workspace view
// ---------------------------------------------------------------------------

export type IntakeSummary = {
  readonly id: string;
  readonly state: IntakeState;
  readonly createdAt: string;
  readonly lastSavedAt: string | null;
  readonly revisions: number;
  // DEV-001 pass 10 (PASS3 C-INT-2): the public name of the practice area
  // the latest saved version chose, from the client practice-area catalog;
  // null without one, or when the catalog cannot be read (the date titles
  // the matter then).
  readonly practiceArea: string | null;
};

export type WorkspaceView =
  | Refusal
  | {
      readonly status: "ready";
      // One page of the client's Intakes, newest first.
      readonly intakes: readonly IntakeSummary[];
      // Whether a published question set exists, so an Intake can start.
      readonly canStart: boolean;
      // Which page this is, how many Intakes a page holds, and the
      // neighbouring pages that hold Intakes (null when there is none), so
      // no Intake is ever left out without the page saying so.
      readonly page: number;
      readonly pageSize: number;
      readonly newerPage: number | null;
      readonly olderPage: number | null;
    };

// The workspace shows the client's Intakes one page at a time, at any number
// of Intakes, and reads each shown Intake's own latest revision summary.
export const WORKSPACE_PAGE_SIZE = 20;

// The page a request asks for: a plain decimal page number from 1 to
// 999999, or the first page for anything else.
export function workspacePageOf(value: unknown): number {
  return typeof value === "string" && /^[1-9][0-9]{0,5}$/.test(value)
    ? Number(value)
    : 1;
}

// The latest revision summary of one shown Intake: the summary, null when it
// has none, or "unreadable".
async function latestSummaryOf(
  reads: ClientIntakeReads,
  intakeId: string,
): Promise<RevisionSummary | null | "unreadable"> {
  const summaries = listOf(
    await attempt(() => reads.latestRevisionSummaryOf(intakeId)),
    readRevisionSummary,
  );
  if (
    summaries === null ||
    summaries.length > 1 ||
    summaries.some((summary) => summary.intakeId !== intakeId)
  ) {
    return "unreadable";
  }
  return summaries[0] ?? null;
}

export async function resolveClientWorkspace(
  sources: ClientIntakeSources,
  requestedPage?: unknown,
): Promise<WorkspaceView> {
  try {
    const page = workspacePageOf(requestedPage);
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await clientContextOf(sources, reads);
    if (!("clientId" in context)) {
      return context;
    }
    // One more than a page, so the page knows whether older Intakes exist.
    const asked = WORKSPACE_PAGE_SIZE + 1;
    const intakes = listOf(
      await attempt(() =>
        reads.intakesOf(
          context.clientId,
          (page - 1) * WORKSPACE_PAGE_SIZE,
          asked,
        ),
      ),
      readIntake,
    );
    if (
      intakes === null ||
      intakes.length > asked ||
      intakes.some((intake) => intake.clientId !== context.clientId)
    ) {
      return UNAVAILABLE;
    }
    const shown = [...intakes]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, WORKSPACE_PAGE_SIZE);
    const latest = await Promise.all(
      shown.map((intake) => latestSummaryOf(reads, intake.id)),
    );
    if (latest.includes("unreadable")) {
      return UNAVAILABLE;
    }
    const sets = await questionSetsOf(reads);
    if (sets === null) {
      return UNAVAILABLE;
    }
    // DEV-001 pass 10 (PASS3 C-INT-2): the practice areas' public names,
    // read once and only when a shown version chose one; an unreadable
    // catalog names none (the list is shown with its dates, as before).
    const summaries = latest as readonly (RevisionSummary | null)[];
    const areas = summaries.some(
      (summary) => summary !== null && summary.practiceAreaId !== null,
    )
      ? listOf(
          await attempt(() => reads.practiceAreas()),
          readPracticeAreaEntry,
        )
      : null;
    const view = shown.map((intake, index) => {
      const summary = summaries[index];
      const areaId = summary?.practiceAreaId ?? null;
      return Object.freeze({
        id: intake.id,
        state: intake.state,
        createdAt: intake.createdAt,
        lastSavedAt: summary?.createdAt ?? null,
        revisions: summary?.revisionNumber ?? 0,
        practiceArea:
          areaId === null
            ? null
            : (areas?.find((area) => area.id === areaId)?.name ?? null),
      });
    });
    return Object.freeze({
      status: "ready",
      intakes: Object.freeze(view),
      canStart: sets.length > 0,
      page,
      pageSize: WORKSPACE_PAGE_SIZE,
      newerPage: page > 1 ? page - 1 : null,
      olderPage: intakes.length > WORKSPACE_PAGE_SIZE ? page + 1 : null,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Intake view
// ---------------------------------------------------------------------------

export type Option = { readonly value: string; readonly label: string };

type QuestionViewBase = {
  readonly id: string;
  readonly field: string;
  readonly prompt: string;
  readonly help: string | null;
  readonly required: boolean;
};

export type QuestionView =
  | (QuestionViewBase & {
      readonly kind: "practice_area";
      readonly notSureLabel: string;
      readonly options: readonly Option[];
      // A practice-area id, "not_sure", or "" when unanswered.
      readonly value: string;
      readonly answerLabel: string | null;
    })
  | (QuestionViewBase & {
      readonly kind: "jurisdictions";
      readonly notSureLabel: string;
      readonly options: readonly Option[];
      // Jurisdiction ids, ["not_sure"], or [] when unanswered.
      readonly values: readonly string[];
      readonly answerLabels: readonly string[];
    })
  | (QuestionViewBase & {
      readonly kind: "single_choice";
      readonly choices: readonly Option[];
      readonly value: string;
      readonly answerLabel: string | null;
    });

// What the client stated about jurisdiction, for the suggestion wording.
export type JurisdictionStatement =
  | { readonly kind: "unanswered" }
  | { readonly kind: "not_sure" }
  | { readonly kind: "stated"; readonly names: readonly string[] };

// MVP-001 S3 part 2: one presented AI suggestion as the client sees it: what
// it suggests (catalog names only), whether it was decided, and whether it
// was made from the revision now saved.
export type SuggestionView = {
  readonly id: string;
  readonly type: SuggestionType;
  readonly names: readonly string[];
  readonly status: SuggestionStatus;
  readonly current: boolean;
  // The client may still confirm or reject it.
  readonly decidable: boolean;
};

// The routing category is the practice area the client saved: a client
// statement, never a classification. "not_sure" and "unanswered" are shown
// as unresolved, and nothing is chosen for the client; "none" means the
// questions ask for no category.
export type RoutingCategory =
  | { readonly kind: "category"; readonly name: string }
  | { readonly kind: "not_sure" }
  | { readonly kind: "unanswered" }
  | { readonly kind: "none" };

export type IntakeView =
  | Refusal
  | { readonly status: "not-found" }
  | {
      readonly status: "ready";
      readonly intakeId: string;
      readonly state: IntakeState;
      readonly editable: boolean;
      readonly closable: boolean;
      // Which version the form shows: the draft's own (governing) version,
      // or the current one after the client chose to move to it.
      readonly version: "governing" | "current";
      readonly versionKey: string;
      // The draft's own version is older than the current one.
      readonly updateAvailable: boolean;
      readonly latestRevision: number | null;
      readonly lastSavedAt: string | null;
      readonly questions: readonly QuestionView[];
      readonly description: {
        readonly prompt: string;
        readonly help: string | null;
        readonly required: boolean;
        readonly maxCharacters: number;
        readonly value: string;
      };
      readonly practiceArea: "selected" | "not_sure" | "unanswered";
      readonly jurisdiction: JurisdictionStatement;
      // The jurisdictions recorded as assessments (the client's statements
      // at submission, and suggestions the client confirmed), each once.
      readonly suggestedJurisdictions: readonly string[];
      // MVP-001 S3 part 2.
      readonly routing: RoutingCategory;
      readonly suggestions: readonly SuggestionView[];
      // A draft with saved content may ask for suggestions.
      readonly canRequestSuggestions: boolean;
      // The form fields filled in from a confirmed suggestion of the saved
      // revision; nothing is saved until the client saves.
      readonly prefilled: readonly ("practice_area" | "jurisdictions")[];
      // The post-submission changes the client may ask about (gate D-3).
      readonly changes: readonly IntakeChange[];
    };

export const QUESTION_FIELD_PREFIX = "q:";

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

function questionViews(
  definition: Definition,
  answers: Answers,
  practiceAreaId: string | null,
  areas: readonly CatalogEntry[],
  jurisdictions: readonly CatalogEntry[],
): readonly QuestionView[] {
  return Object.freeze(
    definition.questions.map((q): QuestionView => {
      const base = {
        id: q.id,
        field: `${QUESTION_FIELD_PREFIX}${q.id}`,
        prompt: q.prompt,
        help: q.help,
        required: q.required,
      };
      const answer = answers[q.id];
      if (q.kind === "practice_area") {
        const value = practiceAreaId ?? (answer === NOT_SURE ? NOT_SURE : "");
        const selected = areas.find((area) => area.id === practiceAreaId);
        return Object.freeze({
          ...base,
          kind: "practice_area",
          notSureLabel: q.notSureLabel,
          options: Object.freeze(
            areas
              .filter((area) => area.active || area.id === practiceAreaId)
              .map((area) =>
                Object.freeze({
                  value: area.id,
                  label: area.active
                    ? area.name
                    : `${area.name} (no longer offered)`,
                }),
              ),
          ),
          value,
          answerLabel:
            value === ""
              ? null
              : value === NOT_SURE
                ? q.notSureLabel
                : (selected?.name ?? null),
        });
      }
      if (q.kind === "jurisdictions") {
        const values =
          answer === NOT_SURE
            ? [NOT_SURE]
            : Array.isArray(answer)
              ? [...answer]
              : [];
        return Object.freeze({
          ...base,
          kind: "jurisdictions",
          notSureLabel: q.notSureLabel,
          options: Object.freeze(
            jurisdictions.map((j) =>
              Object.freeze({ value: j.id, label: j.name }),
            ),
          ),
          values: Object.freeze(values),
          answerLabels: Object.freeze(
            values.map((value) =>
              value === NOT_SURE
                ? q.notSureLabel
                : (jurisdictions.find((j) => j.id === value)?.name ??
                  JURISDICTION_NOT_OFFERED),
            ),
          ),
        });
      }
      const value = typeof answer === "string" ? answer : "";
      return Object.freeze({
        ...base,
        kind: "single_choice",
        choices: Object.freeze(
          q.choices.map((choice) =>
            Object.freeze({ value: choice.id, label: choice.label }),
          ),
        ),
        value,
        answerLabel:
          q.choices.find((choice) => choice.id === value)?.label ?? null,
      });
    }),
  );
}

async function catalogsOf(reads: ClientIntakeReads): Promise<{
  readonly areas: readonly CatalogEntry[];
  readonly jurisdictions: readonly CatalogEntry[];
} | null> {
  const areas = listOf(
    await attempt(() => reads.practiceAreas()),
    readPracticeAreaEntry,
  );
  const jurisdictions = listOf(
    await attempt(() => reads.jurisdictions()),
    readJurisdictionEntry,
  );
  return areas === null || jurisdictions === null
    ? null
    : { areas, jurisdictions };
}

export async function resolveIntake(
  sources: ClientIntakeSources,
  intakeId: unknown,
  showCurrentVersion: boolean,
): Promise<IntakeView> {
  try {
    if (!isUuid(intakeId)) {
      return NOT_FOUND;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await clientContextOf(sources, reads);
    if (!("clientId" in context)) {
      return context;
    }
    const intake = await ownIntakeOf(reads, context, intakeId);
    if (intake === "unreadable") {
      return UNAVAILABLE;
    }
    if (intake === null) {
      return NOT_FOUND;
    }
    const latest = await latestRevisionOf(reads, intakeId);
    const sets = await questionSetsOf(reads);
    const catalogs = await catalogsOf(reads);
    if (latest === "unreadable" || sets === null || catalogs === null) {
      return UNAVAILABLE;
    }
    const current = sets[0];
    const governing =
      latest === null
        ? null
        : (sets.find((set) => set.id === latest.questionSetId) ?? null);
    if (
      (latest !== null && governing === null) ||
      (latest === null && current === undefined)
    ) {
      return UNAVAILABLE;
    }
    const editable = intake.state === "draft";
    const updateAvailable =
      editable &&
      governing !== null &&
      current !== undefined &&
      governing.id !== current.id;
    const useCurrent = updateAvailable && showCurrentVersion;
    const shown = useCurrent ? current : (governing ?? current);
    if (shown === undefined) {
      return UNAVAILABLE;
    }
    const answers =
      latest === null
        ? {}
        : useCurrent && governing !== null
          ? carryOver(shown.definition, governing.definition, latest.answers)
          : latest.answers;
    let practiceAreaId = latest?.practiceAreaId ?? null;
    if (
      practiceAreaId !== null &&
      !shown.definition.questions.some((q) => q.kind === "practice_area")
    ) {
      practiceAreaId = null;
    }
    const savedQuestions = questionViews(
      shown.definition,
      answers,
      practiceAreaId,
      catalogs.areas,
      catalogs.jurisdictions,
    );
    const suggestionRecords = listOf(
      await attempt(() => reads.suggestionsOf(intakeId)),
      readSuggestion,
    );
    if (suggestionRecords === null) {
      return UNAVAILABLE;
    }
    // A confirmed suggestion of the saved revision fills in the form; the
    // client's saved content is unchanged until the client saves.
    const prefill = editable
      ? prefillOf(
          shown.definition,
          answers,
          practiceAreaId,
          suggestionRecords,
          latest?.revisionNumber ?? null,
          catalogs,
        )
      : null;
    const questions =
      prefill === null
        ? savedQuestions
        : questionViews(
            shown.definition,
            prefill.answers,
            prefill.practiceAreaId,
            catalogs.areas,
            catalogs.jurisdictions,
          );
    const areaQuestion = savedQuestions.find((q) => q.kind === "practice_area");
    const jurisdictionQuestion = savedQuestions.find(
      (q) => q.kind === "jurisdictions",
    );
    let suggested: readonly string[] = [];
    if (intake.state !== "draft") {
      const assessments = listOf(
        await attempt(() => reads.assessmentsOf(intakeId)),
        readAssessment,
      );
      if (assessments === null) {
        return UNAVAILABLE;
      }
      suggested = Object.freeze([
        ...new Set(
          assessments
            .filter(
              (a) =>
                a.sourceType === "client_statement" ||
                a.sourceType === "ai_suggestion",
            )
            .map(
              (a) =>
                catalogs.jurisdictions.find((j) => j.id === a.jurisdictionId)
                  ?.name ?? JURISDICTION_NOT_OFFERED,
            ),
        ),
      ]);
    }
    const jurisdictionStatement: JurisdictionStatement =
      jurisdictionQuestion?.kind !== "jurisdictions" ||
      jurisdictionQuestion.values.length === 0
        ? { kind: "unanswered" }
        : jurisdictionQuestion.values[0] === NOT_SURE
          ? { kind: "not_sure" }
          : { kind: "stated", names: jurisdictionQuestion.answerLabels };
    return Object.freeze({
      status: "ready",
      intakeId,
      state: intake.state,
      editable,
      closable: isOneOf(
        ["draft", "submitted", "active"] as const,
        intake.state,
      ),
      version: useCurrent ? "current" : "governing",
      versionKey: shown.versionKey,
      updateAvailable,
      latestRevision: latest?.revisionNumber ?? null,
      lastSavedAt: latest?.createdAt ?? null,
      questions,
      description: Object.freeze({
        prompt: shown.definition.description.prompt,
        help: shown.definition.description.help,
        required: shown.definition.description.required,
        maxCharacters: shown.definition.limits.descriptionMaxCharacters,
        value: latest?.description ?? "",
      }),
      practiceArea:
        areaQuestion?.kind !== "practice_area" || areaQuestion.value === ""
          ? "unanswered"
          : areaQuestion.value === NOT_SURE
            ? "not_sure"
            : "selected",
      jurisdiction: jurisdictionStatement,
      suggestedJurisdictions: suggested,
      routing: routingOf(governing ?? shown, latest, catalogs.areas),
      suggestions: Object.freeze(
        suggestionRecords.map((record) =>
          suggestionViewOf(
            record,
            latest?.revisionNumber ?? null,
            editable,
            catalogs,
          ),
        ),
      ),
      canRequestSuggestions: editable && latest !== null,
      prefilled: prefill === null ? Object.freeze([]) : prefill.fields,
      changes: changesOf(intake.state),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// --- MVP-001 S3 part 2: suggestions, routing, and post-submission changes --

type Catalogs = {
  readonly areas: readonly CatalogEntry[];
  readonly jurisdictions: readonly CatalogEntry[];
};

function suggestionViewOf(
  record: SuggestionRecord,
  latestRevision: number | null,
  editable: boolean,
  catalogs: Catalogs,
): SuggestionView {
  const names =
    record.type === "practice_category"
      ? [
          catalogs.areas.find((area) => area.id === record.practiceAreaId)
            ?.name ?? "Unknown",
        ]
      : record.jurisdictionIds.map(
          (id) =>
            catalogs.jurisdictions.find((j) => j.id === id)?.name ??
            JURISDICTION_NOT_OFFERED,
        );
  return Object.freeze({
    id: record.id,
    type: record.type,
    names: Object.freeze(names),
    status: record.status,
    current: record.revisionNumber === latestRevision,
    decidable: editable && record.status === "pending",
  });
}

// The form content with the newest confirmed suggestion of each type made
// from the saved revision filled in, or null when none applies. A suggested
// category replaces the category answer only while it is still offered;
// suggested jurisdictions are added to the stated ones (replacing "not
// sure"). Each applies only where the shown questions ask for it.
function prefillOf(
  definition: Definition,
  answers: Answers,
  practiceAreaId: string | null,
  records: readonly SuggestionRecord[],
  latestRevision: number | null,
  catalogs: Catalogs,
): {
  readonly answers: Answers;
  readonly practiceAreaId: string | null;
  readonly fields: readonly ("practice_area" | "jurisdictions")[];
} | null {
  if (latestRevision === null) {
    return null;
  }
  const confirmed = records.filter(
    (r) => r.status === "confirmed" && r.revisionNumber === latestRevision,
  );
  const fields: ("practice_area" | "jurisdictions")[] = [];
  const next: Record<string, AnswerValue> = { ...answers };
  let area = practiceAreaId;
  const areaQuestion = definition.questions.find(
    (q) => q.kind === "practice_area",
  );
  const category = confirmed.find((r) => r.type === "practice_category");
  if (
    areaQuestion !== undefined &&
    category?.practiceAreaId != null &&
    catalogs.areas.some((a) => a.id === category.practiceAreaId && a.active) &&
    category.practiceAreaId !== practiceAreaId
  ) {
    area = category.practiceAreaId;
    delete next[areaQuestion.id];
    fields.push("practice_area");
  }
  const placeQuestion = definition.questions.find(
    (q) => q.kind === "jurisdictions",
  );
  const places = confirmed.find(
    (r) => r.type === "potentially_relevant_jurisdictions",
  );
  if (
    placeQuestion !== undefined &&
    places !== undefined &&
    places.jurisdictionIds.every((id) =>
      catalogs.jurisdictions.some((j) => j.id === id),
    )
  ) {
    const stated = answers[placeQuestion.id];
    const current = Array.isArray(stated) ? [...stated] : [];
    const merged = [...new Set([...current, ...places.jurisdictionIds])];
    if (merged.length !== current.length || !Array.isArray(stated)) {
      next[placeQuestion.id] = Object.freeze(merged);
      fields.push("jurisdictions");
    }
  }
  return fields.length === 0
    ? null
    : {
        answers: Object.freeze(next),
        practiceAreaId: area,
        fields: Object.freeze(fields),
      };
}

// The routing category of the saved revision, under its governing version.
function routingOf(
  set: QuestionSet,
  latest: RevisionRecord | null,
  areas: readonly CatalogEntry[],
): RoutingCategory {
  const question = set.definition.questions.find(
    (q) => q.kind === "practice_area",
  );
  if (question === undefined) {
    return Object.freeze({ kind: "none" });
  }
  if (latest?.practiceAreaId != null) {
    const area = areas.find((a) => a.id === latest.practiceAreaId);
    return Object.freeze({ kind: "category", name: area?.name ?? "Unknown" });
  }
  return latest?.answers[question.id] === NOT_SURE
    ? Object.freeze({ kind: "not_sure" })
    : Object.freeze({ kind: "unanswered" });
}

function changesOf(state: IntakeState): readonly IntakeChange[] {
  if (state === "submitted" || state === "active") {
    return Object.freeze(["revise", "replace"] as const);
  }
  return state === "expired"
    ? Object.freeze(["resume"] as const)
    : Object.freeze([]);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type FieldErrors = Readonly<Record<string, readonly string[]>>;

export type ClientIntakeActionState =
  | { readonly status: "idle" }
  | { readonly status: "created"; readonly intakeId: string }
  | { readonly status: "saved"; readonly revision: number }
  | { readonly status: "unchanged" }
  | { readonly status: "invalid"; readonly fieldErrors: FieldErrors }
  | { readonly status: "conflict" }
  | { readonly status: "version-not-allowed" }
  | { readonly status: "not-editable" }
  | { readonly status: "rate-limited" }
  | { readonly status: "submitted" }
  | { readonly status: "already-submitted" }
  | { readonly status: "incomplete" }
  | { readonly status: "needs-update" }
  | { readonly status: "closed" }
  | { readonly status: "already-closed" }
  | { readonly status: "not-found" }
  | { readonly status: "outcome-unknown" }
  // MVP-001 S3 part 2: a decision on a presented suggestion, and a
  // post-submission change request.
  | { readonly status: "suggestion-confirmed" }
  | { readonly status: "suggestion-rejected" }
  | { readonly status: "already-decided" }
  | { readonly status: "change-not-configured" }
  | { readonly status: "change-not-applicable" }
  | { readonly status: "expired" }
  | Refusal;

export const INITIAL_CLIENT_INTAKE_STATE: ClientIntakeActionState =
  Object.freeze({ status: "idle" });

const fixed = <S extends ClientIntakeActionState["status"]>(status: S) =>
  Object.freeze({ status }) as { readonly status: S };

const STATES = Object.freeze({
  unchanged: fixed("unchanged"),
  conflict: fixed("conflict"),
  versionNotAllowed: fixed("version-not-allowed"),
  notEditable: fixed("not-editable"),
  rateLimited: fixed("rate-limited"),
  submitted: fixed("submitted"),
  alreadySubmitted: fixed("already-submitted"),
  incomplete: fixed("incomplete"),
  needsUpdate: fixed("needs-update"),
  closed: fixed("closed"),
  alreadyClosed: fixed("already-closed"),
  notFound: fixed("not-found"),
  outcomeUnknown: fixed("outcome-unknown"),
  suggestionConfirmed: fixed("suggestion-confirmed"),
  suggestionRejected: fixed("suggestion-rejected"),
  alreadyDecided: fixed("already-decided"),
  changeNotConfigured: fixed("change-not-configured"),
  changeNotApplicable: fixed("change-not-applicable"),
  expired: fixed("expired"),
});

function invalid(
  fieldErrors: Record<string, string[]>,
): ClientIntakeActionState {
  return Object.freeze({
    status: "invalid",
    fieldErrors: Object.freeze(
      Object.fromEntries(
        Object.entries(fieldErrors).map(([field, messages]) => [
          field,
          Object.freeze([...messages]),
        ]),
      ),
    ),
  });
}

function ownField(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

// One write call's answer, read strictly against the function's outcomes.
function answerOf<T extends string>(
  answer: unknown,
  outcomes: readonly T[],
): { readonly outcome: T; readonly value: unknown } | "rejected" | "unknown" {
  try {
    if (answer === null || typeof answer !== "object") {
      return "unknown";
    }
    const kind = ownField(answer, "kind");
    if (kind === "rejected") {
      return "rejected";
    }
    if (kind !== "answer") {
      return "unknown";
    }
    const outcome = ownField(answer, "outcome");
    return isOneOf(outcomes, outcome)
      ? { outcome, value: ownField(answer, "value") }
      : "unknown";
  } catch {
    return "unknown";
  }
}

function singleValue(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1 || typeof values[0] !== "string") {
    return null;
  }
  return values[0];
}

function intakeIdOf(formData: FormData): string | null {
  const value = singleValue(formData, "intake");
  return isUuid(value) ? value : null;
}

// The expected revision token: "" for none, or a positive whole number.
function expectedRevisionOf(formData: FormData): number | null | undefined {
  const value = singleValue(formData, "expected_revision");
  if (value === null) {
    return undefined;
  }
  if (value === "") {
    return null;
  }
  if (!/^[1-9][0-9]{0,8}$/.test(value)) {
    return undefined;
  }
  return Number(value);
}

type ParsedContent = {
  readonly answers: Answers;
  readonly practiceAreaId: string | null;
  readonly description: string | null;
};

const CHOOSE_LISTED = "Choose one of the listed options.";

function contentOf(
  definition: Definition,
  formData: FormData,
  areas: readonly CatalogEntry[],
  jurisdictions: readonly CatalogEntry[],
):
  | { readonly content: ParsedContent }
  | { readonly errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const answers: Record<string, AnswerValue> = {};
  let practiceAreaId: string | null = null;
  for (const q of definition.questions) {
    const field = `${QUESTION_FIELD_PREFIX}${q.id}`;
    const values = formData.getAll(field);
    if (values.some((value) => typeof value !== "string")) {
      errors[field] = [CHOOSE_LISTED];
      continue;
    }
    const strings = values as string[];
    if (q.kind === "jurisdictions") {
      const chosen = [...new Set(strings.filter((value) => value !== ""))];
      if (chosen.includes(NOT_SURE)) {
        if (chosen.length > 1) {
          errors[field] = [
            `Choose one or more states, or ${q.notSureLabel}, but not both.`,
          ];
        } else {
          answers[q.id] = NOT_SURE;
        }
      } else if (chosen.length > 0) {
        if (chosen.some((id) => !jurisdictions.some((j) => j.id === id))) {
          errors[field] = [CHOOSE_LISTED];
        } else {
          answers[q.id] = Object.freeze(chosen);
        }
      }
      continue;
    }
    if (strings.length > 1) {
      errors[field] = [CHOOSE_LISTED];
      continue;
    }
    const value = strings[0] ?? "";
    if (value === "") {
      continue;
    }
    if (q.kind === "practice_area") {
      if (value === NOT_SURE) {
        answers[q.id] = NOT_SURE;
      } else if (areas.some((area) => area.id === value && area.active)) {
        practiceAreaId = value;
      } else {
        errors[field] = [
          areas.some((area) => area.id === value)
            ? "That category is no longer offered. Choose another, or Not sure."
            : CHOOSE_LISTED,
        ];
      }
    } else if (q.choices.some((choice) => choice.id === value)) {
      answers[q.id] = value;
    } else {
      errors[field] = [CHOOSE_LISTED];
    }
  }
  const rawDescription = formData.getAll("description");
  let description: string | null = null;
  if (
    rawDescription.length > 1 ||
    rawDescription.some((v) => typeof v !== "string")
  ) {
    errors.description = ["Enter your description as plain text."];
  } else {
    const text = ((rawDescription[0] as string | undefined) ?? "").trim();
    if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      errors.description = [
        "Remove the unsupported characters from your description.",
      ];
    } else if (
      characterCount(text) > definition.limits.descriptionMaxCharacters
    ) {
      errors.description = [
        `Keep your description to ${definition.limits.descriptionMaxCharacters} characters or fewer.`,
      ];
    } else if (text !== "") {
      description = text;
    }
  }
  if (Object.keys(errors).length > 0) {
    return { errors };
  }
  return {
    content: Object.freeze({
      answers: Object.freeze(answers),
      practiceAreaId,
      description,
    }),
  };
}

function problemErrors(problem: AnswerProblem): Record<string, string[]> {
  return problem === "answers_size"
    ? {
        submit: [
          "Your answers are too long to save. Shorten them and try again.",
        ],
      }
    : {
        submit: ["Some answers could not be saved. Check them and try again."],
      };
}

async function writableContext(sources: ClientIntakeSources): Promise<
  | {
      readonly reads: ClientIntakeReads;
      readonly writes: ClientIntakeWrites;
      readonly context: ClientContext;
    }
  | Refusal
> {
  const reads = await portFrom(sources.reads);
  const writes = await portFrom(sources.writes);
  if (reads === null || writes === null) {
    return UNAVAILABLE;
  }
  const context = await clientContextOf(sources, reads);
  if (!("clientId" in context)) {
    return context;
  }
  return { reads, writes, context };
}

export async function startIntake(
  sources: ClientIntakeSources,
): Promise<ClientIntakeActionState> {
  try {
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const answer = answerOf(
      await attempt(() => writable.writes.createIntake()),
      CREATE_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "created":
        return isUuid(answer.value)
          ? Object.freeze({ status: "created", intakeId: answer.value })
          : STATES.outcomeUnknown;
      case "rate_limited":
        return STATES.rateLimited;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

export async function saveIntakeRevision(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<ClientIntakeActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = intakeIdOf(formData);
    if (intakeId === null) {
      return STATES.notFound;
    }
    const expected = expectedRevisionOf(formData);
    const version = singleValue(formData, "version");
    if (
      expected === undefined ||
      (version !== "governing" && version !== "current")
    ) {
      return STATES.conflict;
    }
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const { reads, writes, context } = writable;
    const intake = await ownIntakeOf(reads, context, intakeId);
    if (intake === "unreadable") {
      return UNAVAILABLE;
    }
    if (intake === null) {
      return STATES.notFound;
    }
    if (intake.state !== "draft") {
      return STATES.notEditable;
    }
    const latest = await latestRevisionOf(reads, intakeId);
    const sets = await questionSetsOf(reads);
    const catalogs = await catalogsOf(reads);
    if (latest === "unreadable" || sets === null || catalogs === null) {
      return UNAVAILABLE;
    }
    if (expected !== (latest?.revisionNumber ?? null)) {
      return STATES.conflict;
    }
    const current = sets[0];
    if (current === undefined) {
      return UNAVAILABLE;
    }
    const target =
      version === "current" || latest === null
        ? current
        : sets.find((set) => set.id === latest.questionSetId);
    if (target === undefined) {
      return UNAVAILABLE;
    }
    const parsed = contentOf(
      target.definition,
      formData,
      catalogs.areas,
      catalogs.jurisdictions,
    );
    if ("errors" in parsed) {
      return invalid(parsed.errors);
    }
    const { content } = parsed;
    const problem = answersProblem(
      target.definition,
      content.answers,
      content.practiceAreaId,
      false,
      new Set(catalogs.jurisdictions.map((j) => j.id)),
    );
    if (problem !== null) {
      return invalid(problemErrors(problem));
    }
    if (
      content.practiceAreaId === null &&
      content.description === null &&
      Object.keys(content.answers).length === 0
    ) {
      return invalid({
        submit: [
          "Answer at least one question or add a description before saving.",
        ],
      });
    }
    const answer = answerOf(
      await attempt(() =>
        writes.saveRevision(
          Object.freeze({
            intakeId,
            expectedRevision: expected,
            questionSetId: target.id,
            practiceAreaId: content.practiceAreaId,
            description: content.description,
            answers: content.answers,
          }),
        ),
      ),
      SAVE_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "saved":
        return Number.isSafeInteger(answer.value) &&
          (answer.value as number) >= 1
          ? Object.freeze({ status: "saved", revision: answer.value as number })
          : STATES.outcomeUnknown;
      case "unchanged":
        return STATES.unchanged;
      case "conflict":
        return STATES.conflict;
      case "version_not_allowed":
        return STATES.versionNotAllowed;
      case "invalid":
        return invalid({
          submit: [
            "Some answers could not be saved. Check them and try again.",
          ],
        });
      case "not_editable":
        return STATES.notEditable;
      case "rate_limited":
        return STATES.rateLimited;
      case "not_found":
        return STATES.notFound;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

export async function submitIntake(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<ClientIntakeActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = intakeIdOf(formData);
    if (intakeId === null) {
      return STATES.notFound;
    }
    const expected = expectedRevisionOf(formData);
    if (expected === undefined) {
      return STATES.conflict;
    }
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const answer = answerOf(
      await attempt(() => writable.writes.submitIntake(intakeId, expected)),
      SUBMIT_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "submitted":
        return STATES.submitted;
      case "already_submitted":
        return STATES.alreadySubmitted;
      case "conflict":
        return STATES.conflict;
      case "incomplete":
        return STATES.incomplete;
      case "needs_update":
        return STATES.needsUpdate;
      case "not_editable":
        return STATES.notEditable;
      case "not_found":
        return STATES.notFound;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

export async function closeIntake(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<ClientIntakeActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = intakeIdOf(formData);
    if (intakeId === null) {
      return STATES.notFound;
    }
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const answer = answerOf(
      await attempt(() => writable.writes.closeIntake(intakeId)),
      CLOSE_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "closed":
        return STATES.closed;
      case "already_closed":
        return STATES.alreadyClosed;
      case "not_found":
        return STATES.notFound;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// MVP-001 S3 part 2: confirms or rejects one suggestion presented on the
// client's own draft Intake. The suggestion must be one the page's Intake
// shows; the database decides again, records the decision once, and writes
// no Intake content: a confirmed category or place is applied only when the
// client saves the pre-filled form.
export async function decideSuggestion(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<ClientIntakeActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = intakeIdOf(formData);
    const suggestionId = singleValue(formData, "suggestion");
    const decision = singleValue(formData, "decision");
    if (
      intakeId === null ||
      !isUuid(suggestionId) ||
      (decision !== "confirm" && decision !== "reject")
    ) {
      return STATES.notFound;
    }
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const { reads, writes, context } = writable;
    const intake = await ownIntakeOf(reads, context, intakeId);
    if (intake === "unreadable") {
      return UNAVAILABLE;
    }
    if (intake === null) {
      return STATES.notFound;
    }
    if (intake.state !== "draft") {
      return STATES.notEditable;
    }
    const shown = listOf(
      await attempt(() => reads.suggestionsOf(intakeId)),
      readSuggestion,
    );
    if (shown === null) {
      return UNAVAILABLE;
    }
    if (!shown.some((record) => record.id === suggestionId)) {
      return STATES.notFound;
    }
    const answer = answerOf(
      await attempt(() => writes.decideSuggestion(suggestionId, decision)),
      decision === "confirm"
        ? CONFIRM_SUGGESTION_OUTCOMES
        : REJECT_SUGGESTION_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "confirmed":
        return STATES.suggestionConfirmed;
      case "rejected":
        return STATES.suggestionRejected;
      case "already_confirmed":
      case "already_rejected":
        return STATES.alreadyDecided;
      case "not_editable":
        return STATES.notEditable;
      default:
        return STATES.notFound;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// MVP-001 S3 part 2: asks the database about one post-submission change to
// the client's own Intake (a revision after submission, a replacement for a
// different legal need, or continuing an expired Intake). While gate D-3 has
// no configuration the database answers that the change is not yet
// available, and nothing is written; it also evaluates the Intake's expiry.
export async function requestIntakeChange(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<ClientIntakeActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = intakeIdOf(formData);
    const change = singleValue(formData, "change");
    if (intakeId === null || !isOneOf(INTAKE_CHANGES, change)) {
      return STATES.notFound;
    }
    const writable = await writableContext(sources);
    if (!("context" in writable)) {
      return writable;
    }
    const answer = answerOf(
      await attempt(() => writable.writes.requestChange(intakeId, change)),
      CHANGE_OUTCOMES,
    );
    if (answer === "rejected") {
      return UNAVAILABLE;
    }
    if (answer === "unknown") {
      return STATES.outcomeUnknown;
    }
    switch (answer.outcome) {
      case "not_configured":
        return STATES.changeNotConfigured;
      case "not_applicable":
        return STATES.changeNotApplicable;
      case "expired":
        return STATES.expired;
      case "not_found":
        return STATES.notFound;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// MVP-001 S3 part 2: the verified client's own Intake with what a
// suggestion request needs: its state, its saved revision, the version that
// governs it, and the current catalogs; a fixed refusal; or not-found.
export type IntakeContent = {
  readonly client: VerifiedClient;
  readonly intakeId: string;
  readonly state: IntakeState;
  readonly latest: {
    readonly revisionNumber: number;
    readonly practiceAreaId: string | null;
    readonly description: string | null;
    readonly answers: Answers;
  } | null;
  readonly definition: Definition | null;
  readonly areas: readonly CatalogEntry[];
  readonly jurisdictions: readonly CatalogEntry[];
};

export async function intakeContentOf(
  sources: ClientIntakeSources,
  intakeId: unknown,
): Promise<IntakeContent | Refusal | typeof NOT_FOUND> {
  try {
    if (!isUuid(intakeId)) {
      return NOT_FOUND;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const client = await clientContextOf(sources, reads);
    if (!("clientId" in client)) {
      return client;
    }
    const intake = await ownIntakeOf(reads, client, intakeId);
    if (intake === "unreadable") {
      return UNAVAILABLE;
    }
    if (intake === null) {
      return NOT_FOUND;
    }
    const latest = await latestRevisionOf(reads, intakeId);
    const sets = await questionSetsOf(reads);
    const catalogs = await catalogsOf(reads);
    if (latest === "unreadable" || sets === null || catalogs === null) {
      return UNAVAILABLE;
    }
    const governing =
      latest === null
        ? null
        : (sets.find((set) => set.id === latest.questionSetId) ?? null);
    if (latest !== null && governing === null) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      client,
      intakeId,
      state: intake.state,
      latest:
        latest === null
          ? null
          : Object.freeze({
              revisionNumber: latest.revisionNumber,
              practiceAreaId: latest.practiceAreaId,
              description: latest.description,
              answers: latest.answers,
            }),
      definition: governing?.definition ?? null,
      areas: catalogs.areas,
      jurisdictions: catalogs.jurisdictions,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// MVP-001 S3: the verified client, for the voice memo use cases
// ---------------------------------------------------------------------------

export type VerifiedClient = {
  readonly userId: string;
  readonly clientId: string;
};

// The verified client of the request, decided exactly as for every client
// intake operation, or a fixed refusal.
export async function verifiedClientOf(
  sources: ClientIntakeSources,
): Promise<VerifiedClient | Refusal> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    return await clientContextOf(sources, reads);
  } catch {
    return UNAVAILABLE;
  }
}

// The verified client and one of its own Intakes with its current state, a
// fixed refusal, or not-found when the Intake is not the client's own.
export async function verifiedClientIntakeOf(
  sources: ClientIntakeSources,
  intakeId: unknown,
): Promise<
  | {
      readonly client: VerifiedClient;
      readonly intakeId: string;
      readonly state: IntakeState;
    }
  | Refusal
  | typeof NOT_FOUND
> {
  try {
    if (!isUuid(intakeId)) {
      return NOT_FOUND;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const client = await clientContextOf(sources, reads);
    if (!("clientId" in client)) {
      return client;
    }
    const intake = await ownIntakeOf(reads, client, intakeId);
    if (intake === "unreadable") {
      return UNAVAILABLE;
    }
    if (intake === null) {
      return NOT_FOUND;
    }
    return Object.freeze({ client, intakeId, state: intake.state });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 (pass 18b): the legal matter inside the booking Review
// ---------------------------------------------------------------------------
//
// The owner's directive: "Do not send clients into a separate legal-matter
// dashboard merely because a consultation requires intake information." The
// booking Review asks the current published question set inline. These two
// helpers serve it with this module's own reads and rules only (the same
// question views, catalogs, version rules and answer checks as the Intake
// page); every write still goes through the existing use cases above
// (startIntake, saveIntakeRevision, submitIntake), so the canonical records
// are the same intakes and revisions, with no new write path.

export type BookingMatterDraft = {
  readonly intakeId: string;
  readonly latestRevision: number | null;
};

export type BookingMatterForm =
  | Refusal
  // No published question set: a legal matter cannot be started now.
  | { readonly status: "not-available" }
  | {
      readonly status: "ready";
      // The client's newest draft, resumed (answered under the current
      // version, its answers carried over), or null for a new legal matter.
      readonly draft: BookingMatterDraft | null;
      readonly questions: readonly QuestionView[];
      readonly description: {
        readonly prompt: string;
        readonly help: string | null;
        readonly required: boolean;
        readonly maxCharacters: number;
        readonly value: string;
      };
      // Which unanswered questions the booking filled in (its practice area
      // and its jurisdiction); the client can change both.
      readonly prefilled: readonly ("practice_area" | "jurisdictions")[];
    };

// How many of the client's newest Intakes are looked at for a draft.
const BOOKING_DRAFT_LOOKUP = 20;

// The inline legal-matter form of the booking Review: the current published
// question set, the client's newest draft resumed when there is one, and the
// booking's practice area and jurisdiction filled into the questions that
// ask for them while unanswered (only an offered area, only a catalog
// jurisdiction; "not sure" stays available and a stated answer is kept).
export async function resolveBookingMatterForm(
  sources: ClientIntakeSources,
  prefill: {
    readonly practiceAreaId: string | null;
    readonly jurisdictionId: string | null;
  },
): Promise<BookingMatterForm> {
  try {
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await clientContextOf(sources, reads);
    if (!("clientId" in context)) {
      return context;
    }
    const intakes = listOf(
      await attempt(() =>
        reads.intakesOf(context.clientId, 0, BOOKING_DRAFT_LOOKUP),
      ),
      readIntake,
    );
    if (
      intakes === null ||
      intakes.length > BOOKING_DRAFT_LOOKUP ||
      intakes.some((intake) => intake.clientId !== context.clientId)
    ) {
      return UNAVAILABLE;
    }
    const newestDraft =
      [...intakes]
        .filter((intake) => intake.state === "draft")
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ??
      null;
    const sets = await questionSetsOf(reads);
    const catalogs = await catalogsOf(reads);
    if (sets === null || catalogs === null) {
      return UNAVAILABLE;
    }
    const current = sets[0];
    if (current === undefined) {
      return Object.freeze({ status: "not-available" });
    }
    const latest =
      newestDraft === null
        ? null
        : await latestRevisionOf(reads, newestDraft.id);
    if (latest === "unreadable") {
      return UNAVAILABLE;
    }
    const governing =
      latest === null
        ? null
        : (sets.find((set) => set.id === latest.questionSetId) ?? null);
    if (latest !== null && governing === null) {
      return UNAVAILABLE;
    }
    const carried: Record<string, AnswerValue> =
      latest === null || governing === null
        ? {}
        : {
            ...(governing.id === current.id
              ? latest.answers
              : carryOver(
                  current.definition,
                  governing.definition,
                  latest.answers,
                )),
          };
    const areaQuestion = current.definition.questions.find(
      (q) => q.kind === "practice_area",
    );
    const placeQuestion = current.definition.questions.find(
      (q) => q.kind === "jurisdictions",
    );
    let practiceAreaId =
      areaQuestion === undefined ? null : (latest?.practiceAreaId ?? null);
    if (
      practiceAreaId !== null &&
      !catalogs.areas.some((area) => area.id === practiceAreaId && area.active)
    ) {
      practiceAreaId = null;
    }
    const prefilled: ("practice_area" | "jurisdictions")[] = [];
    if (
      areaQuestion !== undefined &&
      practiceAreaId === null &&
      carried[areaQuestion.id] === undefined &&
      prefill.practiceAreaId !== null &&
      catalogs.areas.some(
        (area) => area.id === prefill.practiceAreaId && area.active,
      )
    ) {
      practiceAreaId = prefill.practiceAreaId;
      prefilled.push("practice_area");
    }
    if (
      placeQuestion !== undefined &&
      carried[placeQuestion.id] === undefined &&
      prefill.jurisdictionId !== null &&
      catalogs.jurisdictions.some((j) => j.id === prefill.jurisdictionId)
    ) {
      carried[placeQuestion.id] = Object.freeze([prefill.jurisdictionId]);
      prefilled.push("jurisdictions");
    }
    return Object.freeze({
      status: "ready",
      draft:
        newestDraft === null
          ? null
          : Object.freeze({
              intakeId: newestDraft.id,
              latestRevision: latest?.revisionNumber ?? null,
            }),
      questions: questionViews(
        current.definition,
        Object.freeze(carried),
        practiceAreaId,
        catalogs.areas,
        catalogs.jurisdictions,
      ),
      description: Object.freeze({
        prompt: current.definition.description.prompt,
        help: current.definition.description.help,
        required: current.definition.description.required,
        maxCharacters: current.definition.limits.descriptionMaxCharacters,
        value: latest?.description ?? "",
      }),
      prefilled: Object.freeze(prefilled),
    });
  } catch {
    return UNAVAILABLE;
  }
}

const ANSWER_REQUIRED = "Answer this question to continue.";

// Checks the inline legal-matter answers against the current published
// question set before anything is written, as the submission will: each
// answer one of the listed options (the same parsing as a save), every
// required question answered and a required description given. Answers
// "ok", the field errors to show, or a fixed refusal; it writes nothing.
export async function checkBookingMatterAnswers(
  sources: ClientIntakeSources,
  formData: unknown,
): Promise<
  | { readonly status: "ok" }
  | { readonly status: "invalid"; readonly fieldErrors: FieldErrors }
  | { readonly status: "not-available" }
  | Refusal
> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const context = await clientContextOf(sources, reads);
    if (!("clientId" in context)) {
      return context;
    }
    const sets = await questionSetsOf(reads);
    const catalogs = await catalogsOf(reads);
    if (sets === null || catalogs === null) {
      return UNAVAILABLE;
    }
    const current = sets[0];
    if (current === undefined) {
      return Object.freeze({ status: "not-available" });
    }
    const parsed = contentOf(
      current.definition,
      formData,
      catalogs.areas,
      catalogs.jurisdictions,
    );
    if ("errors" in parsed) {
      return invalid(parsed.errors) as {
        readonly status: "invalid";
        readonly fieldErrors: FieldErrors;
      };
    }
    const { content } = parsed;
    const errors: Record<string, string[]> = {};
    for (const q of current.definition.questions) {
      if (!q.required) {
        continue;
      }
      const answered =
        q.kind === "practice_area"
          ? content.practiceAreaId !== null ||
            Object.prototype.hasOwnProperty.call(content.answers, q.id)
          : Object.prototype.hasOwnProperty.call(content.answers, q.id);
      if (!answered) {
        errors[`${QUESTION_FIELD_PREFIX}${q.id}`] = [ANSWER_REQUIRED];
      }
    }
    if (
      current.definition.description.required &&
      content.description === null
    ) {
      errors.description = ["Add a description to continue."];
    }
    if (Object.keys(errors).length > 0) {
      return invalid(errors) as {
        readonly status: "invalid";
        readonly fieldErrors: FieldErrors;
      };
    }
    const problem = answersProblem(
      current.definition,
      content.answers,
      content.practiceAreaId,
      true,
      new Set(catalogs.jurisdictions.map((j) => j.id)),
    );
    if (problem !== null) {
      return invalid(problemErrors(problem)) as {
        readonly status: "invalid";
        readonly fieldErrors: FieldErrors;
      };
    }
    return Object.freeze({ status: "ok" });
  } catch {
    return UNAVAILABLE;
  }
}
