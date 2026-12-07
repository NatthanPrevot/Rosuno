// Server-only due-job drain on read paths (DEV-001 release 6, pass 18b;
// AUDIT-journey-finance gap 1: without a hosted scheduler for the protected
// worker route, the jobs a time-based transition enqueues (the release of a
// card authorization and the notifications after a Talk Now Request expires
// in the database's expiry sweep, a reconcile backlog) waited until some
// later user action drained them).
//
// The pages and polls people keep open while such work is due (the client's
// request and consultation pages, the attorney workspace's presence poll and
// the staff dashboard and finance views) call scheduleReadPathDrain while
// they render. It schedules one bounded drain after the response (Next.js
// after(), exactly as the after-commit drain does), so the reader never
// waits for it:
// - the existing drain only (drainOperationalJobs): the same privileged
//   worker port, handler registry, claim, complete and fail functions, the
//   same idempotency key per job, lease, retry and escalation rules, so a job
//   another drain holds is never taken twice;
// - bounded: one batch of five (the after-commit bounds), with a matter
//   scope when the page names one (job_claim_for_matter: only that Request's
//   or Consultation's own due jobs) and otherwise the general claim;
// - throttled per server process: at most one general drain every 15
//   seconds and one drain per matter every 5 seconds, however many readers
//   poll (an in-memory record of the last schedule; no storage, no timer, no
//   secret and no new service).
// Nothing depends on it: when it is not scheduled (throttled, outside a
// request, the runtime refuses) the jobs stay pending and visible, and the
// worker route stays the durable backstop. It never throws and reads nothing
// the request carries.

import type { JobScope } from "../../application/job-worker.ts";
import {
  AFTER_COMMIT_BOUNDS,
  DRAIN_TIMING,
  drainOperationalJobs,
  JOB_WORKER_WIRING,
  type OperationalDrainResult,
} from "./job-worker-adapter.ts";

export const READ_PATH_GENERAL_INTERVAL_MS = 15_000;
export const READ_PATH_SCOPED_INTERVAL_MS = 5_000;
// The most matters remembered at once.
const MAX_REMEMBERED = 500;

const lastScheduled = new Map<string, number>();

// The runtime's after-the-response scheduler (Next.js after(), the same
// shape the after-commit drain takes).
type AfterResponse = (task: () => Promise<void>) => void;

export type ReadPathDrainDependencies = {
  readonly schedule?: AfterResponse;
  readonly drain?: (scope?: JobScope) => Promise<OperationalDrainResult>;
  readonly clock?: () => number;
  readonly memory?: Map<string, number>;
};

const defaultDrain = (scope?: JobScope) =>
  drainOperationalJobs(
    AFTER_COMMIT_BOUNDS,
    JOB_WORKER_WIRING,
    DRAIN_TIMING,
    scope,
  );

// Schedules one bounded drain after the current response, unless one for the
// same matter (or a general one) was scheduled within its interval. Answers
// whether it was scheduled.
export async function scheduleReadPathDrain(
  scope?: JobScope,
  dependencies: ReadPathDrainDependencies = {},
): Promise<boolean> {
  try {
    const memory = dependencies.memory ?? lastScheduled;
    const now = (dependencies.clock ?? Date.now)();
    const key = scope === undefined ? "general" : `${scope.kind}:${scope.id}`;
    const interval =
      scope === undefined
        ? READ_PATH_GENERAL_INTERVAL_MS
        : READ_PATH_SCOPED_INTERVAL_MS;
    const previous = memory.get(key);
    if (previous !== undefined && now - previous < interval) {
      return false;
    }
    const afterResponse: AfterResponse =
      dependencies.schedule ?? (await import("next/server")).after;
    const drain = dependencies.drain ?? defaultDrain;
    afterResponse(async () => {
      await drain(scope);
    });
    // Past the bound the record starts afresh (at worst one more bounded,
    // idempotent drain per matter).
    if (!memory.has(key) && memory.size >= MAX_REMEMBERED) {
      memory.clear();
    }
    memory.set(key, now);
    return true;
  } catch {
    return false;
  }
}

// A page that follows one matter: that matter's own due jobs, and the
// general backlog (each throttled on its own).
export async function scheduleReadPathDrains(scope?: JobScope): Promise<void> {
  if (scope !== undefined) {
    await scheduleReadPathDrain(scope);
  }
  await scheduleReadPathDrain();
}
