// Server-only staff dashboard adapter (DEV-001 pass 6, PASS6-SPEC §3).
//
// Builds the dashboard's ports for one request. Every call goes through the
// request-scoped, unprivileged server client (the publishable key and the
// request's own cookie session), so the database decides the actor, the aal2
// session, each capability and its scope. Each dashboard function is called
// by its literal name, exactly once in this module; the jurisdictions' names
// are the operations adapter's own read, never called by name here. A day
// count outside the database's bounds is refused before anything is sent.
// Every call answers within its deadline; anything that fails, throws or is
// too slow is unreadable. Nothing is written.

import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import {
  SCHEDULE_DAYS,
  type StaffDashboardReads,
  type StaffDashboardSources,
} from "../../application/staff-dashboard.ts";
import {
  boundedPort,
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";
import { OPERATIONS_WORKSPACE_SOURCES } from "./operations-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "./staff-configuration-adapter.ts";

const isDays = (days: unknown): days is number =>
  Number.isSafeInteger(days) &&
  (days as number) >= 1 &&
  (days as number) <= SCHEDULE_DAYS;

export function createStaffDashboardReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<StaffDashboardReads | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const [client, names] = await Promise.all([
      withinDeadline(clientSource, null, deadlineMs),
      OPERATIONS_WORKSPACE_SOURCES.reads(),
    ]);
    if (client === null || names === null) {
      return null;
    }
    return boundedPort(
      {
        queueCounts: async () =>
          rowsResultOf(await client.rpc("staff_queue_counts")),
        schedule: async (days: number) =>
          isDays(days)
            ? rowsResultOf(
                await client.rpc("staff_dashboard_schedule", { p_days: days }),
              )
            : UNREADABLE_ROWS,
        marketplaceCounts: async () =>
          rowsResultOf(await client.rpc("staff_marketplace_counts")),
        jurisdictionNames: () => names.jurisdictionNames(),
      } satisfies StaffDashboardReads,
      deadlineMs,
    );
  };
}

export const STAFF_DASHBOARD_SOURCES: StaffDashboardSources = Object.freeze({
  staff: STAFF_CONFIGURATION_SOURCES,
  reads: createStaffDashboardReads(),
});
