// Server-only source of the authenticator-reset notice (DEV-001 release 6,
// pass 18c; owner decision #40).
//
// Calls account_authenticator_reset_notice() (no argument: the database
// derives the caller from the request's own session) through the
// request-scoped, unprivileged server client; this module never sees a
// credential or a privileged client. The call is bounded in time; its answer
// is returned as reported, and a failure, refusal or timeout is undefined
// (src/application/authenticator-reset-notice.ts reads it strictly).

import type { ResetNoticeSource } from "../../application/authenticator-reset-notice.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

export function createResetNoticeSource(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): ResetNoticeSource {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return undefined;
    }
    return withinDeadline(
      async () => {
        try {
          const { data, error } = await client.rpc(
            "account_authenticator_reset_notice",
          );
          return error === null ? data : undefined;
        } catch {
          return undefined;
        }
      },
      undefined,
      deadlineMs,
    );
  };
}

export const AUTHENTICATOR_RESET_NOTICE_SOURCE: ResetNoticeSource =
  createResetNoticeSource();
