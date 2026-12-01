// DEV-001 pass 5: the attorney's practice areas and specializations (the
// owner's requirement keeping licensure, Rosuno-approved practice areas,
// subcategories and certifications apart).
//
// The application boundary over fake ports: strict readers, the completeness
// pre-check, the outcome mapping, that no browser input chooses an identity,
// a membership status or the key of an existing request, and the adapter's
// literal calls. Every account, profile, request and id is synthetic test
// data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  completenessGaps,
  readEvent,
  readMembership,
  readRequest,
  readSubcategory,
  requirementsOf,
  resolvePracticeAreaOverview,
  resolvePracticeAreaRequest,
  savePracticeAreaRequest,
  setPracticeSubcategory,
  startPracticeAreaRequest,
  submitPracticeAreaRequest,
  withdrawPracticeAreaRequest,
  applicationAreasFrom,
} from "../src/application/practice-areas.ts";
import {
  createPracticeAreaReads,
  createPracticeAreaWrites,
  saveAnswerOf,
  textAnswerOf,
} from "../src/infrastructure/professional/practice-area-adapter.ts";
import {
  APPROVAL_NOTE,
  OUTCOME_MESSAGES,
  PUBLIC_AREAS_NOTE,
} from "../src/presentation/practice-area-labels.ts";
// DEV-001 pass 7: each page names its own route to the step-up gate.
import { stepUpGateOf, stepUpPrefixOf } from "./step-up-gate-pins.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(1);
const USER = id(2);
const PROFILE = id(3);
const J_A = id(10);
const AREA = id(20);
const OTHER_AREA = id(21);
const SUB_ORDINARY = id(30);
const SUB_REVIEWED = id(31);
const MEMBERSHIP = id(40);
const REQUEST = id(50);
const FOREIGN_REQUEST = id(51);
const T0 = "2026-11-29T12:00:00+00:00";
const T1 = "2026-11-29T12:05:00+00:00";

const REQUIREMENTS = Object.freeze({
  statement_required: true,
  questions: [
    {
      key: "experience",
      label: "Synthetic experience",
      help: null,
      required: true,
      max_length: 20,
    },
  ],
  documents: { required: false, max_count: 0 },
  acknowledgments: [{ key: "accuracy", text: "[final text pending counsel]" }],
});

const membershipRow = (overrides = {}) => ({
  authorisation_id: MEMBERSHIP,
  jurisdiction_id: J_A,
  jurisdiction_code: "SYN_A",
  jurisdiction_name: "Synthetic A",
  jurisdiction_waitlist: false,
  license_on_file: true,
  practice_area_id: AREA,
  practice_area_name: "Synthetic area",
  status: "authorised",
  effective_from: T0,
  effective_until: null,
  updated_at: T0,
  held_subcategories: ["Synthetic ordinary"],
  open_request_id: null,
  open_request_state: null,
  area_result: "eligible",
  area_reasons: [],
  listed: true,
  ...overrides,
});

const requestRow = (overrides = {}) => ({
  id: REQUEST,
  attorney_id: PROFILE,
  jurisdiction_id: J_A,
  practice_area_id: AREA,
  authorisation_id: null,
  origin: "supplemental",
  request_kind: "area",
  state: "draft",
  statement: null,
  answers: {},
  acknowledged_keys: [],
  subcategory_ids: [],
  requirements: REQUIREMENTS,
  requirements_policy_version_id: id(60),
  submitted_at: null,
  decided_at: null,
  created_at: T0,
  updated_at: T1,
  ...overrides,
});

const subcategoryRow = (sid, approval) => ({
  id: sid,
  practice_area_id: AREA,
  code: approval ? "syn_reviewed" : "syn_ordinary",
  name: approval ? "Synthetic reviewed" : "Synthetic ordinary",
  active: true,
  approval_required: approval,
  updated_at: T0,
});

function world(options = {}) {
  const calls = [];
  const rows = (value) => ({ kind: "rows", rows: value });
  const reads = {
    usersOf: async (account) => {
      calls.push(["usersOf", account]);
      return rows([
        { id: USER, auth_user_id: ACCOUNT, account_state: "active" },
      ]);
    },
    profilesOf: async (user) => {
      calls.push(["profilesOf", user]);
      return rows([
        {
          id: PROFILE,
          user_id: USER,
          display_name: "Synthetic Attorney",
          headline: null,
          bio: null,
          years_experience: 3,
          profile_state: options.stage ?? "approved",
          created_at: T0,
          updated_at: T0,
        },
      ]);
    },
    standing: async () => rows(options.standing ?? [membershipRow()]),
    requestsOf: async (attorney) => {
      calls.push(["requestsOf", attorney]);
      return rows(options.requests ?? [requestRow()]);
    },
    eventsOf: async () => rows([]),
    documentsOf: async () => rows([]),
    licensesOf: async () => rows([{ jurisdiction_id: J_A }]),
    practiceAreas: async () =>
      rows([
        { id: AREA, code: "syn_area", name: "Synthetic area", active: true },
        {
          id: OTHER_AREA,
          code: "syn_other",
          name: "Synthetic other",
          active: true,
        },
      ]),
    subcategories: async () =>
      rows([
        subcategoryRow(SUB_ORDINARY, false),
        subcategoryRow(SUB_REVIEWED, true),
      ]),
  };
  const answer = (outcome, extra = {}) => ({
    kind: "outcome",
    outcome,
    requestId: null,
    updatedAt: null,
    ...extra,
  });
  const writes = {
    save: async (input) => {
      calls.push(["save", input]);
      return options.saveAnswer ?? answer("created", { requestId: REQUEST });
    },
    submit: async (...args) => {
      calls.push(["submit", ...args]);
      return options.writeAnswer ?? answer("applied");
    },
    withdraw: async (...args) => {
      calls.push(["withdraw", ...args]);
      return options.writeAnswer ?? answer("applied");
    },
    setSubcategory: async (...args) => {
      calls.push(["setSubcategory", ...args]);
      return options.writeAnswer ?? answer("applied");
    },
  };
  return {
    calls,
    sources: {
      session: {
        currentSubject: async () => (options.signedOut ? null : ACCOUNT),
      },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: ACCOUNT,
          emailConfirmedAt: T0,
        }),
      },
      reads: async () => reads,
      directory: async () => ({
        jurisdictions: async () =>
          rows([
            {
              id: J_A,
              code: "SYN_A",
              name: "Synthetic A",
              lifecycle_state: "staged",
            },
          ]),
      }),
      writes: async () => writes,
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

test("PA-APP-1. the readers are strict: memberships, requests, events, subcategories and requirements read exactly their columns and shapes; anything else is unreadable", () => {
  assert.equal(readMembership(membershipRow()).status, "authorised");
  assert.equal(readMembership({ ...membershipRow(), extra: 1 }), null);
  assert.equal(readMembership(membershipRow({ listed: "yes" })), null);
  assert.equal(
    readMembership(membershipRow({ status: "odd" })).status,
    "other",
  );
  const request = readRequest(requestRow());
  assert.equal(request.kind, "area");
  assert.equal(request.requirements.questions[0].maxLength, 20);
  assert.equal(readRequest(requestRow({ state: "approvedish" })), null);
  assert.equal(readRequest(requestRow({ answers: { Bad: "x" } })), null);
  assert.equal(readRequest(requestRow({ subcategory_ids: ["x"] })), null);
  assert.equal(requirementsOf(null), null);
  assert.equal(requirementsOf({ statement_required: true }), undefined);
  assert.equal(
    readEvent({
      id: id(70),
      request_id: REQUEST,
      authorisation_id: MEMBERSHIP,
      event_type: "approved",
      actor_kind: "staff",
      message_to_attorney: null,
      occurred_at: T0,
    }).type,
    "approved",
  );
  assert.equal(
    readEvent({
      id: id(70),
      request_id: REQUEST,
      authorisation_id: MEMBERSHIP,
      event_type: "approved",
      actor_kind: "staff_member",
      message_to_attorney: null,
      occurred_at: T0,
    }),
    null,
  );
  assert.equal(
    readSubcategory(subcategoryRow(SUB_REVIEWED, true)).approvalRequired,
    true,
  );
  assert.equal(
    readSubcategory({ ...subcategoryRow(SUB_REVIEWED, true), extra: 1 }),
    null,
  );
});

test("PA-APP-2. the completeness pre-check names each missing statement, required answer, acknowledgment and document; no requirements asks for nothing", () => {
  const requirements = requirementsOf(REQUIREMENTS);
  assert.deepEqual(
    completenessGaps(requirements, {
      statement: null,
      answers: {},
      acknowledgedKeys: [],
      documents: 0,
    }).map((g) => g.kind),
    ["statement", "answer", "acknowledgment"],
  );
  assert.deepEqual(
    completenessGaps(requirements, {
      statement: "Synthetic",
      answers: { experience: "x" },
      acknowledgedKeys: ["accuracy"],
      documents: 0,
    }),
    [],
  );
  assert.deepEqual(
    completenessGaps(requirements, {
      statement: "Synthetic",
      answers: { experience: "x" },
      acknowledgedKeys: ["accuracy"],
      documents: 1,
    }).map((g) => g.kind),
    ["documents"],
  );
  assert.deepEqual(
    completenessGaps(null, {
      statement: null,
      answers: {},
      acknowledgedKeys: [],
      documents: 0,
    }),
    [],
  );
});

test("PA-APP-3. the overview reads only the verified attorney's own records; a signed-out visitor reads nothing", async () => {
  const w = world();
  const view = await resolvePracticeAreaOverview(w.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.memberships[0].listed, true);
  // DEV-001 release 5 (pass 16b): and whether Rosuno is paused there.
  assert.deepEqual(view.jurisdictions, [
    { id: J_A, name: "Synthetic A", waitlist: false, paused: false },
  ]);
  assert.ok(
    w.calls.some(([name, arg]) => name === "requestsOf" && arg === PROFILE),
  );
  const out = world({ signedOut: true });
  assert.deepEqual(await resolvePracticeAreaOverview(out.sources), {
    status: "sign-in-required",
  });
  assert.deepEqual(out.calls, []);
  // A request of another attorney in the answer makes the read unavailable.
  const odd = world({ requests: [requestRow({ attorney_id: id(99) })] });
  assert.deepEqual(await resolvePracticeAreaOverview(odd.sources), {
    status: "unavailable",
  });
  // Under review no new request is offered.
  const reviewing = await resolvePracticeAreaOverview(
    world({ stage: "under_review" }).sources,
  );
  assert.equal(reviewing.canRequest, false);
});

test("PA-APP-4. starting a request sends only a licensed jurisdiction and an active practice area (or one approval-required specialization) with no identity, status or decision", async () => {
  const w = world();
  const state = await startPracticeAreaRequest(
    w.sources,
    form([
      ["kind", "area"],
      ["jurisdiction", J_A],
      ["practice_area", AREA],
      ["attorney_id", id(99)],
      ["status", "authorised"],
    ]),
  );
  assert.deepEqual(state, {
    status: "outcome",
    outcome: "created",
    requestId: REQUEST,
  });
  const save = w.calls.find(([name]) => name === "save")[1];
  assert.deepEqual(save, {
    requestId: null,
    expectedUpdatedAt: null,
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    kind: "area",
    statement: null,
    answers: {},
    acknowledgedKeys: [],
    subcategoryIds: [],
  });
  const unlicensed = world();
  const refused = await startPracticeAreaRequest(
    unlicensed.sources,
    form([
      ["jurisdiction", id(11)],
      ["practice_area", AREA],
    ]),
  );
  assert.equal(refused.status, "invalid");
  assert.ok(!unlicensed.calls.some(([name]) => name === "save"));
  const ordinary = world();
  assert.equal(
    (
      await startPracticeAreaRequest(
        ordinary.sources,
        form([
          ["kind", "subcategories"],
          ["jurisdiction", J_A],
          ["practice_area", AREA],
          ["subcategory", SUB_ORDINARY],
        ]),
      )
    ).status,
    "invalid",
  );
});

test("PA-APP-5. saving uses the stored key of the attorney's own request, sends only configured answers within their maximum, and maps each outcome; another attorney's request is denied before anything is sent", async () => {
  const w = world({
    saveAnswer: {
      kind: "outcome",
      outcome: "applied",
      requestId: REQUEST,
      updatedAt: T1,
    },
  });
  const state = await savePracticeAreaRequest(
    w.sources,
    form([
      ["request", REQUEST],
      ["jurisdiction_id", id(11)],
      ["practice_area_id", OTHER_AREA],
      ["statement", "  Synthetic statement.  "],
      ["answer.experience", "Synthetic years"],
      ["answer.unconfigured", "dropped"],
      ["ack.accuracy", "yes"],
      ["subcategory", SUB_ORDINARY],
    ]),
  );
  assert.equal(state.status, "outcome");
  assert.equal(state.outcome, "applied");
  const save = w.calls.find(([name]) => name === "save")[1];
  assert.deepEqual(save, {
    requestId: REQUEST,
    expectedUpdatedAt: T1,
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    kind: "area",
    statement: "Synthetic statement.",
    answers: { experience: "Synthetic years" },
    acknowledgedKeys: ["accuracy"],
    subcategoryIds: [SUB_ORDINARY],
  });
  const long = world();
  assert.equal(
    (
      await savePracticeAreaRequest(
        long.sources,
        form([
          ["request", REQUEST],
          ["answer.experience", "x".repeat(21)],
        ]),
      )
    ).status,
    "invalid",
  );
  assert.ok(!long.calls.some(([name]) => name === "save"));
  const foreign = world();
  assert.deepEqual(
    await savePracticeAreaRequest(
      foreign.sources,
      form([["request", FOREIGN_REQUEST]]),
    ),
    { status: "denied" },
  );
  assert.ok(!foreign.calls.some(([name]) => name === "save"));
  for (const outcome of [
    "incomplete",
    "requirements_changed",
    "configuration_unavailable",
    "rate_limited",
    "locked",
    "conflict",
  ]) {
    assert.ok(OUTCOME_MESSAGES[outcome].body.length > 0, outcome);
    const answered = world({
      writeAnswer: {
        kind: "outcome",
        outcome,
        requestId: null,
        updatedAt: null,
      },
    });
    assert.equal(
      (
        await submitPracticeAreaRequest(
          answered.sources,
          form([["request", REQUEST]]),
        )
      ).outcome,
      outcome,
    );
  }
  const lost = world({ writeAnswer: { kind: "unreadable" } });
  assert.equal(
    (
      await withdrawPracticeAreaRequest(
        lost.sources,
        form([["request", REQUEST]]),
      )
    ).outcome,
    "unknown",
  );
  const rejected = world({ writeAnswer: { kind: "rejected" } });
  assert.deepEqual(
    await withdrawPracticeAreaRequest(
      rejected.sources,
      form([["request", REQUEST]]),
    ),
    { status: "unavailable" },
  );
});

test("PA-APP-6. submit and withdraw send the attorney's own request with its fresh version; a specialization change names only the attorney's own membership", async () => {
  const w = world();
  await submitPracticeAreaRequest(w.sources, form([["request", REQUEST]]));
  await withdrawPracticeAreaRequest(w.sources, form([["request", REQUEST]]));
  assert.deepEqual(
    w.calls.filter(([name]) => name === "submit" || name === "withdraw"),
    [
      ["submit", REQUEST, T1],
      ["withdraw", REQUEST, T1],
    ],
  );
  const s = world();
  assert.equal(
    (
      await setPracticeSubcategory(
        s.sources,
        form([
          ["membership", MEMBERSHIP],
          ["subcategory", SUB_ORDINARY],
          ["selected", "yes"],
        ]),
      )
    ).outcome,
    "applied",
  );
  assert.deepEqual(s.calls.at(-1), [
    "setSubcategory",
    MEMBERSHIP,
    SUB_ORDINARY,
    true,
  ]);
  const foreign = world();
  assert.deepEqual(
    await setPracticeSubcategory(
      foreign.sources,
      form([
        ["membership", id(98)],
        ["subcategory", SUB_ORDINARY],
        ["selected", "yes"],
      ]),
    ),
    { status: "denied" },
  );
  assert.ok(!foreign.calls.some(([name]) => name === "setSubcategory"));
});

test("PA-APP-7. one request's page reads only one of the attorney's own requests; the application rule needs a complete application draft or a requested area", async () => {
  const w = world({
    requests: [
      requestRow({
        state: "information_requested",
        authorisation_id: MEMBERSHIP,
        submitted_at: T0,
      }),
    ],
  });
  const view = await resolvePracticeAreaRequest(w.sources, REQUEST);
  assert.equal(view.status, "ready");
  assert.equal(view.editable, true);
  assert.equal(view.canSubmit, false);
  assert.deepEqual(
    view.gaps.map((g) => g.kind),
    ["statement", "answer", "acknowledgment"],
  );
  assert.deepEqual(
    await resolvePracticeAreaRequest(world().sources, FOREIGN_REQUEST),
    { status: "not-found" },
  );
  assert.deepEqual(
    await resolvePracticeAreaRequest(world().sources, "not-a-uuid"),
    { status: "not-found" },
  );
  const overview = await resolvePracticeAreaOverview(
    world({
      stage: "applicant",
      standing: [],
      requests: [requestRow({ origin: "application" })],
    }).sources,
  );
  assert.equal(applicationAreasFrom(overview).status, "incomplete");
  const none = await resolvePracticeAreaOverview(
    world({ stage: "applicant", standing: [], requests: [] }).sources,
  );
  assert.equal(applicationAreasFrom(none).status, "none");
});

test("PA-APP-8. the adapter reads answers strictly and calls exactly the attorney functions with their named arguments through the request's own client", async () => {
  assert.equal(
    textAnswerOf({ data: "applied", error: null }).outcome,
    "applied",
  );
  assert.equal(
    textAnswerOf({ data: "authorised", error: null }).kind,
    "unreadable",
  );
  assert.equal(
    textAnswerOf({ data: null, error: { code: "42501" }, status: 403 }).kind,
    "rejected",
  );
  assert.equal(
    saveAnswerOf({
      data: [{ outcome: "created", request_id: REQUEST, updated_at: T1 }],
      error: null,
    }).requestId,
    REQUEST,
  );
  assert.equal(
    saveAnswerOf({
      data: [{ outcome: "created", request_id: null, updated_at: null }],
      error: null,
    }).kind,
    "unreadable",
  );
  assert.equal(
    saveAnswerOf({
      data: [{ outcome: "created", request_id: REQUEST, updated_at: T1, x: 1 }],
      error: null,
    }).kind,
    "unreadable",
  );
  const sent = [];
  const client = {
    rpc: async (name, args) => {
      sent.push([name, args]);
      return name === "attorney_save_practice_area_request"
        ? {
            data: [{ outcome: "applied", request_id: REQUEST, updated_at: T1 }],
            error: null,
          }
        : { data: "applied", error: null };
    },
  };
  const writes = await createPracticeAreaWrites(async () => client)();
  await writes.save({
    requestId: REQUEST,
    expectedUpdatedAt: T1,
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    kind: "area",
    statement: null,
    answers: {},
    acknowledgedKeys: [],
    subcategoryIds: [],
  });
  await writes.submit(REQUEST, T1);
  await writes.withdraw(REQUEST, T1);
  await writes.setSubcategory(MEMBERSHIP, SUB_ORDINARY, false);
  assert.deepEqual(
    sent.map(([name, args]) => [name, Object.keys(args)]),
    [
      [
        "attorney_save_practice_area_request",
        [
          "p_request_id",
          "p_expected_updated_at",
          "p_jurisdiction_id",
          "p_practice_area_id",
          "p_request_kind",
          "p_statement",
          "p_answers",
          "p_acknowledged_keys",
          "p_subcategory_ids",
        ],
      ],
      [
        "attorney_submit_practice_area_request",
        ["p_request_id", "p_expected_updated_at"],
      ],
      [
        "attorney_withdraw_practice_area_request",
        ["p_request_id", "p_expected_updated_at"],
      ],
      [
        "attorney_set_practice_subcategory",
        ["p_authorisation_id", "p_subcategory_id", "p_selected"],
      ],
    ],
  );
  assert.equal(typeof createPracticeAreaReads, "function");
  // No write names an attorney, a User or a decision.
  for (const [, args] of sent) {
    for (const key of Object.keys(args)) {
      assert.doesNotMatch(
        key,
        /actor|user|staff|grant|attorney_id|status|decision/,
        key,
      );
    }
  }
});

test("PA-APP-9. the pages and actions: server pages behind the step-up gate, never indexed; every action asks the gate first; the fixed copy says Rosuno approval is not a licence or a specialist certification", () => {
  for (const file of [
    "app/attorney/practice-areas/page.tsx",
    "app/attorney/practice-areas/requests/[request]/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(read(file), /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    // DEV-001 pass 7: naming the page's own route.
    assert.ok(code.includes(stepUpPrefixOf(file)), file);
    assert.doesNotMatch(
      code,
      /style=\{|dangerouslySetInnerHTML|\.from\(|process\.env/,
      file,
    );
  }
  const actions = codeOf(read("app/attorney/practice-areas/actions.ts"));
  assert.match(
    read("app/attorney/practice-areas/actions.ts"),
    /^"use server";\n/,
  );
  assert.equal(actions.match(/stepUpRefusal\(/g).length, 1);
  assert.equal(
    actions.match(/return gated\(\(\) =>/g).length,
    [...actions.matchAll(/^export async function (\w+)\(/gm)].length,
  );
  assert.doesNotMatch(actions, /_previous\./);
  const forms = read("app/attorney/practice-areas/forms.tsx");
  assert.match(forms, /^"use client";\n/);
  assert.doesNotMatch(forms, /infrastructure|style=\{/);
  assert.match(
    APPROVAL_NOTE,
    /not a licence and not a specialist certification/,
  );
  assert.match(
    PUBLIC_AREAS_NOTE,
    /not a licence and not a specialist certification/,
  );
  // The professional page no longer requests or changes practice areas
  // itself; it links to the practice areas page.
  const professional = read("app/attorney/professional/page.tsx");
  assert.doesNotMatch(
    professional,
    /PracticeAreaRequestForm|PracticeAreaChangeForm/,
  );
  assert.match(professional, /href="\/attorney\/practice-areas"/);
  // The staff verification review links to the practice-area review and no
  // longer decides practice areas itself. DEV-001 release 4 (pass 15a): the
  // record is drawn by record.tsx.
  const staff = read("app/staff/verification/record.tsx");
  assert.doesNotMatch(staff, /DecisionForm/);
  assert.match(
    staff,
    /\/staff\/verification\/practice-areas\/\$\{record\.id\}/,
  );
});
