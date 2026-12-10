// Server-only attorney identity-step adapter (DEV-001).
//
// Builds the identity port for one request. Every call is one fixed attorney
// function through the request-scoped, unprivileged server client, with
// exactly its named arguments, so the database decides the actor from the
// request's own session. Answers are read strictly; anything that fails,
// throws or is too slow is unreadable.

import type {
  IdentityPort,
  IdentitySources,
} from "../../application/attorney-identity.ts";
import {
  BEGIN_IDENTITY_DOCUMENT_OUTCOMES,
  RESUBMIT_IDENTITY_OUTCOMES,
  SAVE_IDENTITY_OUTCOMES,
} from "../../application/attorney-identity.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import { rowAnswerOf, textAnswerOf } from "../client/client-intake-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import {
  createResourceCalls,
  createStorageSource,
  sha256ContentDigest,
} from "../resources/protected-resource-adapter.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  createRequestAccountSource,
  type RequestClientSource,
} from "./professional-request-client.ts";

const UNREADABLE = Object.freeze({ kind: "unreadable" });

export function createIdentityPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<IdentityPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const bounded = <T>(call: () => Promise<T>) =>
      withinDeadline<unknown>(call, UNREADABLE, deadlineMs);
    return Object.freeze({
      state: async () =>
        bounded(async () => {
          const result = (await client.rpc("attorney_identity_state")) as {
            error: unknown;
            data: unknown;
          };
          if (result.error !== null) {
            throw new Error("unreadable");
          }
          return result.data;
        }),
      save: (jurisdictionId, idType, dateOfBirth) =>
        bounded(async () =>
          rowAnswerOf(
            await client.rpc("attorney_save_identity_item", {
              p_jurisdiction: jurisdictionId,
              p_id_type: idType,
              p_date_of_birth: dateOfBirth,
            }),
            SAVE_IDENTITY_OUTCOMES,
            "item_id",
          ),
        ),
      begin: (start) =>
        bounded(async () =>
          rowAnswerOf(
            await client.rpc("resource_begin_identity_document", {
              p_item: start.itemId,
              p_side: start.side,
              p_mime_type: start.mimeType,
              p_byte_size: start.byteSize,
              p_content_digest: start.contentDigest,
            }),
            BEGIN_IDENTITY_DOCUMENT_OUTCOMES,
            "resource_id",
          ),
        ),
      resubmit: (itemId) =>
        bounded(async () =>
          textAnswerOf(
            await client.rpc("attorney_resubmit_identity_item", {
              p_item: itemId,
            }),
            RESUBMIT_IDENTITY_OUTCOMES,
          ),
        ),
    } satisfies IdentityPort);
  };
}

// The trusted wiring for one request of the applicant's identity step.
export const IDENTITY_SOURCES: IdentitySources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  account: createRequestAccountSource(),
  port: createIdentityPort(),
  resources: createResourceCalls(),
  storage: createStorageSource(),
  digest: sha256ContentDigest,
});
