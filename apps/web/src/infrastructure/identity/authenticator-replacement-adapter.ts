// Server-only source of the attorney's replacement authenticator (DEV-001
// release 6, pass 18g; owner decision #55).
//
// Builds, for one request, the port of
// src/application/authenticator-replacement.ts: the link's state, its start
// (the database removes every factor the account holds), its redemption
// (the database records the factor that verified the request's own session
// and consumes the link once), and the caller's own pending replacement.
// Each is one database function called through the request-scoped,
// unprivileged server client with only the link's token (the database
// derives the caller from the request's own session, and another account's
// token is not found); this module never sees a credential or a privileged
// client. Each call is bounded in time; its answer is returned as reported,
// and a failure, refusal or timeout is undefined.

import type { ReplacementPort } from "../../application/authenticator-replacement.ts";
import { withinDeadline } from "../../application/professional-identity.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

export function createReplacementPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<ReplacementPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const answer = (
      call: () => PromiseLike<{ data: unknown; error: unknown }>,
    ) =>
      withinDeadline(
        async () => {
          try {
            const { data, error } = await call();
            return error === null ? data : undefined;
          } catch {
            return undefined;
          }
        },
        undefined,
        deadlineMs,
      );
    return Object.freeze({
      status: (token: string) =>
        answer(() =>
          client.rpc("account_replacement_enrolment_status", {
            p_token: token,
          }),
        ),
      begin: (token: string) =>
        answer(() =>
          client.rpc("account_replacement_enrolment_begin", {
            p_token: token,
          }),
        ),
      redeem: (token: string) =>
        answer(() =>
          client.rpc("account_redeem_replacement_enrolment", {
            p_token: token,
          }),
        ),
      pending: () =>
        answer(() => client.rpc("account_authenticator_replacement")),
    } satisfies ReplacementPort);
  };
}
