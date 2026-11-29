// DEV-001 pass 5: the staff practice-area review (under Applications &
// Verification).
//
// The application boundary over fake ports: strict readers, the fixed tabs
// and pages, the validation before anything is sent (a message the attorney
// sees, an internal note, an effective window), the version read afresh,
// and the adapter's literal calls. Every account, membership and id is
// synthetic test data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  readQueueRow,
  readReviewHeader,
  resolveStaffPracticeAreaQueue,
  resolveStaffPracticeAreaReview,
  reviewPracticeArea,
  staffPageOf,
  staffTabOf,
} from "../src/application/staff-practice-areas.ts";
import {
  createStaffPracticeAreaReads,
  createStaffPracticeAreaWrites,
} from "../src/infrastructure/staff/staff-practice-area-adapter.ts";
// DEV-001 pass 7: each page names its own route to the step-up gate.
import { stepUpGateOf, stepUpPrefixOf } from "./step-up-gate-pins.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(1);
const USER = id(2);
const MEMBERSHIP = id(40);
const REQUEST = id(50);
const AREA = id(20);
const SUB = id(31);
const T0 = "2026-11-29T12:00:00+00:00";
const T1 = "2026-11-29T12:05:00+00:00";

const header = (overrides = {}) => ({
  authorisation_id: MEMBERSHIP,
  attorney_id: id(3),
  display_name: "Synthetic Attorney",
  profile_state: "approved",
  jurisdiction_id: id(10),
  jurisdiction_name: "Synthetic A",
  practice_area_id: AREA,
  practice_area_name: "Synthetic area",
  status: "requested",
  requested_at: T0,
  decided_at: null,
  effective_from: null,
  effective_until: null,
  updated_at: T0,
  approved_areas: [],
  ...overrides,
});

const request = (overrides = {}) => ({
  id: REQUEST,
  attorney_id: id(3),
  jurisdiction_id: id(10),
  practice_area_id: AREA,
  authorisation_id: MEMBERSHIP,
  origin: "supplemental",
  request_kind: "area",
  state: "submitted",
  statement: "Synthetic statement.",
  answers: {},
  acknowledged_keys: [],
  subcategory_ids: [SUB],
  requirements: null,
  requirements_policy_version_id: null,
  submitted_at: T0,
  decided_at: null,
  created_at: T0,
  updated_at: T1,
  ...overrides,
});

function world(options = {}) {
  const calls = [];
  const rows = (value) => ({ kind: "rows", rows: value });
  const reads = {
    usersOf: async () =>
      rows([{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]),
    staffProfilesOf: async () =>
      rows([
        {
          id: id(4),
          user_id: USER,
          staff_state: options.staffState ?? "active",
        },
      ]),
    queue: async (tab, offset) => {
      calls.push(["queue", tab, offset]);
      return rows(options.queue ?? []);
    },
    review: async (membership) => {
      calls.push(["review", membership]);
      return rows(options.headers ?? [header()]);
    },
    requestsOf: async () => rows(options.requests ?? [request()]),
    eventsOf: async () => rows([]),
    subcategoriesOf: async () =>
      rows([
        {
          id: SUB,
          practice_area_id: AREA,
          code: "syn_reviewed",
          name: "Synthetic reviewed",
          active: true,
          approval_required: true,
          updated_at: T0,
        },
      ]),
    selectionsOf: async () => rows([]),
  };
  const writes = {
    review: async (input) => {
      calls.push(["write", input]);
      return (
        options.answer ?? {
          kind: "outcome",
          outcome: "applied",
          requestId: null,
          updatedAt: null,
        }
      );
    },
  };
  return {
    calls,
    sources: {
      session: { currentSubject: async () => ACCOUNT },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: ACCOUNT,
          emailConfirmedAt: T0,
        }),
      },
      reads: async () => reads,
      writes: async () => writes,
      clock: () => Date.parse("2026-11-29T13:00:00Z"),
    },
  };
}

const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of entries) {
    data.append(key, value);
  }
  return data;
};

test("SPA-1. the readers are strict and the tab and page values are fixed", () => {
  assert.equal(readReviewHeader(header()).status, "requested");
  assert.equal(readReviewHeader({ ...header(), extra: 1 }), null);
  assert.equal(readReviewHeader(header({ approved_areas: [1] })), null);
  assert.equal(
    readQueueRow({
      authorisation_id: MEMBERSHIP,
      request_id: null,
      attorney_id: id(3),
      display_name: null,
      profile_state: "approved",
      jurisdiction_id: id(10),
      jurisdiction_name: "Synthetic A",
      practice_area_name: "Synthetic area",
      membership_status: "requested",
      request_state: null,
      request_kind: null,
      origin: null,
      submitted_at: T0,
      updated_at: T0,
    }).requestId,
    null,
  );
  assert.equal(staffTabOf("decided"), "decided");
  assert.equal(staffTabOf("everything"), "waiting");
  assert.equal(staffPageOf("2"), 2);
  assert.equal(staffPageOf("-1"), 1);
  assert.equal(staffPageOf("99999999"), 1);
});

test("SPA-2. the queue asks the database's own scope-checked read for one tab and page; an inactive staff profile reads nothing", async () => {
  const w = world();
  const view = await resolveStaffPracticeAreaQueue(w.sources, "memberships", 3);
  assert.equal(view.status, "ready");
  assert.deepEqual(w.calls, [["queue", "memberships", 50]]);
  const inactive = world({ staffState: "deactivated" });
  assert.deepEqual(
    await resolveStaffPracticeAreaQueue(inactive.sources, "waiting", 1),
    { status: "denied" },
  );
  assert.deepEqual(inactive.calls, []);
});

test("SPA-3. one membership's review is the database's scope-checked header and its own requests; a membership the caller may not review is not found", async () => {
  const view = await resolveStaffPracticeAreaReview(
    world().sources,
    MEMBERSHIP,
  );
  assert.equal(view.status, "ready");
  assert.equal(view.openRequest.id, REQUEST);
  assert.deepEqual(
    await resolveStaffPracticeAreaReview(
      world({ headers: [] }).sources,
      MEMBERSHIP,
    ),
    { status: "not-found" },
  );
  assert.deepEqual(
    await resolveStaffPracticeAreaReview(
      world({ requests: [request({ authorisation_id: id(41) })] }).sources,
      MEMBERSHIP,
    ),
    { status: "unavailable" },
  );
});

test("SPA-4. a decision needs its message and internal note, sends the version read afresh, defaults the start to now and never sends the browser's version", async () => {
  const missing = world();
  const invalid = await reviewPracticeArea(
    missing.sources,
    form([
      ["membership", MEMBERSHIP],
      ["request", REQUEST],
      ["action", "deny"],
    ]),
  );
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(Object.keys(invalid.errors).sort(), ["message", "note"]);
  assert.ok(!missing.calls.some(([name]) => name === "write"));
  const w = world();
  const state = await reviewPracticeArea(
    w.sources,
    form([
      ["membership", MEMBERSHIP],
      ["request", REQUEST],
      ["action", "approve"],
      ["approved_subcategory", SUB],
      ["note", "Synthetic internal note."],
      ["version", "2000-01-01T00:00:00Z"],
    ]),
  );
  assert.deepEqual(state, { status: "outcome", outcome: "applied" });
  assert.deepEqual(w.calls.find(([name]) => name === "write")[1], {
    authorisationId: MEMBERSHIP,
    requestId: REQUEST,
    expectedUpdatedAt: T1,
    action: "approve",
    effectiveFrom: "2026-11-29T13:00:00Z",
    effectiveUntil: null,
    approvedSubcategoryIds: [SUB],
    message: null,
    note: "Synthetic internal note.",
  });
  const until = world();
  assert.equal(
    (
      await reviewPracticeArea(
        until.sources,
        form([
          ["membership", MEMBERSHIP],
          ["request", REQUEST],
          ["action", "approve"],
          ["effective_from", "2026-12-10"],
          ["effective_until", "2026-12-01"],
          ["note", "x"],
        ]),
      )
    ).status,
    "invalid",
  );
  // A membership action never names a request.
  const suspend = world();
  assert.deepEqual(
    await reviewPracticeArea(
      suspend.sources,
      form([
        ["membership", MEMBERSHIP],
        ["request", REQUEST],
        ["action", "suspend"],
        ["message", "Synthetic message."],
        ["note", "x"],
      ]),
    ),
    { status: "unavailable" },
  );
  assert.ok(!suspend.calls.some(([name]) => name === "write"));
  // A request that is not this membership's is denied before sending.
  const foreign = world();
  assert.deepEqual(
    await reviewPracticeArea(
      foreign.sources,
      form([
        ["membership", MEMBERSHIP],
        ["request", id(59)],
        ["action", "start_review"],
      ]),
    ),
    { status: "denied" },
  );
});

test("SPA-5. the adapter calls exactly the staff queue, review read and review function with their named arguments through the request's own client", async () => {
  const sent = [];
  const client = {
    rpc: async (name, args) => {
      sent.push([name, args]);
      return name === "staff_review_practice_area"
        ? { data: "applied", error: null }
        : { data: [], error: null };
    },
    from: () => {
      throw new Error("no table read here");
    },
  };
  const reads = await createStaffPracticeAreaReads(async () => client)();
  await reads.queue("waiting", 0);
  await reads.review(MEMBERSHIP);
  const writes = await createStaffPracticeAreaWrites(async () => client)();
  const answer = await writes.review({
    authorisationId: MEMBERSHIP,
    requestId: null,
    expectedUpdatedAt: T0,
    action: "reinstate",
    effectiveFrom: null,
    effectiveUntil: null,
    approvedSubcategoryIds: [],
    message: null,
    note: "x",
  });
  assert.equal(answer.outcome, "applied");
  assert.deepEqual(
    sent.map(([name, args]) => [name, Object.keys(args)]),
    [
      ["staff_practice_area_queue", ["p_tab", "p_offset"]],
      ["staff_practice_area_review", ["p_authorisation_id"]],
      [
        "staff_review_practice_area",
        [
          "p_authorisation_id",
          "p_request_id",
          "p_expected_updated_at",
          "p_action",
          "p_effective_from",
          "p_effective_until",
          "p_approved_subcategory_ids",
          "p_message",
          "p_note",
        ],
      ],
    ],
  );
});

test("SPA-6. the pages sit under Applications & verification behind the staff step-up gate, never indexed; the action asks the gate first", () => {
  // The navigation's view under Applications & verification.
  assert.ok(
    read("src/presentation/staff-workspace.tsx").includes(
      '          {\n            href: "/staff/verification/practice-areas",\n            label: "Practice areas",\n            surface: "verification",\n          },',
    ),
  );
  for (const file of [
    "app/staff/verification/practice-areas/page.tsx",
    "app/staff/verification/practice-areas/[authorisation]/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    // DEV-001 pass 7: naming the page's own route.
    assert.ok(code.includes(stepUpPrefixOf(file)), file);
    assert.doesNotMatch(
      code,
      /style=\{|dangerouslySetInnerHTML|\.from\(|process\.env/,
      file,
    );
  }
  const actions = codeOf(
    read("app/staff/verification/practice-areas/actions.ts"),
  );
  assert.equal(actions.match(/stepUpRefusal\("staff"\)/g).length, 1);
  assert.match(
    read("app/staff/verification/practice-areas/forms.tsx"),
    /^"use client";\n/,
  );
});
