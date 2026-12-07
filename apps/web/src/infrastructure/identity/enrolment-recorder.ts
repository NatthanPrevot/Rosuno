// Server-only enrolment recorder (DEV-001 release 6, pass 17c1; the owner's
// adopted decision DEC-20261201-MFA-ACTIVATION).
//
// Builds, for one request, the port through which the database records, once
// and only from a session verified with a second factor, that the caller's
// own account has enrolled one (account_record_mfa_enrolment; no argument:
// the database derives the caller from the request's own session and refuses
// anything below aal2). It goes through the request-scoped, unprivileged
// server client; this module never sees a credential or a privileged client.
// The call is bounded in time; its answer is returned as reported, and a
// failure, refusal or timeout is undefined. The application asks it only
// after a session is verified, and never depends on its answer.

import type { EnrolmentRecorder } from "../../application/totp-step-up.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

export function createEnrolmentRecorder(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<EnrolmentRecorder | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      record: async () =>
        withinDeadline(
          async () => {
            try {
              const { data, error } = await client.rpc(
                "account_record_mfa_enrolment",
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
