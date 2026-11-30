// Server-only attorney practice-area adapter (DEV-001 pass 5).
//
// Builds the practice-area ports for one request. Reads of the attorney's own
// User, profile, licences, requests, their history and documents go through
// the request-scoped, unprivileged server client under the database's own-row
// policies, keyed only by the verified ids the application boundary derives;
// the caller's standing is the database's own attorney_practice_area_standing
// read for the session. Every change is one attorney function called through
// that same client with exactly its named arguments, so the database decides
// the actor from the request's own session. Jurisdiction names come from the
// existing bounded professional provisioning read. Every call answers within
// its deadline; anything that fails, throws or is too slow is unreadable.
// DEV-001 pass 6: a request's supporting documents start and detach through
// the two pass 5 attorney functions, read their stored state under the
// resource metadata policy, and are completed, abandoned and opened through
// the shared protected resource functions and private storage port.

import type {
  PracticeAreaAnswer,
  PracticeAreaDirectory,
  PracticeAreaDocumentStart,
  PracticeAreaOutcome,
  PracticeAreaReads,
  PracticeAreaSources,
  PracticeAreaWrites,
  SaveInput,
} from "../../application/practice-areas.ts";
import {
  BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES,
  DOCUMENT_COLUMNS,
  DOCUMENT_RESOURCE_COLUMNS,
  EVENT_COLUMNS,
  MAX_REQUEST_DOCUMENTS,
  PRACTICE_AREA_OUTCOMES,
  REQUEST_COLUMNS,
  SUBCATEGORY_COLUMNS,
} from "../../application/practice-areas.ts";
import type { ResourceAnswer } from "../../application/protected-resources.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  USER_COLUMNS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import {
  isTimestamp,
  isUuid,
  PRACTICE_AREA_COLUMNS,
  PROFILE_COLUMNS,
  readExact,
} from "../../application/professional-records.ts";
import { rowAnswerOf } from "../client/client-intake-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import {
  createResourceCalls,
  createStorageSource,
  sha256ContentDigest,
} from "../resources/protected-resource-adapter.ts";
import { createBoundedProfessionalProvisioning } from "./attorney-professional-adapter.ts";
import {
  boundedPort,
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  createRequestAccountSource,
  writeAnswerOf,
  type RequestClientSource,
} from "./professional-request-client.ts";

const MAX_ROWS = 200;

const UNREADABLE: PracticeAreaAnswer = Object.freeze({ kind: "unreadable" });
const UNREADABLE_RESOURCE: ResourceAnswer = Object.freeze({
  kind: "unreadable",
});
const REJECTED: PracticeAreaAnswer = Object.freeze({ kind: "rejected" });

function isOutcome(value: unknown): value is PracticeAreaOutcome {
  return (PRACTICE_AREA_OUTCOMES as readonly unknown[]).includes(value);
}

function ownField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

// A refusal or error of the call, read as the shared write reader does
// (rejected only when the database reported an error inside the call).
function failureOf(result: unknown): PracticeAreaAnswer {
  const shared = writeAnswerOf({ ...(result as object), data: null });
  return shared.kind === "rejected" ? REJECTED : UNREADABLE;
}

// One text answer of an attorney function, read strictly.
export function textAnswerOf(result: unknown): PracticeAreaAnswer {
  if (ownField(result, "error") !== null) {
    return failureOf(result);
  }
  const data = ownField(result, "data");
  return isOutcome(data)
    ? Object.freeze({
        kind: "outcome",
        outcome: data,
        requestId: null,
        updatedAt: null,
      })
    : UNREADABLE;
}

// The one row of attorney_save_practice_area_request, read strictly.
export function saveAnswerOf(result: unknown): PracticeAreaAnswer {
  if (ownField(result, "error") !== null) {
    return failureOf(result);
  }
  const data = ownField(result, "data");
  if (!Array.isArray(data) || data.length !== 1) {
    return UNREADABLE;
  }
  const row = readExact(data[0], ["outcome", "request_id", "updated_at"]);
  const outcome = row?.get("outcome");
  const requestId = row?.get("request_id");
  const updatedAt = row?.get("updated_at");
  if (
    row === null ||
    !isOutcome(outcome) ||
    !(requestId === null || isUuid(requestId)) ||
    !(updatedAt === null || isTimestamp(updatedAt)) ||
    ((outcome === "created" || outcome === "applied") &&
      (requestId === null || updatedAt === null))
  ) {
    return UNREADABLE;
  }
  return Object.freeze({
    kind: "outcome",
    outcome,
    requestId: requestId as string | null,
    updatedAt: updatedAt as string | null,
  });
}

export function createPracticeAreaReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<PracticeAreaReads | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return boundedPort(
      {
        usersOf: async (accountId: string) =>
          rowsResultOf(
            await client
              .from("users")
              .select(USER_COLUMNS)
              .eq("auth_user_id", accountId)
              .limit(2),
          ),
        profilesOf: async (userId: string) =>
          rowsResultOf(
            await client
              .from("attorney_profiles")
              .select(PROFILE_COLUMNS)
              .eq("user_id", userId)
              .limit(2),
          ),
        standing: async () =>
          rowsResultOf(
            await client.rpc("attorney_practice_area_standing").limit(MAX_ROWS),
          ),
        requestsOf: async (attorneyId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_requests")
              .select(REQUEST_COLUMNS.join(", "))
              .eq("attorney_id", attorneyId)
              .order("created_at", { ascending: false })
              .limit(MAX_ROWS),
          ),
        eventsOf: async (requestId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_request_events")
              .select(EVENT_COLUMNS.join(", "))
              .eq("request_id", requestId)
              .order("occurred_at")
              .limit(MAX_ROWS),
          ),
        documentsOf: async (requestId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_request_documents")
              .select(DOCUMENT_COLUMNS.join(", "))
              .eq("request_id", requestId)
              .order("created_at")
              .limit(MAX_ROWS),
          ),
        documentResourcesOf: async (resourceIds: readonly string[]) => {
          const ids = [...new Set(resourceIds)];
          return ids.length > 0 &&
            ids.length <= MAX_REQUEST_DOCUMENTS &&
            ids.every(isUuid)
            ? rowsResultOf(
                await client
                  .from("resources")
                  .select(DOCUMENT_RESOURCE_COLUMNS.join(", "))
                  .in("id", ids)
                  .eq("resource_kind", "practice_area_document")
                  .limit(ids.length + 1),
              )
            : UNREADABLE_ROWS;
        },
        licensesOf: async (attorneyId: string) =>
          rowsResultOf(
            await client
              .from("licenses")
              .select("jurisdiction_id")
              .eq("attorney_id", attorneyId)
              .limit(MAX_ROWS),
          ),
        practiceAreas: async () =>
          rowsResultOf(
            await client
              .from("practice_areas")
              .select(PRACTICE_AREA_COLUMNS)
              .eq("active", true)
              .order("name")
              .limit(MAX_ROWS),
          ),
        subcategories: async () =>
          rowsResultOf(
            await client
              .from("practice_area_subcategories")
              .select(SUBCATEGORY_COLUMNS.join(", "))
              .eq("active", true)
              .order("name")
              .limit(MAX_ROWS),
          ),
      } satisfies PracticeAreaReads,
      deadlineMs,
    );
  };
}

// The attorney write port over one request-scoped client: each call is one
// fixed attorney function with exactly its named arguments.
export function createPracticeAreaWrites(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<PracticeAreaWrites | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const bounded = <T>(call: () => Promise<T>) =>
      withinDeadline<T | PracticeAreaAnswer>(call, UNREADABLE, deadlineMs);
    return Object.freeze({
      save: async (input: SaveInput) =>
        (await bounded(async () =>
          saveAnswerOf(
            await client.rpc("attorney_save_practice_area_request", {
              p_request_id: input.requestId,
              p_expected_updated_at: input.expectedUpdatedAt,
              p_jurisdiction_id: input.jurisdictionId,
              p_practice_area_id: input.practiceAreaId,
              p_request_kind: input.kind,
              p_statement: input.statement,
              p_answers: input.answers,
              p_acknowledged_keys: input.acknowledgedKeys,
              p_subcategory_ids: input.subcategoryIds,
            }),
          ),
        )) as PracticeAreaAnswer,
      submit: async (requestId: string, expectedUpdatedAt: string) =>
        (await bounded(async () =>
          textAnswerOf(
            await client.rpc("attorney_submit_practice_area_request", {
              p_request_id: requestId,
              p_expected_updated_at: expectedUpdatedAt,
            }),
          ),
        )) as PracticeAreaAnswer,
      withdraw: async (requestId: string, expectedUpdatedAt: string) =>
        (await bounded(async () =>
          textAnswerOf(
            await client.rpc("attorney_withdraw_practice_area_request", {
              p_request_id: requestId,
              p_expected_updated_at: expectedUpdatedAt,
            }),
          ),
        )) as PracticeAreaAnswer,
      setSubcategory: async (
        authorisationId: string,
        subcategoryId: string,
        selected: boolean,
      ) =>
        (await bounded(async () =>
          textAnswerOf(
            await client.rpc("attorney_set_practice_subcategory", {
              p_authorisation_id: authorisationId,
              p_subcategory_id: subcategoryId,
              p_selected: selected,
            }),
          ),
        )) as PracticeAreaAnswer,
      beginDocument: async (start: PracticeAreaDocumentStart) =>
        (await withinDeadline<ResourceAnswer>(
          async () =>
            rowAnswerOf(
              await client.rpc("resource_begin_practice_area_document", {
                p_request_id: start.requestId,
                p_mime_type: start.mimeType,
                p_byte_size: start.byteSize,
                p_content_digest: start.contentDigest,
              }),
              BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES,
              "resource_id",
            ),
          UNREADABLE_RESOURCE,
          deadlineMs,
        )) as ResourceAnswer,
      detachDocument: async (requestId: string, resourceId: string) =>
        (await bounded(async () =>
          textAnswerOf(
            await client.rpc("attorney_detach_practice_area_document", {
              p_request_id: requestId,
              p_resource_id: resourceId,
            }),
          ),
        )) as PracticeAreaAnswer,
    } satisfies PracticeAreaWrites);
  };
}

const directory: () => Promise<PracticeAreaDirectory | null> =
  createBoundedProfessionalProvisioning();

// The trusted wiring for one request of the attorney practice areas.
export const PRACTICE_AREA_SOURCES: PracticeAreaSources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  account: createRequestAccountSource(),
  reads: createPracticeAreaReads(),
  directory,
  writes: createPracticeAreaWrites(),
  // DEV-001 pass 6: supporting documents.
  resources: createResourceCalls(),
  storage: createStorageSource(),
  digest: sha256ContentDigest,
});
