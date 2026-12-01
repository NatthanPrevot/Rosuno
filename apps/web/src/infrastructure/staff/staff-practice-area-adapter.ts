// Server-only staff practice-area adapter (DEV-001 pass 5).
//
// Builds the staff practice-area ports for one request. Every read goes
// through the request-scoped, unprivileged server client: the queue and the
// membership header are the database's own scope-checked reads, and the
// requests, history, subcategories and selections are read under their row
// policies. The one change is staff_review_practice_area called through that
// same client with exactly its named arguments, so the database decides the
// actor and the scope from the request's own session. Every call answers
// within its deadline; anything that fails, throws or is too slow is
// unreadable.

import {
  DOCUMENT_COLUMNS,
  DOCUMENT_RESOURCE_COLUMNS,
  EVENT_COLUMNS,
  MAX_REQUEST_DOCUMENTS,
  REQUEST_COLUMNS,
  SUBCATEGORY_COLUMNS,
} from "../../application/practice-areas.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  USER_COLUMNS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import { isUuid } from "../../application/professional-records.ts";
import {
  DOCUMENT_PREVIEW_COLUMNS,
  type ReviewInput,
  type StaffPracticeAreaReads,
  type StaffPracticeAreaSources,
  type StaffPracticeAreaTab,
  type StaffPracticeAreaWrites,
} from "../../application/staff-practice-areas.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import { textAnswerOf } from "../professional/practice-area-adapter.ts";
import {
  createResourceCalls,
  createStorageSource,
  sha256ContentDigest,
} from "../resources/protected-resource-adapter.ts";
import { createSignedContentSource } from "../resources/signed-content.ts";
import {
  boundedPort,
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  createRequestAccountSource,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

const MAX_ROWS = 200;

export function createStaffPracticeAreaReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<StaffPracticeAreaReads | null> {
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
        staffProfilesOf: async (userId: string) =>
          rowsResultOf(
            await client
              .from("staff_profiles")
              .select("id, user_id, staff_state")
              .eq("user_id", userId)
              .limit(2),
          ),
        queue: async (tab: StaffPracticeAreaTab, offset: number) =>
          rowsResultOf(
            await client.rpc("staff_practice_area_queue", {
              p_tab: tab,
              p_offset: offset,
            }),
          ),
        review: async (authorisationId: string) =>
          rowsResultOf(
            await client.rpc("staff_practice_area_review", {
              p_authorisation_id: authorisationId,
            }),
          ),
        requestsOf: async (authorisationId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_requests")
              .select(REQUEST_COLUMNS.join(", "))
              .eq("authorisation_id", authorisationId)
              .order("created_at", { ascending: false })
              .limit(MAX_ROWS),
          ),
        eventsOf: async (authorisationId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_request_events")
              .select(EVENT_COLUMNS.join(", "))
              .eq("authorisation_id", authorisationId)
              .order("occurred_at")
              .limit(MAX_ROWS),
          ),
        subcategoriesOf: async (practiceAreaId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_subcategories")
              .select(SUBCATEGORY_COLUMNS.join(", "))
              .eq("practice_area_id", practiceAreaId)
              .order("name")
              .limit(MAX_ROWS),
          ),
        selectionsOf: async (authorisationId: string) =>
          rowsResultOf(
            await client
              .from("attorney_practice_subcategories")
              .select("subcategory_id, state")
              .eq("authorisation_id", authorisationId)
              .limit(MAX_ROWS),
          ),
        // DEV-001 pass 6: one request's supporting documents.
        documentsOf: async (requestId: string) =>
          rowsResultOf(
            await client
              .from("practice_area_request_documents")
              .select(DOCUMENT_COLUMNS.join(", "))
              .eq("request_id", requestId)
              .order("created_at")
              .limit(MAX_REQUEST_DOCUMENTS + 1),
          ),
        // DEV-001 pass 16b: the listed documents' type, size and stored
        // state (the resources' metadata policy for verification staff).
        documentResourcesOf: async (resourceIds: readonly string[]) => {
          const ids = [...new Set(resourceIds)];
          return ids.length > 0 &&
            ids.length <= MAX_REQUEST_DOCUMENTS * 10 &&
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
        // DEV-001 pass 16c: one supporting document's metadata for its
        // preview (the same metadata policy; at most the one row).
        documentPreviewOf: async (resourceId: string) =>
          isUuid(resourceId)
            ? rowsResultOf(
                await client
                  .from("resources")
                  .select(DOCUMENT_PREVIEW_COLUMNS.join(", "))
                  .eq("id", resourceId)
                  .eq("resource_kind", "practice_area_document")
                  .limit(2),
              )
            : UNREADABLE_ROWS,
      } satisfies StaffPracticeAreaReads,
      deadlineMs,
    );
  };
}

export function createStaffPracticeAreaWrites(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<StaffPracticeAreaWrites | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      review: (input: ReviewInput) =>
        withinDeadline(
          async () =>
            textAnswerOf(
              await client.rpc("staff_review_practice_area", {
                p_authorisation_id: input.authorisationId,
                p_request_id: input.requestId,
                p_expected_updated_at: input.expectedUpdatedAt,
                p_action: input.action,
                p_effective_from: input.effectiveFrom,
                p_effective_until: input.effectiveUntil,
                p_approved_subcategory_ids: input.approvedSubcategoryIds,
                p_message: input.message,
                p_note: input.note,
              }),
            ),
          Object.freeze({ kind: "unreadable" } as const),
          deadlineMs,
        ),
    } satisfies StaffPracticeAreaWrites);
  };
}

// The trusted wiring for one request of the staff practice-area review.
export const STAFF_PRACTICE_AREA_SOURCES: StaffPracticeAreaSources =
  Object.freeze({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    account: createRequestAccountSource(),
    reads: createStaffPracticeAreaReads(),
    writes: createStaffPracticeAreaWrites(),
    clock: () => Date.now(),
    // DEV-001 pass 6: opening a supporting document.
    resources: createResourceCalls(),
    storage: createStorageSource(),
    // DEV-001 pass 16c: a supporting document previewed inline for staff.
    content: createSignedContentSource(),
    digest: sha256ContentDigest,
  });
