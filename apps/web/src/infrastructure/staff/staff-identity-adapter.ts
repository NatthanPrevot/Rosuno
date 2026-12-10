// Server-only staff identity-step adapter (DEV-001).
//
// Each call is one fixed staff function through the request-scoped,
// unprivileged server client with exactly its named arguments; the database
// decides the staff member, scope and audit from the request's own session.
// Anything that fails, throws or is too slow is unreadable.

import {
  DECIDE_IDENTITY_OUTCOMES,
  SET_IDENTITY_OUTCOMES,
  type StaffIdentityPort,
  type StaffIdentitySources,
} from "../../application/staff-identity.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import { textAnswerOf } from "../client/client-intake-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  createRequestAccountSource,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";
import {
  createResourceCalls,
  createStorageSource,
} from "../resources/protected-resource-adapter.ts";

const UNREADABLE = Object.freeze({ kind: "unreadable" });

function dataOf(result: unknown): unknown {
  if (result === null || typeof result !== "object") {
    throw new Error("unreadable");
  }
  const error = Object.getOwnPropertyDescriptor(result, "error")?.value;
  if (error !== null) {
    throw new Error("unreadable");
  }
  return Object.getOwnPropertyDescriptor(result, "data")?.value;
}

export function createStaffIdentityPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<StaffIdentityPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const bounded = <T>(call: () => Promise<T>) =>
      withinDeadline<unknown>(call, UNREADABLE, deadlineMs);
    return Object.freeze({
      config: (jurisdictionId) =>
        bounded(async () =>
          dataOf(
            await client.rpc("staff_identity_requirements", {
              p_jurisdiction: jurisdictionId,
            }),
          ),
        ),
      setConfig: (jurisdictionId, required, dateOfBirthRequired, idTypes) =>
        bounded(async () =>
          textAnswerOf(
            await client.rpc("staff_set_identity_requirements", {
              p_jurisdiction: jurisdictionId,
              p_required: required,
              p_date_of_birth_required: dateOfBirthRequired,
              p_id_types: idTypes,
            }),
            SET_IDENTITY_OUTCOMES,
          ),
        ),
      itemsOf: (attorneyId) =>
        bounded(async () =>
          dataOf(
            await client.rpc("staff_identity_package", {
              p_attorney: attorneyId,
            }),
          ),
        ),
      decide: (itemId, decision, note) =>
        bounded(async () =>
          textAnswerOf(
            await client.rpc("staff_decide_identity_item", {
              p_item: itemId,
              p_decision: decision,
              p_note: note,
            }),
            DECIDE_IDENTITY_OUTCOMES,
          ),
        ),
    } satisfies StaffIdentityPort);
  };
}

export const STAFF_IDENTITY_SOURCES: StaffIdentitySources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  account: createRequestAccountSource(),
  port: createStaffIdentityPort(),
  resources: createResourceCalls(),
  storage: createStorageSource(),
});
