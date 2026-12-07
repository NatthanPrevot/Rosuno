// Server-only reset cutoff reader (DEV-001 release 6, pass 18d; owner
// decision #40: the staff-assisted authenticator reset must not create an
// MFA bypass).
//
// Builds, for one request, the port through which the database answers
// whether the request's own session was issued at or after the account's
// latest authenticator reset (account_session_reset_cutoff_met; no argument:
// the database derives the caller and the token's issue time from the
// request's own session). It goes through the request-scoped, unprivileged
// server client; this module never sees a credential or a privileged client.
// The call is bounded in time; its answer is returned as reported, and a
// failure, refusal or timeout is undefined.

import type { ResetCutoffReader } from "../../application/session-assurance.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

export function createResetCutoffReader(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<ResetCutoffReader | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      met: async () =>
        withinDeadline(
          async () => {
            try {
              const { data, error } = await client.rpc(
                "account_session_reset_cutoff_met",
              );
              return error === null ? data : undefined;
            } catch {
              return undefined;
            }
          },
          undefined,
          deadlineMs,
        ),
    });
  };
}
