// Server-only preference adapter (DEV-001 release 6 staging fixes, P4;
// migration 20261221020000).
//
// Builds, for one request, the port of the person's own preferences: the
// client's preferred time zone (client_time_zone, client_set_time_zone) and
// the notification preferences (notification_preferences,
// notification_set_preference), each called by its literal name, exactly
// once in this module, through the request-scoped, unprivileged server
// client, so the database derives the person from the request's own session
// (no identity argument), checks every value and audits each change. No
// privileged credential or client is used or seen here, and nothing reads a
// table directly. Every call is bounded in time; anything that fails, throws
// or is too slow is unreadable (a read) or unknown (a command).

import type {
  PreferenceCode,
  PreferencePort,
} from "../../application/preferences.ts";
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
} from "../professional/professional-request-client.ts";

export function createPreferencePort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<PreferencePort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const command = async (
      call: () => PromiseLike<{ data: unknown; error: unknown }>,
    ) =>
      withinDeadline(
        async () => {
          const { data, error } = await call();
          return error === null ? data : undefined;
        },
        undefined,
        deadlineMs,
      );
    return Object.freeze({
      clientZone: () =>
        withinDeadline(
          async () => rowsResultOf(await client.rpc("client_time_zone")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      setClientZone: (zone: string, onlyIfUnset: boolean) =>
        command(() =>
          client.rpc("client_set_time_zone", {
            p_timezone_name: zone,
            p_only_if_unset: onlyIfUnset,
          }),
        ),
      notificationPreferences: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("notification_preferences")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      setNotificationPreference: (code: PreferenceCode, enabled: boolean) =>
        command(() =>
          client.rpc("notification_set_preference", {
            p_preference_code: code,
            p_enabled: enabled,
          }),
        ),
    });
  };
}

export const PREFERENCE_SOURCES = Object.freeze({
  port: createPreferencePort(),
});
