// Staff practice-area review (DEV-001 pass 5; under Applications &
// Verification).
//
// Provider-neutral and injectable, on the staff verification workspace's
// pattern: for every read and change the server establishes afresh the
// trusted session subject, a fresh Auth read with a confirmed email, the
// account's one active Rosuno User and that User's one active Staff Profile.
// What staff see is read through the request's own session: the queue and
// the membership header are the database's own scope-checked reads
// (manage_attorney_verification in the row's jurisdiction, never the
// caller's own attorney profile), and the requests, history and
// specializations are read under the row policies, so nothing is wider than
// the database allows. Every decision is one call of the database's
// staff_review_practice_area for the session's own identity; this module
// only decides what the reviewer is told first. Rosuno approval is not a
// licence and not a specialist certification.
//
// DEV-001 release 5, pass 16b (the owner's directive: one complete review
// package): each listed supporting document also carries its type and size
// (the resource's own metadata, under the database's metadata policy for
// verification staff in the request's jurisdiction once it is no longer a
// draft), and the actions a membership and its open request offer are one
// rule (reviewActionsOf), shared by the practice-area review page and the
// application record panel, which decide inline through the same action.

import {
  DOCUMENT_COLUMNS,
  DOCUMENT_RESOURCE_COLUMNS,
  MAX_REQUEST_DOCUMENTS,
  type PracticeAreaAnswer,
  readEvent,
  readRequest,
  readSubcategory,
  type PracticeAreaEvent,
  type PracticeAreaOutcome,
  type PracticeAreaRequest,
  type Subcategory,
} from "./practice-areas.ts";
import {
  digestOf,
  PREVIEW_IMAGE_TYPES,
  previewImageTypeOf,
  RESOURCE_BYTE_CEILING,
  signedAccess,
  type ContentDigest,
  type PreviewImageType,
  type ProtectedStorage,
  type ResourceCalls,
} from "./protected-resources.ts";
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
  isTimestamp,
  isUuid,
  readExact,
  readRows,
  STAFF_STATES,
} from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

export const STAFF_PRACTICE_AREA_TABS = Object.freeze([
  "waiting",
  "information_requested",
  "decided",
  "memberships",
] as const);
export type StaffPracticeAreaTab = (typeof STAFF_PRACTICE_AREA_TABS)[number];

export const REVIEW_ACTIONS = Object.freeze([
  "start_review",
  "request_information",
  "approve",
  "deny",
  "suspend",
  "reinstate",
  "revoke",
] as const);
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const PAGE_SIZE = 25;
const OFFSET_MAX = 100000;
export const MESSAGE_MAX = 1000;
export const NOTE_MAX = 500;

export type ReviewInput = {
  readonly authorisationId: string;
  readonly requestId: string | null;
  readonly expectedUpdatedAt: string;
  readonly action: ReviewAction;
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly approvedSubcategoryIds: readonly string[];
  readonly message: string | null;
  readonly note: string | null;
};

export type StaffPracticeAreaReads = {
  readonly usersOf: (accountId: string) => Promise<RowsResult>;
  readonly staffProfilesOf: (userId: string) => Promise<RowsResult>;
  readonly queue: (
    tab: StaffPracticeAreaTab,
    offset: number,
  ) => Promise<RowsResult>;
  readonly review: (authorisationId: string) => Promise<RowsResult>;
  readonly requestsOf: (authorisationId: string) => Promise<RowsResult>;
  readonly eventsOf: (authorisationId: string) => Promise<RowsResult>;
  readonly subcategoriesOf: (practiceAreaId: string) => Promise<RowsResult>;
  readonly selectionsOf: (authorisationId: string) => Promise<RowsResult>;
  // DEV-001 pass 6: one request's supporting documents (resource id and
  // when it was added), under the request's row policy.
  readonly documentsOf?: (requestId: string) => Promise<RowsResult>;
  // DEV-001 pass 16b: those documents' type, size and stored state (the
  // resources' metadata policy).
  readonly documentResourcesOf?: (
    resourceIds: readonly string[],
  ) => Promise<RowsResult>;
  // DEV-001 pass 16c: one supporting document's metadata for its preview
  // (type, size, digest and stored state; the same metadata policy).
  readonly documentPreviewOf?: (resourceId: string) => Promise<RowsResult>;
};

export type StaffPracticeAreaWrites = {
  readonly review: (input: ReviewInput) => Promise<PracticeAreaAnswer>;
};

export type StaffPracticeAreaSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<StaffPracticeAreaReads | null>;
  readonly writes: () => Promise<StaffPracticeAreaWrites | null>;
  readonly clock: () => number;
  // DEV-001 pass 6: the shared protected resource functions and the private
  // storage port, to open a supporting document.
  readonly resources?: () => Promise<ResourceCalls | null>;
  readonly storage?: () => Promise<ProtectedStorage | null>;
  // DEV-001 pass 16c: the bytes behind a signed address the storage port
  // issued (for a staff preview), and the content digest to check them.
  readonly content?: () => Promise<SignedContentReader | null>;
  readonly digest?: ContentDigest;
};

// DEV-001 pass 16c: reads the bytes at one signed address issued for the
// given resource, at most maxBytes of them; null for anything else (another
// address, a refusal, a slow or failed read, more bytes than allowed).
export type SignedContentReader = {
  readonly read: (
    url: string,
    resourceId: string,
    maxBytes: number,
  ) => Promise<Uint8Array | null>;
};

// ---------------------------------------------------------------------------
// The verified staff member
// ---------------------------------------------------------------------------

async function staffReadsOf(
  sources: StaffPracticeAreaSources,
): Promise<StaffPracticeAreaReads | Refusal> {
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
  const staff = rowsOf(await attempt(() => reads.staffProfilesOf(user.userId)));
  if (staff === null || staff.length > 1) {
    return UNAVAILABLE;
  }
  if (staff.length === 0) {
    return DENIED;
  }
  const row = readExact(staff[0], ["id", "user_id", "staff_state"]);
  if (
    row === null ||
    row.get("user_id") !== user.userId ||
    !isOneOf(STAFF_STATES, row.get("staff_state"))
  ) {
    return UNAVAILABLE;
  }
  return row.get("staff_state") === "active" ? reads : DENIED;
}

async function readAll<T>(
  call: () => Promise<RowsResult>,
  reader: (row: unknown) => T | null,
): Promise<readonly T[] | null> {
  const rows = rowsOf(await attempt(call));
  return rows === null ? null : readRows(rows, reader);
}

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const nullableTimestamp = (value: unknown): value is string | null =>
  value === null || isTimestamp(value);

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

export const QUEUE_COLUMNS = Object.freeze([
  "authorisation_id",
  "request_id",
  "attorney_id",
  "display_name",
  "profile_state",
  "jurisdiction_id",
  "jurisdiction_name",
  "practice_area_name",
  "membership_status",
  "request_state",
  "request_kind",
  "origin",
  "submitted_at",
  "updated_at",
]);

export type QueueRow = {
  readonly authorisationId: string;
  readonly requestId: string | null;
  readonly attorneyId: string;
  readonly displayName: string | null;
  readonly profileState: string;
  readonly jurisdiction: string;
  readonly practiceArea: string;
  readonly membershipStatus: string;
  readonly requestState: string | null;
  readonly requestKind: string | null;
  readonly origin: string | null;
  readonly submittedAt: string | null;
  readonly updatedAt: string;
};

export function readQueueRow(row: unknown): QueueRow | null {
  const f = readExact(row, QUEUE_COLUMNS);
  const optionalText = (value: unknown) =>
    value === null || typeof value === "string";
  if (
    f === null ||
    !isUuid(f.get("authorisation_id")) ||
    !(f.get("request_id") === null || isUuid(f.get("request_id"))) ||
    !isUuid(f.get("attorney_id")) ||
    !optionalText(f.get("display_name")) ||
    !isText(f.get("profile_state")) ||
    !isUuid(f.get("jurisdiction_id")) ||
    !isText(f.get("jurisdiction_name")) ||
    !isText(f.get("practice_area_name")) ||
    !isText(f.get("membership_status")) ||
    !optionalText(f.get("request_state")) ||
    !optionalText(f.get("request_kind")) ||
    !optionalText(f.get("origin")) ||
    !nullableTimestamp(f.get("submitted_at")) ||
    !isTimestamp(f.get("updated_at"))
  ) {
    return null;
  }
  return Object.freeze({
    authorisationId: f.get("authorisation_id") as string,
    requestId: f.get("request_id") as string | null,
    attorneyId: f.get("attorney_id") as string,
    displayName: f.get("display_name") as string | null,
    profileState: f.get("profile_state") as string,
    jurisdiction: f.get("jurisdiction_name") as string,
    practiceArea: f.get("practice_area_name") as string,
    membershipStatus: f.get("membership_status") as string,
    requestState: f.get("request_state") as string | null,
    requestKind: f.get("request_kind") as string | null,
    origin: f.get("origin") as string | null,
    submittedAt: f.get("submitted_at") as string | null,
    updatedAt: f.get("updated_at") as string,
  });
}

export function staffTabOf(value: unknown): StaffPracticeAreaTab {
  return isOneOf(STAFF_PRACTICE_AREA_TABS, value) ? value : "waiting";
}

export function staffPageOf(value: unknown): number {
  const page = typeof value === "string" ? Number(value) : NaN;
  return Number.isSafeInteger(page) &&
    page >= 1 &&
    (page - 1) * PAGE_SIZE <= OFFSET_MAX
    ? page
    : 1;
}

export type StaffPracticeAreaQueue =
  | Refusal
  | {
      readonly status: "ready";
      readonly tab: StaffPracticeAreaTab;
      readonly page: number;
      readonly rows: readonly QueueRow[];
      readonly hasMore: boolean;
    };

export async function resolveStaffPracticeAreaQueue(
  sources: StaffPracticeAreaSources,
  tab: StaffPracticeAreaTab,
  page: number,
): Promise<StaffPracticeAreaQueue> {
  try {
    const reads = await staffReadsOf(sources);
    if ("status" in reads) {
      return reads;
    }
    const rows = await readAll(
      () => reads.queue(tab, (page - 1) * PAGE_SIZE),
      readQueueRow,
    );
    if (rows === null || rows.length > PAGE_SIZE + 1) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      tab,
      page,
      rows: Object.freeze(rows.slice(0, PAGE_SIZE)),
      hasMore: rows.length > PAGE_SIZE,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// One membership's review
// ---------------------------------------------------------------------------

export const REVIEW_COLUMNS = Object.freeze([
  "authorisation_id",
  "attorney_id",
  "display_name",
  "profile_state",
  "jurisdiction_id",
  "jurisdiction_name",
  "practice_area_id",
  "practice_area_name",
  "status",
  "requested_at",
  "decided_at",
  "effective_from",
  "effective_until",
  "updated_at",
  "approved_areas",
]);

export type ReviewHeader = {
  readonly authorisationId: string;
  readonly attorneyId: string;
  readonly displayName: string | null;
  readonly profileState: string;
  readonly jurisdiction: string;
  readonly practiceAreaId: string;
  readonly practiceArea: string;
  readonly status: string;
  readonly requestedAt: string;
  readonly decidedAt: string | null;
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly updatedAt: string;
  readonly approvedAreas: readonly string[];
};

export function readReviewHeader(row: unknown): ReviewHeader | null {
  const f = readExact(row, REVIEW_COLUMNS);
  const areas = f?.get("approved_areas");
  if (
    f === null ||
    !isUuid(f.get("authorisation_id")) ||
    !isUuid(f.get("attorney_id")) ||
    !(
      f.get("display_name") === null ||
      typeof f.get("display_name") === "string"
    ) ||
    !isText(f.get("profile_state")) ||
    !isText(f.get("jurisdiction_name")) ||
    !isUuid(f.get("practice_area_id")) ||
    !isText(f.get("practice_area_name")) ||
    !isText(f.get("status")) ||
    !isTimestamp(f.get("requested_at")) ||
    !nullableTimestamp(f.get("decided_at")) ||
    !nullableTimestamp(f.get("effective_from")) ||
    !nullableTimestamp(f.get("effective_until")) ||
    !isTimestamp(f.get("updated_at")) ||
    !Array.isArray(areas) ||
    !areas.every((a) => typeof a === "string")
  ) {
    return null;
  }
  return Object.freeze({
    authorisationId: f.get("authorisation_id") as string,
    attorneyId: f.get("attorney_id") as string,
    displayName: f.get("display_name") as string | null,
    profileState: f.get("profile_state") as string,
    jurisdiction: f.get("jurisdiction_name") as string,
    practiceAreaId: f.get("practice_area_id") as string,
    practiceArea: f.get("practice_area_name") as string,
    status: f.get("status") as string,
    requestedAt: f.get("requested_at") as string,
    decidedAt: f.get("decided_at") as string | null,
    effectiveFrom: f.get("effective_from") as string | null,
    effectiveUntil: f.get("effective_until") as string | null,
    updatedAt: f.get("updated_at") as string,
    approvedAreas: Object.freeze([...(areas as string[])]),
  });
}

export type Selection = {
  readonly subcategoryId: string;
  readonly state: string;
};

export type StaffPracticeAreaReview =
  | Refusal
  | { readonly status: "not-found" }
  | {
      readonly status: "ready";
      readonly header: ReviewHeader;
      readonly requests: readonly PracticeAreaRequest[];
      readonly openRequest: PracticeAreaRequest | null;
      readonly events: readonly PracticeAreaEvent[];
      readonly subcategories: readonly Subcategory[];
      readonly selections: readonly Selection[];
      // DEV-001 pass 6: each listed request's supporting documents (by when
      // they were added), or null when they could not be read.
      readonly documents: Readonly<
        Record<string, readonly RequestDocument[]>
      > | null;
    };

export type RequestDocument = {
  readonly resourceId: string;
  readonly createdAt: string;
  // DEV-001 pass 16b: its type and size, when the metadata was read.
  readonly mimeType?: string | null;
  readonly byteSize?: number | null;
  readonly available?: boolean | null;
};

// DEV-001 pass 16b: one document's metadata, read strictly (null for
// anything else).
function readDocumentMetadata(row: unknown): {
  readonly id: string;
  readonly mimeType: string | null;
  readonly byteSize: number | null;
  readonly available: boolean;
} | null {
  const f = readExact(row, DOCUMENT_RESOURCE_COLUMNS);
  const mime = f?.get("mime_type");
  const size = f?.get("byte_size");
  const state = f?.get("visibility_state");
  if (
    f === null ||
    !isUuid(f.get("id")) ||
    !(mime === null || typeof mime === "string") ||
    !(size === null || Number.isSafeInteger(size)) ||
    typeof state !== "string"
  ) {
    return null;
  }
  return Object.freeze({
    id: f.get("id") as string,
    mimeType: mime as string | null,
    byteSize: size as number | null,
    available: state === "available",
  });
}

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

// The most requests whose documents one review lists.
const MAX_DOCUMENT_REQUESTS = 10;

function readRequestDocument(row: unknown): RequestDocument | null {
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

async function requestDocuments(
  reads: StaffPracticeAreaReads,
  requests: readonly PracticeAreaRequest[],
): Promise<Readonly<Record<string, readonly RequestDocument[]>> | null> {
  const read = reads.documentsOf;
  if (read === undefined) {
    return null;
  }
  const listed = requests
    .filter((r) => r.state !== "draft")
    .slice(0, MAX_DOCUMENT_REQUESTS);
  const lists = await Promise.all(
    listed.map(async (request) => {
      const rows = rowsOf(await attempt(() => read(request.id)));
      return rows === null || rows.length > MAX_REQUEST_DOCUMENTS
        ? null
        : readRows(rows, readRequestDocument);
    }),
  );
  if (lists.some((list) => list === null)) {
    return null;
  }
  // DEV-001 pass 16b: each document's type and size, when readable (the
  // documents are listed without them otherwise).
  const ids = (lists as RequestDocument[][]).flat().map((d) => d.resourceId);
  const metadata =
    reads.documentResourcesOf === undefined || ids.length === 0
      ? null
      : rowsOf(await attempt(() => reads.documentResourcesOf!(ids)));
  const described =
    metadata === null || metadata.length > ids.length
      ? null
      : readRows(metadata, readDocumentMetadata);
  const out: Record<string, readonly RequestDocument[]> = {};
  listed.forEach((request, index) => {
    out[request.id] = Object.freeze(
      [...(lists[index] as RequestDocument[])]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((document) => {
          const found = described?.find((d) => d.id === document.resourceId);
          return found === undefined
            ? document
            : Object.freeze({
                ...document,
                mimeType: found.mimeType,
                byteSize: found.byteSize,
                available: found.available,
              });
        }),
    );
  });
  return Object.freeze(out);
}

export async function resolveStaffPracticeAreaReview(
  sources: StaffPracticeAreaSources,
  authorisationId: unknown,
): Promise<StaffPracticeAreaReview> {
  try {
    if (!isUuid(authorisationId)) {
      return NOT_FOUND;
    }
    const reads = await staffReadsOf(sources);
    if ("status" in reads) {
      return reads;
    }
    const headers = await readAll(
      () => reads.review(authorisationId),
      readReviewHeader,
    );
    if (headers === null || headers.length > 1) {
      return UNAVAILABLE;
    }
    if (headers.length === 0) {
      return NOT_FOUND;
    }
    const header = headers[0];
    const [requests, events, subcategories, selections] = await Promise.all([
      readAll(() => reads.requestsOf(header.authorisationId), readRequest),
      readAll(() => reads.eventsOf(header.authorisationId), readEvent),
      readAll(
        () => reads.subcategoriesOf(header.practiceAreaId),
        readSubcategory,
      ),
      readAll(
        () => reads.selectionsOf(header.authorisationId),
        (row): Selection | null => {
          const f = readExact(row, ["subcategory_id", "state"]);
          return f !== null &&
            isUuid(f.get("subcategory_id")) &&
            isText(f.get("state"))
            ? {
                subcategoryId: f.get("subcategory_id") as string,
                state: f.get("state") as string,
              }
            : null;
        },
      ),
    ]);
    if (
      requests === null ||
      events === null ||
      subcategories === null ||
      selections === null ||
      requests.some((r) => r.authorisationId !== header.authorisationId)
    ) {
      return UNAVAILABLE;
    }
    const sorted = [...requests].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    const documents = await requestDocuments(reads, sorted);
    return Object.freeze({
      status: "ready",
      header,
      requests: Object.freeze(sorted),
      openRequest:
        sorted.find(
          (r) =>
            r.state === "submitted" ||
            r.state === "under_review" ||
            r.state === "information_requested",
        ) ?? null,
      events: Object.freeze(
        [...events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)),
      ),
      subcategories: Object.freeze([...subcategories]),
      selections: Object.freeze([...selections]),
      documents,
    });
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 pass 16b: the actions a membership and its open request offer
// (the practice-area review page's own rule since pass 15a, now shared with
// the application record panel): start review for a submitted request;
// approve, request more information (while submitted or under review) and
// deny for an open request, or for a bare request made before requests
// carried a dossier; suspend or reinstate and revoke for an approved or
// suspended membership. The database decides each again.
export function reviewActionsOf(
  header: Pick<ReviewHeader, "status" | "decidedAt">,
  openRequest: Pick<PracticeAreaRequest, "state"> | null,
): readonly ReviewAction[] {
  const bare =
    openRequest === null &&
    header.status === "requested" &&
    header.decidedAt === null;
  const actions: ReviewAction[] = [];
  if (openRequest !== null && openRequest.state === "submitted") {
    actions.push("start_review");
  }
  if (openRequest !== null || bare) {
    actions.push("approve");
  }
  if (
    (openRequest !== null &&
      (openRequest.state === "submitted" ||
        openRequest.state === "under_review")) ||
    bare
  ) {
    actions.push("request_information");
  }
  if (openRequest !== null || bare) {
    actions.push("deny");
  }
  if (header.status === "authorised" || header.status === "suspended") {
    actions.push(header.status === "authorised" ? "suspend" : "reinstate");
    actions.push("revoke");
  }
  return Object.freeze(actions);
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export type StaffPracticeAreaActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly outcome: PracticeAreaOutcome | "unknown";
    }
  | {
      readonly status: "invalid";
      readonly errors: Readonly<Record<string, readonly string[]>>;
    }
  // DEV-001 pass 6: opening a supporting document.
  | { readonly status: "download"; readonly url: string }
  | {
      readonly status: "document";
      readonly result: "not_available" | "held";
    }
  | Refusal
  | StepUpRequired;

export const INITIAL_STAFF_PRACTICE_AREA_STATE: StaffPracticeAreaActionState =
  Object.freeze({ status: "idle" });

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A date field as the start of that day in UTC, or null when empty;
// undefined when it is not a date.
function dayOf(value: string | null): string | null | undefined {
  if (value === null || value.trim() === "") {
    return null;
  }
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    return undefined;
  }
  return `${value}T00:00:00Z`;
}

const NEEDS_NOTE: readonly ReviewAction[] = [
  "approve",
  "deny",
  "suspend",
  "reinstate",
  "revoke",
];
const NEEDS_MESSAGE: readonly ReviewAction[] = [
  "request_information",
  "deny",
  "suspend",
  "revoke",
];
const MEMBERSHIP_ACTIONS: readonly ReviewAction[] = [
  "suspend",
  "reinstate",
  "revoke",
];

export async function reviewPracticeArea(
  sources: StaffPracticeAreaSources,
  formData: unknown,
): Promise<StaffPracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const authorisationId = single(formData, "membership");
    const action = single(formData, "action");
    const requestField = single(formData, "request") ?? "";
    if (
      !isUuid(authorisationId) ||
      !isOneOf(REVIEW_ACTIONS, action) ||
      !(requestField === "" || isUuid(requestField))
    ) {
      return UNAVAILABLE;
    }
    const requestId = requestField === "" ? null : requestField;
    const errors: Record<string, string[]> = {};
    const message = (single(formData, "message") ?? "").trim();
    const note = (single(formData, "note") ?? "").trim();
    if (NEEDS_MESSAGE.includes(action) && message === "") {
      errors.message = ["Write the message the attorney will see."];
    }
    if (message.length > MESSAGE_MAX) {
      errors.message = [`Use at most ${MESSAGE_MAX} characters.`];
    }
    if (NEEDS_NOTE.includes(action) && note === "") {
      errors.note = ["Write an internal note."];
    }
    if (note.length > NOTE_MAX) {
      errors.note = [`Use at most ${NOTE_MAX} characters.`];
    }
    let effectiveFrom: string | null = null;
    let effectiveUntil: string | null = null;
    if (action === "approve") {
      const from = dayOf(single(formData, "effective_from"));
      const until = dayOf(single(formData, "effective_until"));
      if (from === undefined) {
        errors.effective_from = ["Use a date."];
      }
      if (until === undefined) {
        errors.effective_until = ["Use a date."];
      }
      effectiveFrom =
        from ?? new Date(sources.clock()).toISOString().replace(/\.\d+Z$/, "Z");
      effectiveUntil = until ?? null;
      if (
        effectiveUntil !== null &&
        Date.parse(effectiveUntil) <= Date.parse(effectiveFrom)
      ) {
        errors.effective_until = ["The end must be after the start."];
      }
    }
    const approved = formData.getAll("approved_subcategory");
    if (approved.some((id) => !isUuid(id)) || approved.length > 20) {
      return UNAVAILABLE;
    }
    if (Object.keys(errors).length > 0) {
      return Object.freeze({
        status: "invalid",
        errors: Object.freeze(errors),
      });
    }
    const review = await resolveStaffPracticeAreaReview(
      sources,
      authorisationId,
    );
    if (review.status !== "ready") {
      return review.status === "not-found" ? DENIED : review;
    }
    const request =
      requestId === null
        ? null
        : (review.requests.find((r) => r.id === requestId) ?? null);
    if (requestId !== null && request === null) {
      return DENIED;
    }
    if (MEMBERSHIP_ACTIONS.includes(action) && request !== null) {
      return UNAVAILABLE;
    }
    const writes = await portFrom(sources.writes);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const answer = await writes.review({
      authorisationId,
      requestId,
      expectedUpdatedAt:
        request === null ? review.header.updatedAt : request.updatedAt,
      action,
      effectiveFrom,
      effectiveUntil,
      approvedSubcategoryIds: [...new Set(approved as string[])],
      message: message === "" ? null : message,
      note: note === "" ? null : note,
    });
    if (answer.kind === "outcome") {
      return Object.freeze({ status: "outcome", outcome: answer.outcome });
    }
    return answer.kind === "rejected"
      ? UNAVAILABLE
      : Object.freeze({ status: "outcome", outcome: "unknown" });
  } catch {
    return UNAVAILABLE;
  }
}

// DEV-001 pass 6: opens one supporting document of a request under review.
// The verified staff member is established first; the database then
// authorizes the exact resource for the caller (verification staff in the
// request's jurisdiction once it is no longer a draft, never on their own
// profile), and only then is a short-lived download address signed for its
// own path.
export async function openStaffPracticeAreaDocument(
  sources: StaffPracticeAreaSources,
  formData: unknown,
): Promise<StaffPracticeAreaActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = single(formData, "resource");
    if (!isUuid(resourceId)) {
      return UNAVAILABLE;
    }
    const reads = await staffReadsOf(sources);
    if ("status" in reads) {
      return reads;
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
        return Object.freeze({ status: "document", result: "not_available" });
      case "held":
        return Object.freeze({ status: "document", result: "held" });
      case "refused":
        return DENIED;
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// DEV-001 release 5, pass 16c: a supporting document previewed for staff
// ---------------------------------------------------------------------------

// The resource columns a preview reads (the resources' own metadata policy:
// verification staff in the request's jurisdiction once it is no longer a
// draft, never on their own profile).
export const DOCUMENT_PREVIEW_COLUMNS = Object.freeze([
  "id",
  "resource_kind",
  "mime_type",
  "byte_size",
  "content_digest",
  "visibility_state",
  "retention_state",
]);

const CONTENT_DIGEST = /^sha256:[0-9a-f]{64}$/;

export type StaffDocumentPreview =
  | {
      readonly status: "ready";
      readonly mediaType: PreviewImageType;
      readonly bytes: Uint8Array;
    }
  | { readonly status: "not-found" }
  | { readonly status: "unavailable" };

const PREVIEW_NOT_FOUND: StaffDocumentPreview = Object.freeze({
  status: "not-found",
});
const PREVIEW_UNAVAILABLE: StaffDocumentPreview = Object.freeze({
  status: "unavailable",
});

// The bytes of one supporting document, for its inline preview to staff:
// the verified staff member first (as every staff read here), then the
// document's own metadata under the database's metadata policy (exactly one
// available, active practice-area document of a PNG, JPEG or WebP type
// within the document limit, with its digest), then the database's own
// authorization of the exact resource for the caller (the download's own
// path: scope, aal2, never the caller's own profile, availability,
// retention and Legal Hold, audited) and the address signed for its own path
// only then, and last the bytes read from that address, which must be
// exactly the recorded size and digest and begin with the recorded type's
// own signature. Anything else is not found (the same answer as an unknown
// id, so nothing tells whether a document exists); a failed read on the way
// is unavailable. It never throws.
export async function previewStaffPracticeAreaDocument(
  sources: StaffPracticeAreaSources,
  resourceId: unknown,
): Promise<StaffDocumentPreview> {
  try {
    if (!isUuid(resourceId)) {
      return PREVIEW_NOT_FOUND;
    }
    const reads = await staffReadsOf(sources);
    if ("status" in reads) {
      return reads.status === "unavailable"
        ? PREVIEW_UNAVAILABLE
        : PREVIEW_NOT_FOUND;
    }
    const read = reads.documentPreviewOf;
    if (
      read === undefined ||
      sources.resources === undefined ||
      sources.storage === undefined ||
      sources.content === undefined ||
      sources.digest === undefined
    ) {
      return PREVIEW_UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => read(resourceId)));
    if (rows === null) {
      return PREVIEW_UNAVAILABLE;
    }
    if (rows.length !== 1) {
      return PREVIEW_NOT_FOUND;
    }
    const row = readExact(rows[0], DOCUMENT_PREVIEW_COLUMNS);
    const mediaType = row?.get("mime_type");
    const byteSize = row?.get("byte_size");
    const recordedDigest = row?.get("content_digest");
    if (
      row === null ||
      row.get("id") !== resourceId ||
      row.get("resource_kind") !== "practice_area_document" ||
      !isOneOf(PREVIEW_IMAGE_TYPES, mediaType) ||
      typeof byteSize !== "number" ||
      !Number.isSafeInteger(byteSize) ||
      byteSize < 1 ||
      byteSize > RESOURCE_BYTE_CEILING ||
      typeof recordedDigest !== "string" ||
      !CONTENT_DIGEST.test(recordedDigest) ||
      row.get("visibility_state") !== "available" ||
      row.get("retention_state") !== "active"
    ) {
      return PREVIEW_NOT_FOUND;
    }
    const calls = await portFrom(sources.resources);
    if (calls === null) {
      return PREVIEW_UNAVAILABLE;
    }
    const access = await signedAccess(
      calls,
      sources.storage,
      resourceId,
      "practice_area_document",
      "inline",
    );
    if (access.kind === "unavailable") {
      return PREVIEW_UNAVAILABLE;
    }
    if (access.kind !== "url") {
      return PREVIEW_NOT_FOUND;
    }
    const reader = await portFrom(sources.content);
    if (reader === null) {
      return PREVIEW_UNAVAILABLE;
    }
    const bytes = await attempt(() =>
      reader.read(access.url, resourceId, byteSize),
    );
    if (!(bytes instanceof Uint8Array)) {
      return PREVIEW_UNAVAILABLE;
    }
    if (
      bytes.byteLength !== byteSize ||
      previewImageTypeOf(bytes) !== mediaType ||
      (await digestOf(sources.digest, bytes)) !== recordedDigest
    ) {
      return PREVIEW_NOT_FOUND;
    }
    return Object.freeze({ status: "ready", mediaType, bytes });
  } catch {
    return PREVIEW_UNAVAILABLE;
  }
}
