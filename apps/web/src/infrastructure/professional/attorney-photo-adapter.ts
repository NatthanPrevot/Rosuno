// Server-only attorney profile photo adapter (DEV-001 pass 5, Feature 4).
//
// Builds the photo ports for one request. Every call is one photo function
// called by its literal name, exactly once in this module, through the
// request-scoped, unprivileged server client (the publishable key and the
// request's own cookie session, so an anonymous visitor calls as anon and a
// signed-in one as themselves) with exactly its named arguments: the
// database decides the caller, the profile and who may see a photo from the
// request's own session. No privileged credential or client is used or seen
// here, and nothing reads a table directly. Every call answers within its
// deadline; anything that fails, throws or is too slow is unreadable, and a
// change's answer is read strictly against the fixed outcomes. Nothing here
// logs, and no photo bytes or digests leave the call.

import {
  PHOTO_OUTCOMES,
  type AttorneyPhotoReads,
  type AttorneyPhotoSources,
  type AttorneyPhotoWrites,
  type PhotoAnswer,
  type PhotoDecision,
  type PhotoOutcome,
  type PhotoSaveInput,
} from "../../application/attorney-photo.ts";
import {
  rowsResultOf,
  withinDeadline,
} from "../../application/professional-identity.ts";
import { readExact } from "../../application/professional-records.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import {
  boundedPort,
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  createRequestAccountSource,
  writeAnswerOf,
  type RequestClientSource,
} from "./professional-request-client.ts";

const UNREADABLE: PhotoAnswer = Object.freeze({ kind: "unreadable" });
const REJECTED: PhotoAnswer = Object.freeze({ kind: "rejected" });
const SHA256 = /^[0-9a-f]{64}$/;

function isOutcome(value: unknown): value is PhotoOutcome {
  return (PHOTO_OUTCOMES as readonly unknown[]).includes(value);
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
function failureOf(result: unknown): PhotoAnswer {
  const shared = writeAnswerOf({ ...(result as object), data: null });
  return shared.kind === "rejected" ? REJECTED : UNREADABLE;
}

// One text answer of a photo function, read strictly.
export function photoTextAnswerOf(result: unknown): PhotoAnswer {
  if (ownField(result, "error") !== null) {
    return failureOf(result);
  }
  const data = ownField(result, "data");
  return isOutcome(data)
    ? Object.freeze({ kind: "outcome", outcome: data, sha256: null })
    : UNREADABLE;
}

// The one row of attorney_save_profile_photo, read strictly: a digest with
// "applied" and with nothing else.
export function photoSaveAnswerOf(result: unknown): PhotoAnswer {
  if (ownField(result, "error") !== null) {
    return failureOf(result);
  }
  const data = ownField(result, "data");
  if (!Array.isArray(data) || data.length !== 1) {
    return UNREADABLE;
  }
  const row = readExact(data[0], ["outcome", "sha256"]);
  const outcome = row?.get("outcome");
  const sha256 = row?.get("sha256");
  if (
    row === null ||
    !isOutcome(outcome) ||
    (outcome === "applied"
      ? !(typeof sha256 === "string" && SHA256.test(sha256))
      : sha256 !== null)
  ) {
    return UNREADABLE;
  }
  return Object.freeze({
    kind: "outcome",
    outcome,
    sha256: sha256 as string | null,
  });
}

export function createAttorneyPhotoReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<AttorneyPhotoReads | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return boundedPort(
      {
        requirements: async () =>
          rowsResultOf(await client.rpc("attorney_profile_photo_requirements")),
        status: async () =>
          rowsResultOf(await client.rpc("attorney_profile_photo_status")),
        content: async (attorneyId: string, sha256: string) =>
          rowsResultOf(
            await client.rpc("attorney_profile_photo_content", {
              p_attorney_id: attorneyId,
              p_sha256: sha256,
            }),
          ),
        publicDigests: async (attorneyIds: readonly string[]) =>
          rowsResultOf(
            await client.rpc("public_attorney_photo_digests", {
              p_attorney_ids: [...attorneyIds],
            }),
          ),
        staffPhoto: async (attorneyId: string) =>
          rowsResultOf(
            await client.rpc("staff_attorney_profile_photo", {
              p_attorney_id: attorneyId,
            }),
          ),
      } satisfies AttorneyPhotoReads,
      deadlineMs,
    );
  };
}

// The photo write port over one request-scoped client: each call is one
// fixed photo function with exactly its named arguments.
export function createAttorneyPhotoWrites(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<AttorneyPhotoWrites | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const bounded = (call: () => Promise<PhotoAnswer>) =>
      withinDeadline<PhotoAnswer>(call, UNREADABLE, deadlineMs);
    return Object.freeze({
      save: (input: PhotoSaveInput) =>
        bounded(async () =>
          photoSaveAnswerOf(
            await client.rpc("attorney_save_profile_photo", {
              p_media_type: input.mediaType,
              p_width: input.width,
              p_height: input.height,
              p_content_base64: input.contentBase64,
              p_acknowledged: input.acknowledged,
            }),
          ),
        ),
      remove: () =>
        bounded(async () =>
          photoTextAnswerOf(await client.rpc("attorney_remove_profile_photo")),
        ),
      decide: (
        attorneyId: string,
        sha256: string,
        decision: PhotoDecision,
        note: string | null,
      ) =>
        bounded(async () =>
          photoTextAnswerOf(
            await client.rpc("staff_decide_profile_photo", {
              p_attorney_id: attorneyId,
              p_sha256: sha256,
              p_decision: decision,
              p_note: note,
            }),
          ),
        ),
    } satisfies AttorneyPhotoWrites);
  };
}

// The trusted wiring for one request of the attorney profile photo.
export const ATTORNEY_PHOTO_SOURCES: AttorneyPhotoSources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  account: createRequestAccountSource(),
  reads: createAttorneyPhotoReads(),
  writes: createAttorneyPhotoWrites(),
});
