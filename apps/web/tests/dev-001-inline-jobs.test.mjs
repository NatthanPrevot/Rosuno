// DEV-001 (immediate processing): the inline run of due operational jobs
// after a server action, and its relation to the scheduled worker route.
//
// The worker port here is a stand-in that keeps the database's own job
// protocol in memory (job_claim: due pending jobs and expired leases in due
// order, one more attempt and a lease each, exhausted expired leases
// escalated; job_complete and job_fail: only the holder of a running job
// reports, a duplicate report changes nothing, a failure waits for its
// backoff of 30 seconds doubling per attempt), on a clock the test moves.
// The provider stand-in performs one effect per idempotency key, as the
// payment, media and email providers do with the key the drain passes.
// Every job, subject and effect is synthetic test data.
//
// DEV-001 pass 5 (action-scoped immediate processing): the stand-in also
// keeps job_claim_for_matter (the same claim restricted to the jobs of one
// matter, from a map of subject to matter); an inline run with the action's
// matter claims only that matter's jobs and then schedules one general
// after-commit drain (INL-8 to INL-10). The general inline run (no matter)
// is the first argument left undefined.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  areJobWorkerSettings,
  JOB_DONE,
} from "../src/application/job-worker.ts";
import {
  acceptAttorneyRequest,
  declineAttorneyRequest,
} from "../src/application/attorney-requests.ts";
import {
  DRAIN_TIMING,
  drainOperationalJobs,
  INLINE_BOUNDS,
  INLINE_TIMING,
  runDueJobsInline,
  WORKER_ROUTE_BOUNDS,
} from "../src/infrastructure/jobs/job-worker-adapter.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The database's job protocol, in memory.
function jobStore() {
  const clock = { now: Date.parse("2026-11-29T12:00:00Z") };
  const jobs = new Map();
  // DEV-001 pass 5: subject -> the matter (Request) its job serves.
  const matters = new Map();
  let next = 1;
  const enqueue = (jobType, subjectId, maxAttempts = 8) => {
    const job = {
      id: id(next++),
      jobType,
      subjectType: "synthetic_subject",
      subjectId,
      state: "pending",
      availableAt: clock.now,
      createdAt: clock.now,
      attempt: 0,
      maxAttempts,
      lockedBy: null,
    };
    jobs.set(job.id, job);
    return job;
  };
  const claimWhere = (workerId, leaseSeconds, limit, belongs) => {
    const due = [...jobs.values()]
      .filter(
        (job) =>
          (job.state === "pending" || job.state === "running") &&
          job.availableAt <= clock.now &&
          belongs(job),
      )
      .sort(
        (a, b) => a.availableAt - b.availableAt || a.createdAt - b.createdAt,
      )
      .slice(0, limit);
    const claimed = [];
    for (const job of due) {
      if (job.attempt >= job.maxAttempts) {
        job.state = "escalated";
        job.lockedBy = null;
        continue;
      }
      job.state = "running";
      job.lockedBy = workerId;
      job.attempt += 1;
      job.availableAt = clock.now + leaseSeconds * 1000;
      claimed.push(
        Object.freeze({
          jobId: job.id,
          jobType: job.jobType,
          subjectType: job.subjectType,
          subjectId: job.subjectId,
          attempt: job.attempt,
          maxAttempts: job.maxAttempts,
        }),
      );
    }
    return { kind: "claimed", jobs: claimed };
  };
  const port = {
    claim: async (workerId, leaseSeconds, limit) =>
      claimWhere(workerId, leaseSeconds, limit, () => true),
    // job_claim_for_matter: a consultation scope resolves to its Request.
    claimScoped: async (workerId, leaseSeconds, limit, scope) => {
      const request =
        scope.kind === "consultation" ? matters.get(scope.id) : scope.id;
      return claimWhere(
        workerId,
        leaseSeconds,
        limit,
        (job) =>
          request !== undefined && matters.get(job.subjectId) === request,
      );
    },
    complete: async (jobId, workerId) => {
      const job = jobs.get(jobId);
      if (job === undefined || job.state !== "running") {
        return "not_running";
      }
      if (job.lockedBy !== workerId) {
        return "not_owner";
      }
      job.state = "completed";
      job.lockedBy = null;
      return "completed";
    },
    fail: async (jobId, workerId) => {
      const job = jobs.get(jobId);
      if (job === undefined || job.state !== "running") {
        return "not_running";
      }
      if (job.lockedBy !== workerId) {
        return "not_owner";
      }
      if (job.attempt >= job.maxAttempts) {
        job.state = "escalated";
        job.lockedBy = null;
        return "escalated";
      }
      job.state = "pending";
      job.lockedBy = null;
      job.availableAt =
        clock.now + Math.min(30_000 * 2 ** (job.attempt - 1), 3_600_000);
      return "retry_scheduled";
    },
  };
  return { clock, jobs, matters, enqueue, port };
}

// A provider that performs one effect per idempotency key: a call with a key
// it has already seen performs nothing new.
function provider() {
  const effects = new Set();
  const keys = [];
  let failNext = 0;
  const handler = async (job) => {
    keys.push(job.idempotencyKey);
    if (failNext > 0) {
      failNext -= 1;
      throw new Error("synthetic provider failure");
    }
    effects.add(job.idempotencyKey);
    return JOB_DONE;
  };
  return {
    effects,
    keys,
    handler,
    failOnce: () => {
      failNext += 1;
    },
  };
}

let worker = 0;
function wiringOf(store, handlers, overrides = {}) {
  return {
    port: async () => store.port,
    handlers,
    clock: () => store.clock.now,
    workerId: () => `synthetic-worker:${(worker += 1)}`,
    ...overrides,
  };
}

const silenced = async (run) => {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return await run();
  } finally {
    process.stdout.write = write;
  }
};

test("INL-1. the inline run uses the existing claim, complete and fail protocol with short deadlines inside the lease, and up to three batches of ten", () => {
  assert.deepEqual(INLINE_BOUNDS, { batchLimit: 10, maxBatches: 3 });
  assert.deepEqual(INLINE_TIMING, {
    handlerDeadlineMs: 8_000,
    callDeadlineMs: 3_000,
    budgetMs: 10_000,
  });
  assert.ok(INLINE_TIMING.handlerDeadlineMs < DRAIN_TIMING.handlerDeadlineMs);
  assert.ok(INLINE_TIMING.budgetMs < DRAIN_TIMING.budgetMs);
  assert.ok(
    areJobWorkerSettings({
      workerId: "synthetic-worker:1",
      leaseSeconds: 120,
      batchLimit: INLINE_BOUNDS.batchLimit,
      maxBatches: INLINE_BOUNDS.maxBatches,
      ...INLINE_TIMING,
    }),
  );
});

test("INL-2. idempotency: a job the inline run completed is not run again by the worker route; one effect", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const job = store.enqueue("synthetic.notify", id(900));
  const inline = await silenced(() =>
    runDueJobsInline(undefined, wiringOf(store, handlers)),
  );
  assert.equal(inline.status, "ran");
  assert.equal(inline.completed, 1);
  assert.equal(store.jobs.get(job.id).state, "completed");
  store.clock.now += 10 * 60_000;
  const route = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(route.claimed, 0);
  assert.deepEqual([...effect.effects], [`rosuno-job-${job.id}`]);
  assert.deepEqual(effect.keys, [`rosuno-job-${job.id}`]);
});

test("INL-3. idempotency: when the inline run's completion answer is lost, the lease expires and the worker route runs the job again with the same key; still one effect", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const job = store.enqueue("synthetic.notify", id(901));
  const lost = {
    ...store.port,
    complete: async () => {
      throw new Error("synthetic lost answer");
    },
  };
  const inline = await silenced(() =>
    runDueJobsInline(
      undefined,
      wiringOf(store, handlers, { port: async () => lost }),
    ),
  );
  assert.equal(inline.unconfirmed, 1);
  assert.equal(store.jobs.get(job.id).state, "running");
  // The worker route before the lease expires takes nothing.
  const early = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(early.claimed, 0);
  store.clock.now += 121_000;
  const route = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(route.completed, 1);
  assert.equal(store.jobs.get(job.id).state, "completed");
  assert.deepEqual(effect.keys, [
    `rosuno-job-${job.id}`,
    `rosuno-job-${job.id}`,
  ]);
  assert.deepEqual([...effect.effects], [`rosuno-job-${job.id}`]);
});

test("INL-4. failure fallback: a provider failure in the inline run is reported and the job waits for its backoff; the worker route then completes it; an unknown job type is retried, never dropped", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const job = store.enqueue("synthetic.notify", id(902));
  const stranger = store.enqueue("synthetic.unknown", id(903));
  effect.failOnce();
  const inline = await silenced(() =>
    runDueJobsInline(undefined, wiringOf(store, handlers)),
  );
  assert.equal(inline.status, "ran");
  assert.equal(inline.retried, 2);
  assert.equal(inline.completed, 0);
  assert.equal(store.jobs.get(job.id).state, "pending");
  assert.equal(store.jobs.get(stranger.id).state, "pending");
  // Another inline run before the backoff takes nothing.
  const again = await silenced(() =>
    runDueJobsInline(undefined, wiringOf(store, handlers)),
  );
  assert.equal(again.claimed, 0);
  store.clock.now += 31_000;
  const route = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(route.completed, 1);
  assert.equal(store.jobs.get(job.id).state, "completed");
  assert.equal(store.jobs.get(stranger.id).state, "pending");
  assert.deepEqual([...effect.effects], [`rosuno-job-${job.id}`]);
});

test("INL-5. the inline run never throws: without a verified binding, or when the claim fails, nothing is claimed and the jobs stay queued for the worker route", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const job = store.enqueue("synthetic.notify", id(904));
  const unbound = await silenced(() =>
    runDueJobsInline(
      undefined,
      wiringOf(store, handlers, { port: async () => null }),
    ),
  );
  assert.equal(unbound.status, "unavailable");
  const throwing = await silenced(() =>
    runDueJobsInline(
      undefined,
      wiringOf(store, handlers, {
        port: async () => ({
          ...store.port,
          claim: async () => {
            throw new Error("synthetic claim failure");
          },
        }),
      }),
    ),
  );
  assert.equal(throwing.claimFailures, 1);
  assert.equal(store.jobs.get(job.id).state, "pending");
  const route = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(route.completed, 1);
  assert.equal(effect.effects.size, 1);
});

// The request decisions run the inline run after an accepted or declined
// Request only; a failing run never changes the decision's answer.
test("INL-6. a request decision runs the inline run after acceptance or decline only, and a failing run changes nothing in the answer", async () => {
  const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
  const REQUEST = "77777777-7777-4777-8777-777777777777";
  const sourcesWith = (outcome, drain) => ({
    session: { currentSubject: async () => SUBJECT },
    attorney: {
      contextsOf: async () => ["attorney"],
      principalOf: async () => ({ contexts: ["attorney"], stage: "approved" }),
    },
    reads: async () => ({
      queue: async () => ({ kind: "rows", rows: [] }),
      request: async () => ({ kind: "rows", rows: [] }),
      environmentIdentity: async () => ({
        kind: "rows",
        rows: [{ environment_class: "development", project_ref: null }],
      }),
    }),
    writes: async () => ({
      accept: async () => ({ kind: "answer", outcome, value: null }),
      decline: async () => ({ kind: "answer", outcome, value: null }),
    }),
    environment: () => ({
      configuredClass: "development",
      expectedProjectRef: null,
    }),
    drain,
  });
  const form = new FormData();
  form.set("request", REQUEST);
  for (const [decide, outcome, expected, runs] of [
    [acceptAttorneyRequest, "accepted", "request_accepted", 1],
    [declineAttorneyRequest, "declined", "request_declined", 1],
    [acceptAttorneyRequest, "expired", "expired", 0],
    [declineAttorneyRequest, "already_decided", "already_decided", 0],
  ]) {
    const ran = [];
    const state = await decide(
      sourcesWith(outcome, async (scope) => {
        ran.push(scope);
      }),
      form,
    );
    assert.deepEqual(state, { status: "outcome", outcome: expected });
    assert.equal(ran.length, runs, outcome);
    // DEV-001 pass 5: the run is scoped to the decided Request.
    for (const scope of ran) {
      assert.deepEqual(scope, { kind: "consultation_request", id: REQUEST });
    }
  }
  const failing = await acceptAttorneyRequest(
    sourcesWith("accepted", async () => {
      throw new Error("synthetic inline failure");
    }),
    form,
  );
  assert.deepEqual(failing, { status: "outcome", outcome: "request_accepted" });
});

// The time-sensitive actions' adapters run the inline run, and the client's
// Request creation and withdrawal run it after their committed outcome only.
test("INL-7. the time-sensitive actions run the inline run through their adapters; a client Request runs it only once created or withdrawn", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  for (const path of [
    "src/infrastructure/requests/attorney-request-adapter.ts",
    "src/infrastructure/requests/consultation-request-adapter.ts",
    "src/infrastructure/communications/communication-adapter.ts",
    "src/infrastructure/consultations/completion-adapter.ts",
    "src/infrastructure/consultations/consultation-adapter.ts",
    "src/infrastructure/payments/payment-adapter.ts",
  ]) {
    const source = read(path);
    // DEV-001 release 6 staging fixes (M3): the consultation request adapter
    // also imports the after-response run, for the booking's Send request.
    assert.match(
      source,
      path === "src/infrastructure/requests/consultation-request-adapter.ts"
        ? /^import \{\n {2}runDueJobsAfterResponse,\n {2}runDueJobsInline,\n\} from "\.\.\/jobs\/job-worker-adapter\.ts";$/m
        : /^import \{ runDueJobsInline \} from "\.\.\/jobs\/job-worker-adapter\.ts";$/m,
      path,
    );
    // DEV-001 pass 5: each adapter passes the action's matter through.
    assert.equal(
      source.match(/await runDueJobsInline\(scope\);/g)?.length,
      1,
      path,
    );
    assert.doesNotMatch(source, /await runDueJobsInline\(\);/, path);
    assert.doesNotMatch(source, /AFTER_COMMIT_BOUNDS/, path);
  }
  const request = read("src/application/consultation-request.ts");
  assert.equal(request.match(/await drained\(sources, /g)?.length, 2);
  assert.match(
    request,
    /case "created":\n\s+if \(!isUuid\(answer\.requestId\)\) \{\n\s+return STATE\("outcome-unknown"\);\n\s+\}\n\s+await drained\(sources, answer\.requestId\);/,
  );
  assert.match(
    request,
    /case "withdrawn":\n\s+await drained\(sources, requestId\);\n\s+return WITHDRAW_STATE\("withdrawn"\);/,
  );
  assert.match(
    request,
    /await sources\.drain\?\.\(\{ kind: "consultation_request", id: requestId \}\);/,
  );
  const decisions = read("src/application/attorney-requests.ts");
  assert.equal(
    decisions.match(/await drained\(sources, requestId\);/g)?.length,
    1,
  );
  assert.match(
    decisions,
    /await sources\.drain\?\.\(\{ kind: "consultation_request", id: requestId \}\);/,
  );
  // DEV-001 pass 5: the payment authorization and the Consultation actions
  // pass their own Request or Consultation. DEV-001 release 6 staging fixes
  // (M3): the payment authorization passes its Request and the one job type
  // it waits for (the checkout job).
  assert.match(
    read("src/application/client-payments.ts"),
    /await sources\.drain\(\{\n\s+kind: "consultation_request",\n\s+id: requestId,\n\s+jobType: CHECKOUT_JOB_TYPE,\n\s+\}\);/,
  );
  assert.equal(
    read("src/application/consultations.ts").match(
      /await sources\.drain\(\{ kind: "consultation", id: consultationId \}\);/g,
    )?.length,
    2,
  );
  const outcomes = read("src/application/consultation-outcomes.ts");
  assert.equal(
    outcomes.match(
      /await drainAfter\(sources\.drain, \{\n\s+kind: "consultation",\n\s+id: consultationId,\n\s+\}\);/g,
    )?.length,
    2,
  );
  const communication = read("src/application/consultation-communication.ts");
  assert.equal(
    communication.match(/await drainAfter\(sources, consultationId\);/g)
      ?.length,
    3,
  );
  assert.match(
    communication,
    /await sources\.drain\(\{ kind: "consultation", id: consultationId \}\);/,
  );
});

const REQUEST_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQUEST_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONSULTATION_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

// DEV-001 pass 5: forty older due jobs of other matters and the action's two
// new jobs; the inline run with the action's matter completes exactly the
// two, and the backlog waits for the after-commit drain or the worker route.
test("INL-8. a scoped inline run completes exactly the action's own jobs whatever older work is waiting, then schedules the general after-commit drain", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const backlog = [];
  for (let n = 0; n < 40; n += 1) {
    const job = store.enqueue("synthetic.notify", id(1000 + n));
    store.matters.set(job.subjectId, REQUEST_B);
    backlog.push(job);
  }
  store.clock.now += 1000;
  const own = [
    store.enqueue("synthetic.notify", id(2000)),
    store.enqueue("synthetic.notify", id(2001)),
  ];
  for (const job of own) {
    store.matters.set(job.subjectId, REQUEST_A);
  }
  const scheduled = [];
  const inline = await silenced(() =>
    runDueJobsInline(
      { kind: "consultation_request", id: REQUEST_A },
      wiringOf(store, handlers),
      async () => {
        scheduled.push("after-commit");
      },
    ),
  );
  assert.equal(inline.status, "ran");
  assert.equal(inline.claimed, 2);
  assert.equal(inline.completed, 2);
  for (const job of own) {
    assert.equal(store.jobs.get(job.id).state, "completed");
  }
  for (const job of backlog) {
    assert.equal(store.jobs.get(job.id).state, "pending");
    assert.equal(store.jobs.get(job.id).attempt, 0);
  }
  assert.deepEqual(scheduled, ["after-commit"]);
  // The general drains then take the backlog in due order; the action's jobs
  // are never run again.
  const afterCommit = await silenced(() =>
    drainOperationalJobs(
      { batchLimit: 5, maxBatches: 1 },
      wiringOf(store, handlers),
    ),
  );
  assert.equal(afterCommit.completed, 5);
  assert.deepEqual(
    backlog.slice(0, 5).map((job) => store.jobs.get(job.id).state),
    ["completed", "completed", "completed", "completed", "completed"],
  );
  const route = await silenced(() =>
    drainOperationalJobs(WORKER_ROUTE_BOUNDS, wiringOf(store, handlers)),
  );
  assert.equal(route.completed, 35);
  assert.equal(effect.effects.size, 42);
  assert.equal(effect.keys.length, 42);
  // Without a scope the inline run is the general one and schedules nothing.
  const general = [];
  await silenced(() =>
    runDueJobsInline(undefined, wiringOf(store, handlers), async () => {
      general.push("after-commit");
    }),
  );
  assert.deepEqual(general, []);
});

test("INL-9. two concurrent inline runs for the same matter give one effect per job; a consultation scope reaches its Request's jobs", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const own = [
    store.enqueue("synthetic.notify", id(3000)),
    store.enqueue("synthetic.notify", id(3001)),
    store.enqueue("synthetic.notify", id(3002)),
  ];
  for (const job of own) {
    store.matters.set(job.subjectId, REQUEST_A);
  }
  store.matters.set(CONSULTATION_A, REQUEST_A);
  const other = store.enqueue("synthetic.notify", id(3003));
  store.matters.set(other.subjectId, REQUEST_B);
  const none = async () => undefined;
  const [first, second] = await silenced(() =>
    Promise.all([
      runDueJobsInline(
        { kind: "consultation_request", id: REQUEST_A },
        wiringOf(store, handlers),
        none,
      ),
      runDueJobsInline(
        { kind: "consultation", id: CONSULTATION_A },
        wiringOf(store, handlers),
        none,
      ),
    ]),
  );
  assert.equal(first.claimed + second.claimed, 3);
  assert.equal(first.completed + second.completed, 3);
  assert.deepEqual(
    [...effect.effects].sort(),
    own.map((job) => `rosuno-job-${job.id}`).sort(),
  );
  assert.equal(effect.keys.length, 3);
  assert.equal(store.jobs.get(other.id).state, "pending");
});

test("INL-10. an unknown scope claims nothing inline and the general after-commit drain is still scheduled; an invalid scope refuses the drain; a failing schedule never throws", async () => {
  const store = jobStore();
  const effect = provider();
  const handlers = new Map([["synthetic.notify", effect.handler]]);
  const job = store.enqueue("synthetic.notify", id(4000));
  store.matters.set(job.subjectId, REQUEST_B);
  const scheduled = [];
  const unknown = await silenced(() =>
    runDueJobsInline(
      { kind: "consultation_request", id: REQUEST_A },
      wiringOf(store, handlers),
      async () => {
        scheduled.push("after-commit");
      },
    ),
  );
  assert.equal(unknown.status, "ran");
  assert.equal(unknown.claimed, 0);
  assert.deepEqual(scheduled, ["after-commit"]);
  assert.equal(store.jobs.get(job.id).state, "pending");
  // A scope that is not a matter refuses the drain: nothing is claimed.
  const invalid = await silenced(() =>
    runDueJobsInline(
      { kind: "intake", id: REQUEST_A },
      wiringOf(store, handlers),
      async () => undefined,
    ),
  );
  assert.equal(invalid.status, "refused");
  assert.equal(invalid.claimed, 0);
  assert.equal(store.jobs.get(job.id).state, "pending");
  const failing = await silenced(() =>
    runDueJobsInline(
      { kind: "consultation_request", id: REQUEST_A },
      wiringOf(store, handlers),
      async () => {
        throw new Error("synthetic schedule failure");
      },
    ),
  );
  assert.equal(failing.status, "ran");
  assert.equal(effect.effects.size, 0);
});
