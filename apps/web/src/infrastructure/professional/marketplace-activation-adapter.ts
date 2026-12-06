// Server-only marketplace activation adapter (DEV-001 release 6, pass 18a;
// owner decision register row 38; migration 20261214010000).
//
// Builds, for one request, the port of the attorney's own activation: the
// read attorney_marketplace_activation and the command
// attorney_set_marketplace_listing, both through the request-scoped,
// unprivileged server client, so the database derives the attorney from the
// request's own session (no identity argument) and decides every
// requirement (the command needs a session verified with a second factor).
// Every call is bounded in time; anything that fails, throws or is too slow
// is unreadable (the read) or unknown (the command).

import type {
  ActivationAction,
  ActivationPort,
} from "../../application/marketplace-activation.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "./professional-request-client.ts";

export function createActivationPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<ActivationPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      read: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("attorney_marketplace_activation")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      set: (action: ActivationAction) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "attorney_set_marketplace_listing",
              { p_action: action },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
    });
  };
}

export const ACTIVATION_SOURCES = Object.freeze({
  port: createActivationPort(),
});
