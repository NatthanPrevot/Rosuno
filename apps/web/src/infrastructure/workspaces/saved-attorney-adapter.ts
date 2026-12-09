// Server-only saved-attorney adapter (DEV-001).
//
// Builds the saved-attorney port for one request through the request-scoped,
// unprivileged server client (the publishable key and the request's own
// cookie session): the client's own saved list and keys, and the one command
// that saves or removes an attorney. Each function is called by its literal
// name exactly once; no privileged credential is used; every call is bounded
// in time and anything that fails or is too slow is reported as unreadable.

import type {
  SavedAttorneyPort,
  SavedAttorneySources,
} from "../../application/saved-attorneys.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import { CLIENT_INTAKE_SOURCES } from "../client/client-intake-adapter.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

export function createSavedAttorneyPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<SavedAttorneyPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      cards: () =>
        withinDeadline(
          async () => rowsResultOf(await client.rpc("client_saved_attorneys")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      keys: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("client_saved_attorney_keys")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      set: (attorneyId: string, jurisdictionId: string, saved: boolean) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_set_saved_attorney",
              {
                p_attorney_id: attorneyId,
                p_jurisdiction_id: jurisdictionId,
                p_saved: saved,
              },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
    });
  };
}

export const SAVED_ATTORNEY_SOURCES: SavedAttorneySources = Object.freeze({
  port: createSavedAttorneyPort(),
  clientIntake: CLIENT_INTAKE_SOURCES,
});
