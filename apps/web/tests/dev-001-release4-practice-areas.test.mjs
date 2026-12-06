// DEV-001 release 4 (UX plan WP2): practice areas chosen from the configured
// catalog, several at once, each its own request: one draft per area through
// the existing save (with its specializations and statement) and, after
// approval, its own submission; pairs the database would refuse are never
// offered or sent; each result is its own; the attorney's practice areas are
// one card per area and jurisdiction with plain reasons. Per-area
// independence stays exactly as the database enforces it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  MAX_BATCH_AREAS,
  startPracticeAreaRequests,
} from "../src/application/practice-areas.ts";
import {
  areaShownText,
  batchResultText,
} from "../src/presentation/practice-area-labels.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(1);
const USER = id(2);
const PROFILE = id(3);
const J_A = id(10);
const J_B = id(11);
const AREA = id(20);
const OTHER_AREA = id(21);
const SUB_ORDINARY = id(30);
const SUB_REVIEWED = id(31);
const MEMBERSHIP = id(40);
const T0 = "2026-11-29T12:00:00+00:00";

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
  held_subcategories: [],
  open_request_id: null,
  open_request_state: null,
  area_result: "eligible",
  area_reasons: [],
  listed: true,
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
  let saved = 0;
  const reads = {
    usersOf: async () =>
      rows([{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]),
    profilesOf: async () =>
      rows([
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
      ]),
    standing: async () => rows(options.standing ?? [membershipRow()]),
    requestsOf: async () => rows([]),
    eventsOf: async () => rows([]),
    documentsOf: async () => rows([]),
    licensesOf: async () =>
      rows([{ jurisdiction_id: J_A }, { jurisdiction_id: J_B }]),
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
  const writes = {
    save: async (input) => {
      calls.push(["save", input]);
      saved += 1;
      const answer = options.saveAnswers?.[saved - 1];
      return (
        answer ?? {
          kind: "outcome",
          outcome: "created",
          requestId: id(500 + saved),
          updatedAt: `2026-11-30T10:0${saved}:00+00:00`,
        }
      );
    },
    submit: async (...args) => {
      calls.push(["submit", ...args]);
      return {
        kind: "outcome",
        outcome: options.submitOutcome ?? "applied",
        requestId: null,
        updatedAt: null,
      };
    },
    withdraw: async () => ({ kind: "unreadable" }),
    setSubcategory: async () => ({ kind: "unreadable" }),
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
      directory: async () => ({
        jurisdictions: async () =>
          rows([
            {
              id: J_A,
              code: "SYN_A",
              name: "Synthetic A",
              lifecycle_state: "staged",
            },
            {
              id: J_B,
              code: "SYN_B",
              name: "Synthetic B",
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

const saves = (w) => w.calls.filter(([n]) => n === "save").map(([, i]) => i);
const submits = (w) => w.calls.filter(([n]) => n === "submit");

test("R4-PA1. several areas at once: one draft per area through the existing save, in order, each with only its pair, its own specializations and statement (no identity, status or decision); after approval each is submitted on its own at the version its save answered; each result is its own", async () => {
  const w = world();
  const state = await startPracticeAreaRequests(
    w.sources,
    form([
      ["area", `${J_A}:${OTHER_AREA}`],
      ["area", `${J_B}:${AREA}`],
      [`statement.${J_A}:${OTHER_AREA}`, "  Synthetic statement  "],
      [`subcategory.${J_B}:${AREA}`, SUB_ORDINARY],
      [`subcategory.${J_B}:${AREA}`, SUB_REVIEWED],
      ["attorney_id", id(99)],
      ["status", "authorised"],
    ]),
  );
  assert.deepEqual(saves(w), [
    {
      requestId: null,
      expectedUpdatedAt: null,
      jurisdictionId: J_A,
      practiceAreaId: OTHER_AREA,
      kind: "area",
      statement: "Synthetic statement",
      answers: {},
      acknowledgedKeys: [],
      subcategoryIds: [],
    },
    {
      requestId: null,
      expectedUpdatedAt: null,
      jurisdictionId: J_B,
      practiceAreaId: AREA,
      kind: "area",
      statement: null,
      answers: {},
      acknowledgedKeys: [],
      subcategoryIds: [SUB_ORDINARY, SUB_REVIEWED],
    },
  ]);
  assert.deepEqual(submits(w), [
    ["submit", id(501), "2026-11-30T10:01:00+00:00"],
    ["submit", id(502), "2026-11-30T10:02:00+00:00"],
  ]);
  assert.deepEqual(state, {
    status: "batch",
    results: [
      {
        jurisdictionId: J_A,
        practiceAreaId: OTHER_AREA,
        saved: "created",
        submitted: "applied",
        requestId: id(501),
      },
      {
        jurisdictionId: J_B,
        practiceAreaId: AREA,
        saved: "created",
        submitted: "applied",
        requestId: id(502),
      },
    ],
  });
});

test("R4-PA2. what the database would refuse is never sent: an approved (or suspended) pair, an unlicensed jurisdiction, an unknown area, another area's specialization, a malformed pair or more than the bound refuse the whole form before any save; under review nothing is started", async () => {
  for (const [label, entries] of [
    ["approved pair", [["area", `${J_A}:${AREA}`]]],
    ["unlicensed", [["area", `${id(12)}:${AREA}`]]],
    ["unknown area", [["area", `${J_A}:${id(29)}`]]],
    ["malformed", [["area", `${J_A}:${OTHER_AREA}:x`]]],
    [
      "another area's specialization",
      [
        ["area", `${J_B}:${OTHER_AREA}`],
        [`subcategory.${J_B}:${OTHER_AREA}`, SUB_ORDINARY],
      ],
    ],
    ["none", []],
  ]) {
    const w = world();
    const state = await startPracticeAreaRequests(w.sources, form(entries));
    assert.equal(state.status, "invalid", label);
    assert.deepEqual(saves(w), [], label);
  }
  const suspended = world({
    standing: [membershipRow({ status: "suspended" })],
  });
  assert.equal(
    (
      await startPracticeAreaRequests(
        suspended.sources,
        form([["area", `${J_A}:${AREA}`]]),
      )
    ).status,
    "invalid",
  );
  const many = world();
  const tooMany = Array.from({ length: MAX_BATCH_AREAS + 1 }, (_, n) => [
    "area",
    `${J_B}:${id(700 + n)}`,
  ]);
  assert.equal(
    (await startPracticeAreaRequests(many.sources, form(tooMany))).status,
    "invalid",
  );
  assert.deepEqual(saves(many), []);
  const reviewing = world({ stage: "under_review" });
  const locked = await startPracticeAreaRequests(
    reviewing.sources,
    form([["area", `${J_B}:${AREA}`]]),
  );
  assert.equal(locked.status, "outcome");
  assert.equal(locked.outcome, "locked");
  assert.deepEqual(saves(reviewing), []);
});

test("R4-PA3. before approval the drafts go with the application (saved, never submitted on their own); one area's refusal never stops another's; each result is worded plainly", async () => {
  const applicant = world({ stage: "applicant", standing: [] });
  const state = await startPracticeAreaRequests(
    applicant.sources,
    form([
      ["area", `${J_A}:${AREA}`],
      ["area", `${J_B}:${OTHER_AREA}`],
    ]),
  );
  assert.equal(saves(applicant).length, 2);
  assert.deepEqual(submits(applicant), []);
  assert.deepEqual(
    state.results.map((r) => [r.saved, r.submitted]),
    [
      ["created", null],
      ["created", null],
    ],
  );
  assert.equal(
    batchResultText(state.results[0]).text,
    "Added. It’s sent with your application.",
  );
  const mixed = world({
    saveAnswers: [
      {
        kind: "outcome",
        outcome: "conflict",
        requestId: null,
        updatedAt: null,
      },
    ],
    submitOutcome: "incomplete",
  });
  const answered = await startPracticeAreaRequests(
    mixed.sources,
    form([
      ["area", `${J_B}:${AREA}`],
      ["area", `${J_B}:${OTHER_AREA}`],
    ]),
  );
  assert.deepEqual(
    answered.results.map((r) => [r.saved, r.submitted]),
    [
      ["conflict", null],
      ["created", "incomplete"],
    ],
  );
  assert.equal(submits(mixed).length, 1);
  assert.match(
    batchResultText(answered.results[0]).text,
    /Already requested or approved/,
  );
  assert.match(
    batchResultText(answered.results[1]).text,
    /Saved as a draft\. Add the details Rosuno asks for/,
  );
});

test("R4-PA4. plain reasons for attorneys, never the review staff's factor wording", () => {
  assert.equal(
    areaShownText({ listed: true, waitlist: false, reasons: [] }),
    "Shown when clients filter by this practice area.",
  );
  assert.equal(
    areaShownText({ listed: false, waitlist: true, reasons: [] }),
    "Shown once Rosuno opens in this jurisdiction.",
  );
  assert.equal(
    areaShownText({
      listed: false,
      waitlist: false,
      reasons: ["authorisation_not_current"],
    }),
    "This approval isn’t in effect right now.",
  );
  assert.match(
    areaShownText({
      listed: false,
      waitlist: false,
      reasons: ["no_record_determined"],
    }),
    /^Shown once your profile is listed in this jurisdiction\./,
  );
  const cards = codeOf(read("app/attorney/practice-areas/cards.tsx"));
  assert.doesNotMatch(cards, /reasonLabel|professional-labels/);
});

test("R4-PA5. the page and the wizard step: the catalog picker (tabs per jurisdiction, a searchable list of startable areas, each chosen area's specializations and statement posted with its pair) and one card per area and jurisdiction instead of tables split by state; nothing editable while under review; CSP holds", () => {
  const page = codeOf(read("app/attorney/practice-areas/page.tsx"));
  assert.doesNotMatch(page, /<Table\b|RequestRows|StartRequestForm/);
  assert.ok(page.includes("<CatalogPicker"));
  assert.ok(
    // DEV-001 release 6 (pass 18e): and whether this is a test environment
    // (configuration's asks marked as test configuration); as strict.
    page.includes(
      "<PracticeAreaCards\n          view={view}\n          applicant={applicant}\n          testEnvironment={isPreProductionEnvironment()}\n        />",
    ),
  );
  const professional = codeOf(read("app/attorney/professional/page.tsx"));
  // DEV-001 release 6 (pass 18a) re-pin: the application's section is the
  // practice-area selector (saved as ticked), and read only once sent; the
  // Public profile keeps the catalog picker for further areas.
  assert.ok(professional.includes("<PracticeAreaSelector"));
  assert.ok(professional.includes("<CatalogPicker"));
  assert.ok(
    professional.includes(
      '<PracticeAreaCards\n              view={areas}\n              applicant={view.stage === "applicant"}\n              readOnly\n',
    ),
  );
  assert.ok(professional.includes(") : view.editable && areas.canRequest ? ("));
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.ok(forms.includes('<input type="hidden" name="area" value={pair} />'));
  assert.ok(forms.includes("name={`subcategory.${pair}`}"));
  assert.ok(forms.includes("name={`statement.${pair}`}"));
  assert.ok(
    forms.includes('<span className="tag rz-pa-review">Needs review</span>'),
  );
  assert.ok(forms.includes("useForm(startRequests)"));
  const cards = codeOf(read("app/attorney/practice-areas/cards.tsx"));
  // DEV-001 release 5 (pass 16b) re-pin: in the application's practice
  // areas section a draft's card holds its specializations and note only
  // (what configuration requires is under Verification & documents);
  // elsewhere the whole draft form, as before; nothing while read only.
  assert.ok(
    cards.includes(
      '{!readOnly &&\n            request !== null &&\n            request.state === "draft" &&\n            verificationHref !== null ? (',
    ),
  );
  assert.ok(
    cards.includes(
      ') : !readOnly && request !== null && request.state === "draft" ? (',
    ),
  );
  assert.ok(cards.includes('fields="specializations"'));
  assert.ok(cards.includes("idPrefix={`pa-${request.id}`}"));
  const actions = codeOf(read("app/attorney/practice-areas/actions.ts"));
  assert.ok(
    actions.includes(
      "return gated(() =>\n    startPracticeAreaRequests(PRACTICE_AREA_SOURCES, formData),\n  );",
    ),
  );
  for (const file of [
    "app/attorney/practice-areas/page.tsx",
    "app/attorney/practice-areas/forms.tsx",
    "app/attorney/practice-areas/cards.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
});
