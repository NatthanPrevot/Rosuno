// DEV-001 release 6, pass 18b: the cohesive booking flow (the legal matter
// answered inline in the booking Review), the bounded read-path drain of due
// jobs, the Review's hold period read from the existing policy, the payment
// status lines from authoritative state only, and the account avatar menu
// and notification popover in every shell. Synthetic values only; the
// database side is proven in dev-001-release6-pass18b-db-proof.mjs.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  bookingMatterFormOf,
  bookingReviewDestinationOf,
  submitBookingMatter,
} from "../src/application/booking-matter.ts";
import {
  checkBookingMatterAnswers,
  resolveBookingMatterForm,
} from "../src/application/client-intake.ts";
import { resolvePaymentReviewOpen } from "../src/application/client-payments.ts";
import {
  resolveCounterpartZone,
  resolveDeadlinePreview,
  resolveNotSentReason,
  resolveRequestResponsePreview,
  resolveReviewResponseWindow,
  resolveReviewTiming,
} from "../src/application/consultation-request.ts";
import {
  bookingChoiceFrom,
  selectionFields,
  selectionFrom,
} from "../src/application/sign-in-continuation.ts";
import {
  accountMenuLinksOf,
  accountSummaryOf,
} from "../src/application/workspace-routing.ts";
import {
  READ_PATH_GENERAL_INTERVAL_MS,
  READ_PATH_SCOPED_INTERVAL_MS,
  scheduleReadPathDrain,
} from "../src/infrastructure/jobs/read-path-drain.ts";
import {
  HOLD_RELEASED_LINE,
  HOLD_RELEASING_LINE,
  PAYMENT_REVIEW_LINE,
  REFUND_IN_PROGRESS_LINE,
  paymentStatusLines,
} from "../src/presentation/payment-labels.ts";
import {
  BOOKING_MATTER_PREFILLED,
  bookingMatterPrefilledText,
  moneyText,
  responseWindowText,
} from "../src/presentation/request-labels.ts";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const repo = (path) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rows = (list) => ({ kind: "rows", rows: list });
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

// ---------------------------------------------------------------------------
// A transpiling loader for the presentation modules (as pass 18a's)
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-18b-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const appLink = writeAppLink(directory);
const loaded = new Map();

async function load(path) {
  if (loaded.has(path)) {
    return loaded.get(path);
  }
  const output = ts.transpileModule(read(path), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], path);
  const imports = [];
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      if (specifier === "next/navigation") {
        return `${keyword}"${appLinkNavigation(directory)}"`;
      }
      const target = new URL(specifier, new URL(path, appRoot));
      if (
        target.href === new URL("src/presentation/app-link.tsx", appRoot).href
      ) {
        return `${keyword}"${appLink}"`;
      }
      if (specifier.endsWith(".tsx")) {
        const relative = target.pathname.slice(appRoot.pathname.length);
        imports.push(relative);
        return `${keyword}"${pathToFileURL(join(directory, `${relative.replace(/[/[\]]/g, "_")}.mjs`)).href}"`;
      }
      return `${keyword}"${target.href}"`;
    },
  );
  for (const dependency of imports) {
    await load(dependency);
  }
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  const module = await import(pathToFileURL(join(directory, name)).href);
  loaded.set(path, module);
  return module;
}

// ---------------------------------------------------------------------------
// Synthetic client intake sources (as client-intake.test.mjs's)
// ---------------------------------------------------------------------------

const V1 = JSON.parse(
  readFileSync(
    new URL("./fixtures/intake-questions-v1.canonical.txt", import.meta.url),
    "utf8",
  ),
);
const ACCOUNT = ID(101);
const USER = ID(201);
const CLIENT = ID(301);
const DRAFT = ID(401);
const V1_ID = ID(501);
const AREA = ID(601);
const J_A = ID(701);
const ATTORNEY = ID(801);
const REFERRAL = ID(901);
const PAYMENT = ID(951);
const T = (minute) =>
  `2026-12-01T10:${String(minute).padStart(2, "0")}:00+00:00`;

function intakeSources(overrides = {}) {
  const calls = [];
  const state = {
    subject: ACCOUNT,
    intakes: [],
    revisions: [],
    sets: [
      {
        id: V1_ID,
        version_key: "intake-questions-v1",
        definition: V1,
        published_at: T(0),
      },
    ],
    ...overrides,
  };
  const sources = {
    session: { currentSubject: async () => state.subject },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: state.subject,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async (a) =>
        rows(
          a === ACCOUNT
            ? [{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]
            : [],
        ),
      clientProfilesOf: async (u) =>
        rows(u === USER ? [{ id: CLIENT, user_id: USER }] : []),
      intakesOf: async (c, offset, count) =>
        rows(
          state.intakes
            .filter((i) => i.client_id === c)
            .slice(offset, offset + count),
        ),
      intakeOf: async (c, intake) =>
        rows(state.intakes.filter((i) => i.client_id === c && i.id === intake)),
      latestRevisionSummaryOf: async () => rows([]),
      latestRevisionOf: async (intake) =>
        rows(state.revisions.filter((r) => r.intake_id === intake)),
      questionSets: async () => rows(state.sets),
      assessmentsOf: async () => rows([]),
      practiceAreas: async () =>
        rows([
          { id: AREA, code: "SYN_AREA", name: "Synthetic Area", active: true },
        ]),
      jurisdictions: async () =>
        rows([{ id: J_A, code: "SYN_A", name: "Synthetic State A" }]),
      suggestionsOf: async () => rows([]),
    }),
    writes: async () => {
      calls.push(["writes"]);
      return {
        createIntake: async () => {
          calls.push(["create"]);
          return answer("created", DRAFT);
        },
        saveRevision: async () => {
          calls.push(["save"]);
          return answer("saved", 1);
        },
        submitIntake: async () => {
          calls.push(["submit"]);
          return answer("submitted");
        },
      };
    },
  };
  return { sources, calls, state };
}

const SELECTION = selectionFrom({
  attorney: ATTORNEY,
  jurisdiction: J_A,
  practice_area: AREA,
  availability: "any",
  page: "1",
  path: "scheduled",
});
const CHOICE = bookingChoiceFrom({});

function matterForm(fields) {
  const form = new FormData();
  for (const [name, value] of selectionFields(SELECTION)) {
    form.set(name, value);
  }
  form.set("intake", "");
  form.set("expected_revision", "");
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  return form;
}

// ---------------------------------------------------------------------------
// 1. The legal matter answered inline in the booking Review
// ---------------------------------------------------------------------------

test("P18B-1. the Review's inline legal matter: the current question set with the booking's practice area and jurisdiction filled in (a draft resumed), checked before anything is written; no published set says so", async () => {
  assert.ok(SELECTION !== null && CHOICE !== null);
  const fresh = intakeSources();
  const form = await resolveBookingMatterForm(fresh.sources, {
    practiceAreaId: AREA,
    jurisdictionId: J_A,
  });
  assert.equal(form.status, "ready");
  assert.equal(form.draft, null);
  assert.deepEqual(form.prefilled, ["practice_area", "jurisdictions"]);
  // The note names only what the booking filled in.
  assert.equal(
    bookingMatterPrefilledText(form.prefilled),
    BOOKING_MATTER_PREFILLED,
  );
  assert.match(
    bookingMatterPrefilledText(["practice_area"]),
    /^The practice area is filled in/,
  );
  assert.match(
    bookingMatterPrefilledText(["jurisdictions"]),
    /^The state is filled in/,
  );
  assert.equal(bookingMatterPrefilledText([]), null);
  assert.deepEqual(
    form.questions.map((q) => q.id),
    V1.questions.map((q) => q.id),
  );
  assert.equal(form.description.prompt, V1.description.prompt);
  assert.equal(form.description.required, false);
  // An unlisted practice area or jurisdiction is never filled in.
  const unlisted = await resolveBookingMatterForm(fresh.sources, {
    practiceAreaId: ID(699),
    jurisdictionId: ID(799),
  });
  assert.deepEqual(unlisted.prefilled, []);
  // The client's newest draft is resumed (its id and revision).
  const resumed = await resolveBookingMatterForm(
    intakeSources({
      intakes: [
        {
          id: DRAFT,
          client_id: CLIENT,
          state: "draft",
          created_at: T(5),
          closed_at: null,
        },
      ],
      revisions: [
        {
          intake_id: DRAFT,
          revision_number: 2,
          question_set_id: V1_ID,
          practice_area_id: AREA,
          description: "Synthetic words.",
          structured_answers: { jurisdictions: [J_A], court_case: "no" },
          created_at: T(6),
        },
      ],
    }).sources,
    { practiceAreaId: null, jurisdictionId: null },
  );
  assert.deepEqual(resumed.draft, { intakeId: DRAFT, latestRevision: 2 });
  assert.equal(resumed.description.value, "Synthetic words.");
  assert.deepEqual(resumed.prefilled, []);
  // No published question set: not available; anyone else is refused.
  assert.deepEqual(
    await resolveBookingMatterForm(intakeSources({ sets: [] }).sources, {
      practiceAreaId: null,
      jurisdictionId: null,
    }),
    { status: "not-available" },
  );
  assert.equal(
    (
      await resolveBookingMatterForm(intakeSources({ subject: null }).sources, {
        practiceAreaId: null,
        jurisdictionId: null,
      })
    ).status,
    "sign-in-required",
  );
  // The answers are checked as the submission checks them.
  const missing = await checkBookingMatterAnswers(
    fresh.sources,
    matterForm({ "q:practice_area": AREA }),
  );
  assert.equal(missing.status, "invalid");
  assert.deepEqual(Object.keys(missing.fieldErrors).sort(), [
    "q:assistance_type",
    "q:court_case",
    "q:jurisdictions",
  ]);
  const complete = matterForm({
    "q:practice_area": AREA,
    "q:jurisdictions": J_A,
    "q:court_case": "no",
    "q:assistance_type": "not_sure",
  });
  assert.deepEqual(await checkBookingMatterAnswers(fresh.sources, complete), {
    status: "ok",
  });
  assert.deepEqual(fresh.calls, []);
});

test("P18B-2. the inline form's booking values are checked as the continuation checks them, the destination is rebuilt from the database's referral id, and refused answers write nothing", async () => {
  const parsed = bookingMatterFormOf(matterForm({}));
  assert.deepEqual(parsed.selection, SELECTION);
  assert.deepEqual(parsed.choice, CHOICE);
  assert.equal(parsed.draft, null);
  assert.deepEqual(
    bookingMatterFormOf(matterForm({ intake: DRAFT, expected_revision: "3" }))
      .draft,
    { intakeId: DRAFT, revision: 3 },
  );
  // Malformed: a repeated field, a bad id or revision, no request path.
  const repeated = matterForm({});
  repeated.append("attorney", ATTORNEY);
  for (const form of [
    repeated,
    matterForm({ intake: "not-an-id" }),
    matterForm({ intake: DRAFT, expected_revision: "0" }),
    matterForm({ path: "" }),
  ]) {
    assert.equal(bookingMatterFormOf(form), null);
  }
  assert.equal(
    bookingReviewDestinationOf(REFERRAL, CHOICE),
    `/client/requests/new?referral=${REFERRAL}`,
  );
  // Missing answers: refused before any write, the draft kept.
  const { sources, calls } = intakeSources();
  const refused = await submitBookingMatter(
    { clientIntake: sources },
    matterForm({ "q:practice_area": AREA }),
  );
  assert.equal(refused.status, "invalid");
  assert.equal(refused.draft, null);
  assert.deepEqual(calls, []);
  assert.deepEqual(
    await submitBookingMatter(
      { clientIntake: sources },
      matterForm({ path: "" }),
    ),
    { status: "malformed", draft: null },
  );
  assert.deepEqual(await submitBookingMatter({ clientIntake: sources }, null), {
    status: "unavailable",
    draft: null,
  });
  assert.deepEqual(calls, []);
  // The Review offers it inline, no detour link into Legal matters.
  const page = flat(read("app/client/requests/new/page.tsx"));
  assert.ok(page.includes("<InlineMatter view={view} />"));
  assert.ok(page.includes('<details className="rz-rq-newmatter">'));
  assert.doesNotMatch(page, /href=\{`\/client\/intakes\?/);
  const action = flat(read("app/client/requests/actions.ts"));
  assert.ok(
    action.includes(
      "const state = await submitBookingMatter(DISCOVERY_SOURCES, formData);",
    ),
  );
});

// ---------------------------------------------------------------------------
// 2. Due jobs drained on read paths
// ---------------------------------------------------------------------------

test("P18B-3. the read-path drain schedules one bounded drain after the response, throttled per matter and in general, and never throws", async () => {
  const memory = new Map();
  let now = 1_000_000;
  const scheduled = [];
  const drained = [];
  const deps = {
    memory,
    clock: () => now,
    schedule: (task) => scheduled.push(task),
    drain: async (scope) => {
      drained.push(scope ?? null);
      return {};
    },
  };
  const matter = { kind: "consultation_request", id: ID(1) };
  assert.equal(await scheduleReadPathDrain(matter, deps), true);
  assert.equal(await scheduleReadPathDrain(undefined, deps), true);
  // Nothing runs until the runtime runs it after the response.
  assert.deepEqual(drained, []);
  for (const task of scheduled) {
    await task();
  }
  assert.deepEqual(drained, [matter, null]);
  // Throttled: the same matter within 5 seconds, a general one within 15.
  now += READ_PATH_SCOPED_INTERVAL_MS - 1;
  assert.equal(await scheduleReadPathDrain(matter, deps), false);
  assert.equal(await scheduleReadPathDrain(undefined, deps), false);
  // Another matter is its own.
  assert.equal(
    await scheduleReadPathDrain({ kind: "consultation", id: ID(2) }, deps),
    true,
  );
  now += 1;
  assert.equal(await scheduleReadPathDrain(matter, deps), true);
  now += READ_PATH_GENERAL_INTERVAL_MS;
  assert.equal(await scheduleReadPathDrain(undefined, deps), true);
  assert.equal(scheduled.length, 5);
  // A runtime that refuses (outside a request) schedules nothing and
  // records nothing.
  const refusing = {
    ...deps,
    memory: new Map(),
    schedule: () => {
      throw new Error("synthetic: outside a request scope");
    },
  };
  assert.equal(await scheduleReadPathDrain(undefined, refusing), false);
  assert.equal(refusing.memory.size, 0);
  // The memory stays bounded.
  const bounded = new Map();
  for (let n = 0; n < 600; n += 1) {
    await scheduleReadPathDrain(
      { kind: "consultation", id: ID(1000 + n) },
      { ...deps, memory: bounded },
    );
  }
  assert.ok(bounded.size <= 500);
  // The pages that follow due work schedule it after their own decision.
  for (const [file, call] of [
    [
      "app/client/requests/[request]/page.tsx",
      'if (view.status === "not-found") { notFound(); } if (view.status === "ready" && isUuid(request)) { await scheduleReadPathDrains({ kind: "consultation_request", id: request }); }',
    ],
    [
      "app/client/consultations/[consultation]/page.tsx",
      'if (view.status === "not-found") { notFound(); } if (view.status === "ready" && isUuid(consultation)) { await scheduleReadPathDrains({ kind: "consultation", id: consultation }); }',
    ],
  ]) {
    assert.ok(flat(read(file)).includes(call), file);
  }
  for (const file of ["app/staff/page.tsx", "app/staff/finance/page.tsx"]) {
    const code = flat(read(file));
    assert.equal(code.match(/await scheduleReadPathDrains\(\);/g).length, 1);
    assert.ok(
      code.indexOf('await requireSteppedUp("staff"') <
        code.indexOf("await scheduleReadPathDrains();"),
      file,
    );
  }
  const presence = flat(read("app/attorney/requests/actions.ts"));
  assert.ok(presence.includes("return gated(() => presenceAnswerOf(ask));"));
  assert.match(
    presence,
    /async function presenceAnswerOf\([^)]*\)[^{]*\{ await scheduleReadPathDrains\(\);/,
  );
});

// ---------------------------------------------------------------------------
// 3. Talk Now presence (display), 5. the hold period, 6. payment lines
// ---------------------------------------------------------------------------

const MIGRATION =
  "supabase/migrations/20261215010000_dev_001_booking_flow_reads.sql";

test("P18B-4. the migration: Available Now also excludes a Talk Now being held, and the two client reads are definer, pinned, authenticated only and registered", () => {
  const sql = repo(MIGRATION);
  assert.equal(
    createHash("sha256").update(sql).digest("hex"),
    "a2a0afdfbaab20d01d938e0ff4c79dda2abb8c0175b88d8f11c34c10eeca4829",
  );
  assert.match(
    sql,
    /create or replace function public\.discovery_available_now\(p_attorney uuid\)\nreturns boolean\nlanguage plpgsql\nstable\nsecurity invoker\nset search_path = pg_catalog, pg_temp/,
  );
  for (const name of [
    "client_referral_response_window",
    "client_payment_review_open",
  ]) {
    assert.match(
      sql,
      new RegExp(
        `create function public\\.${name}\\(p_[a-z_]+ uuid\\)[\\s\\S]*?language sql\\nstable\\nsecurity definer\\nset search_path = pg_catalog, pg_temp`,
      ),
    );
    assert.ok(
      sql.includes(
        `revoke all on function public.${name}(uuid) from public, anon, authenticated, service_role;\ngrant execute on function public.${name}(uuid) to authenticated;`,
      ),
    );
  }
  assert.doesNotMatch(
    sql,
    /\b(?:insert|update|delete)\s+(?:into|from)?\s*public\.|alter table|create table|create policy/i,
  );
  const registry = JSON.parse(
    repo("governance/migrations/reviewed-migrations.json"),
  );
  const rowsOfRegistry = Array.isArray(registry)
    ? registry
    : (registry.migrations ?? registry.entries);
  const row = rowsOfRegistry.find(
    (entry) =>
      entry.migration_id === "20261215010000_dev_001_booking_flow_reads",
  );
  assert.ok(row);
  assert.equal(row.reviewed, false);
  assert.equal(row.applied_environment, "none");
});

function paymentSources(answerRows, subject = ACCOUNT) {
  return {
    clientIntake: intakeSources({ subject }).sources,
    reads: async () => ({
      reviewOpen: async (id) => {
        assert.equal(id, PAYMENT);
        return answerRows;
      },
    }),
  };
}

function windowSources(answerRows, subject = ACCOUNT) {
  const { sources } = intakeSources({ subject });
  return {
    session: sources.session,
    clientIntake: sources,
    reads: async () => ({
      responseWindow: async (id) => {
        assert.equal(id, REFERRAL);
        return answerRows;
      },
    }),
  };
}

test("P18B-5. the Review's hold period is the policy's response window (in words), and otherwise the labelled placeholder", async () => {
  const row = (seconds, path = "scheduled", referral = REFERRAL) =>
    rows([
      {
        referral_id: referral,
        request_path: path,
        response_window_seconds: seconds,
        // DEV-001 release 6 staging fixes: the read's two further columns
        // (tests/dev-001-release6-corrections.test.mjs CORR-5 reads them).
        payment_reservation_seconds: null,
        hold_pre_slot_interval_seconds: null,
      },
    ]);
  assert.equal(
    await resolveReviewResponseWindow(
      windowSources(row(3600)),
      REFERRAL,
      "scheduled",
    ),
    3600,
  );
  for (const answerRows of [
    row(null),
    row(0),
    row(2_592_001),
    row(1.5),
    row(3600, "instant"),
    row(3600, "scheduled", ID(902)),
    rows([]),
    { kind: "error" },
  ]) {
    assert.equal(
      await resolveReviewResponseWindow(
        windowSources(answerRows),
        REFERRAL,
        "scheduled",
      ),
      null,
    );
  }
  assert.equal(
    await resolveReviewResponseWindow(
      windowSources(row(3600), null),
      REFERRAL,
      "scheduled",
    ),
    null,
  );
  assert.equal(
    await resolveReviewResponseWindow(
      windowSources(row(3600)),
      "x",
      "scheduled",
    ),
    null,
  );
  assert.equal(responseWindowText(86400), "1 day");
  assert.equal(responseWindowText(172800), "2 days");
  assert.equal(responseWindowText(3600), "1 hour");
  assert.equal(responseWindowText(900), "15 minutes");
  assert.equal(responseWindowText(90), "1 minute");
  assert.equal(responseWindowText(45), "45 seconds");
  const page = flat(read("app/client/requests/new/page.tsx"));
  // DEV-001 release 6 staging fixes (P4): the placeholder is gone; an honest
  // "per policy" line shows when the window cannot be read.
  assert.ok(!page.includes("[Hold period — per policy]"));
  assert.ok(
    page.includes(
      "How long they have to respond is set by Rosuno’s policy; you’ll see the exact time once you send.",
    ),
  );
  assert.ok(
    page.includes(
      // DEV-001 release 6 staging fixes: the same read, with the
      // reservation and the pre-slot interval.
      "resolveReviewTiming(REQUEST_SOURCES, view.referralId, view.path)",
    ),
  );
});

// DEV-001 release 6 staging fixes (P4, Model S; batch-1 gap b): the
// Review's latest-deadline preview and the unpaid Request's response
// preview, each read strictly (one row, the caller's own id, known outcomes,
// an instant only when offered).
test("P18B-5c. the Model S previews: the Review's latest deadline for the chosen start and the unpaid Request's window and latest deadline, read strictly", async () => {
  const SLOT = "2026-12-02T15:00:00.000Z";
  const REQUEST = ID(903);
  const previewSources = (answerRows, subject = ACCOUNT) => {
    const { sources } = intakeSources({ subject });
    return {
      session: sources.session,
      clientIntake: sources,
      reads: async () => ({
        deadlinePreview: async (id, slot) => {
          assert.equal(id, REFERRAL);
          assert.equal(slot, SLOT);
          return answerRows;
        },
        responsePreview: async (id) => {
          assert.equal(id, REQUEST);
          return answerRows;
        },
      }),
    };
  };
  const preview = (outcome, latest, referral = REFERRAL) =>
    rows([{ referral_id: referral, outcome, model_s_latest: latest }]);
  assert.deepEqual(
    await resolveDeadlinePreview(
      previewSources(preview("offered", "2026-12-02T14:01:00+00:00")),
      REFERRAL,
      SLOT,
    ),
    { outcome: "offered", latest: "2026-12-02T14:01:00.000Z" },
  );
  for (const outcome of [
    "disabled",
    "policy_unavailable",
    "not_receiving",
    "not_offered",
  ]) {
    assert.deepEqual(
      await resolveDeadlinePreview(
        previewSources(preview(outcome, null)),
        REFERRAL,
        SLOT,
      ),
      { outcome, latest: null },
    );
  }
  for (const answerRows of [
    preview("offered", null),
    preview("disabled", "2026-12-02T14:01:00+00:00"),
    preview("maybe", null),
    preview("offered", "soon"),
    preview("offered", "2026-12-02T14:01:00+00:00", ID(902)),
    rows([]),
    { kind: "error" },
  ]) {
    assert.equal(
      await resolveDeadlinePreview(previewSources(answerRows), REFERRAL, SLOT),
      null,
    );
  }
  assert.equal(
    await resolveDeadlinePreview(
      previewSources(preview("offered", "2026-12-02T14:01:00+00:00")),
      REFERRAL,
      "x",
    ),
    null,
  );
  const response = (seconds, preSlot, latest, request = REQUEST) =>
    rows([
      {
        request_id: request,
        response_window_seconds: seconds,
        hold_pre_slot_interval_seconds: preSlot,
        model_s_latest: latest,
      },
    ]);
  assert.deepEqual(
    await resolveRequestResponsePreview(
      previewSources(response(86400, 900, "2026-12-02T14:01:00+00:00")),
      REQUEST,
    ),
    {
      responseWindowSeconds: 86400,
      preSlotSeconds: 900,
      modelSLatest: "2026-12-02T14:01:00.000Z",
    },
  );
  assert.deepEqual(
    await resolveRequestResponsePreview(
      previewSources(response(10800, null, null)),
      REQUEST,
    ),
    { responseWindowSeconds: 10800, preSlotSeconds: null, modelSLatest: null },
  );
  for (const answerRows of [
    response(null, 900, null),
    response(0, 900, null),
    response(3600, -1, null),
    response(3600, 900, "later"),
    response(3600, 900, null, ID(904)),
    rows([]),
  ]) {
    assert.equal(
      await resolveRequestResponsePreview(previewSources(answerRows), REQUEST),
      null,
    );
  }
  const review = flat(read("app/client/requests/new/page.tsx"));
  assert.ok(review.includes('{" (your time) at the latest."}'));
  const status = flat(read("app/client/requests/[request]/page.tsx"));
  assert.ok(
    status.includes(
      "resolveRequestResponsePreview(REQUEST_SOURCES, record.id)",
    ),
  );
  assert.ok(
    status.includes("and we ask your bank to release the payment hold"),
  );
});

// DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 1 and 5): the
// same read also answers the unpaid reservation and the scheduled pre-slot
// interval, each strictly.
test("P18B-5b. the Review's timing: the response window, the reservation (or none) and the scheduled pre-slot interval (or none), read strictly", async () => {
  const row = (reservation, preSlot, path = "scheduled", seconds = 3600) =>
    rows([
      {
        referral_id: REFERRAL,
        request_path: path,
        response_window_seconds: seconds,
        payment_reservation_seconds: reservation,
        hold_pre_slot_interval_seconds: preSlot,
      },
    ]);
  assert.deepEqual(
    await resolveReviewTiming(
      windowSources(row(900, 600)),
      REFERRAL,
      "scheduled",
    ),
    {
      responseWindowSeconds: 3600,
      reservationSeconds: 900,
      preSlotSeconds: 600,
    },
  );
  assert.deepEqual(
    await resolveReviewTiming(
      windowSources(row(null, 0)),
      REFERRAL,
      "scheduled",
    ),
    {
      responseWindowSeconds: 3600,
      reservationSeconds: null,
      preSlotSeconds: 0,
    },
  );
  assert.deepEqual(
    await resolveReviewTiming(
      windowSources(row(300, null, "instant", 300)),
      REFERRAL,
      "instant",
    ),
    {
      responseWindowSeconds: 300,
      reservationSeconds: 300,
      preSlotSeconds: null,
    },
  );
  for (const [answerRows, path] of [
    [row(0, 600), "scheduled"],
    [row(2_592_001, 600), "scheduled"],
    [row(1.5, 600), "scheduled"],
    [row("900", 600), "scheduled"],
    [row(900, -1), "scheduled"],
    [row(900, 2_592_001), "scheduled"],
    [row(300, 0, "instant", 300), "instant"],
    [row(900, 600, "scheduled", null), "scheduled"],
    [
      rows([
        {
          referral_id: REFERRAL,
          request_path: "scheduled",
          response_window_seconds: 3600,
        },
      ]),
      "scheduled",
    ],
  ]) {
    assert.equal(
      await resolveReviewTiming(windowSources(answerRows), REFERRAL, path),
      null,
      JSON.stringify(answerRows),
    );
  }
  assert.equal(
    await resolveReviewResponseWindow(
      windowSources(row(900, 600)),
      REFERRAL,
      "scheduled",
    ),
    3600,
  );
  const page = flat(read("app/client/requests/new/page.tsx"));
  assert.ok(
    page.includes(
      "`Complete payment within ${responseWindowText(reservation)}`",
    ),
  );
  assert.ok(
    page.includes(
      "`${payWithin}; then they have up to ${responseWindowText(responseWindow)} to respond`",
    ),
  );
});

// DEV-001 release 6 staging fixes (P4 4.6): the zone of the attorney of the
// client's own Request or Referral, read strictly (one row, one known zone),
// for the dual-zone line; null otherwise, and never for another target.
test("P18B-5d. the dual-zone line's attorney zone is read for the client's own Request or Referral, strictly; anything else is no zone", async () => {
  const REQUEST = ID(905);
  const calls = [];
  const zoneSources = (answerRows, subject = ACCOUNT) => {
    const { sources } = intakeSources({ subject });
    return {
      session: sources.session,
      clientIntake: sources,
      reads: async () => ({
        counterpartZone: async (target) => {
          calls.push(target);
          return answerRows;
        },
      }),
    };
  };
  const zone = (name) => rows([{ timezone_name: name }]);
  assert.equal(
    await resolveCounterpartZone(zoneSources(zone("America/Denver")), {
      requestId: REQUEST,
    }),
    "America/Denver",
  );
  assert.equal(
    await resolveCounterpartZone(zoneSources(zone("Asia/Tokyo")), {
      referralId: REFERRAL,
    }),
    "Asia/Tokyo",
  );
  assert.deepEqual(calls, [{ requestId: REQUEST }, { referralId: REFERRAL }]);
  for (const answerRows of [
    rows([]),
    zone(null),
    zone("Not/AZone"),
    zone(""),
    rows([{ timezone_name: "UTC" }, { timezone_name: "UTC" }]),
    rows([{ timezone_name: "UTC", extra: 1 }]),
    { kind: "unreadable" },
  ]) {
    assert.equal(
      await resolveCounterpartZone(zoneSources(answerRows), {
        requestId: REQUEST,
      }),
      null,
      JSON.stringify(answerRows),
    );
  }
  calls.length = 0;
  assert.equal(
    await resolveCounterpartZone(zoneSources(zone("UTC")), {
      requestId: "not-an-id",
    }),
    null,
  );
  assert.equal(
    await resolveCounterpartZone(zoneSources(zone("UTC"), null), {
      requestId: REQUEST,
    }),
    null,
  );
  assert.deepEqual(calls, []);
});

// DEV-001 release 6 staging fixes (P4 completion, 4.5; SPEC:263): a paid
// Request not sent because its time is no longer available (the scheduled
// start no longer offered, or no full Talk Now fits) says so; the reason is
// read strictly for the client's own Request, and anything else keeps the
// paid note.
test("P18B-5e. a paid Request not sent because its time is gone shows the reference's line; the reason is read strictly for the client's own Request", async () => {
  const REQUEST = ID(906);
  const calls = [];
  const reasonSources = (answerRows, subject = ACCOUNT) => {
    const { sources } = intakeSources({ subject });
    return {
      session: sources.session,
      clientIntake: sources,
      reads: async () => ({
        notSentReason: async (id) => {
          calls.push(id);
          return answerRows;
        },
      }),
    };
  };
  for (const reason of ["not_offered", "no_length_fits", "other"]) {
    assert.equal(
      await resolveNotSentReason(reasonSources(rows([{ reason }])), REQUEST),
      reason,
    );
  }
  assert.deepEqual(calls, [REQUEST, REQUEST, REQUEST]);
  for (const answerRows of [
    rows([]),
    rows([{ reason: "surprise" }]),
    rows([{ reason: null }]),
    rows([{ reason: "other" }, { reason: "other" }]),
    rows([{ reason: "other", extra: 1 }]),
    { kind: "unreadable" },
  ]) {
    assert.equal(
      await resolveNotSentReason(reasonSources(answerRows), REQUEST),
      null,
      JSON.stringify(answerRows),
    );
  }
  calls.length = 0;
  assert.equal(
    await resolveNotSentReason(reasonSources(rows([{ reason: "other" }])), "x"),
    null,
  );
  assert.equal(
    await resolveNotSentReason(
      reasonSources(rows([{ reason: "other" }]), null),
      REQUEST,
    ),
    null,
  );
  assert.deepEqual(calls, []);
  const { NOT_SENT_TIME_GONE_NOTE } =
    await import("../src/presentation/request-labels.ts");
  assert.equal(
    NOT_SENT_TIME_GONE_NOTE,
    "That time is no longer available. We’ve asked your bank to release the payment hold.",
  );
  const page = flat(read("app/client/requests/[request]/page.tsx"));
  assert.ok(
    page.includes(
      'notSentReason === "not_offered" || notSentReason === "no_length_fits" ? NOT_SENT_TIME_GONE_NOTE : NOT_SENT_PAID_NOTE',
    ),
  );
  assert.ok(page.includes("<Text>{notSentNote}</Text>"));
});

test("P18B-6. the payment status lines come from recorded state only: an open review, the recorded refunded amount and the attempt's state; nothing implies an entitlement", async () => {
  const base = {
    state: "authorized",
    amountRefundedMinor: 0,
    currency: "usd",
    reviewOpen: false,
  };
  assert.deepEqual(paymentStatusLines(base), []);
  assert.deepEqual(paymentStatusLines({ ...base, reviewOpen: true }), [
    PAYMENT_REVIEW_LINE,
  ]);
  assert.deepEqual(paymentStatusLines({ ...base, reviewOpen: null }), []);
  const refunded = paymentStatusLines({
    ...base,
    state: "refunded",
    amountRefundedMinor: 4500,
  });
  assert.equal(refunded.length, 1);
  assert.equal(refunded[0], `Refunded ${moneyText(4500, "usd")}.`);
  assert.match(refunded[0], /^Refunded USD\s45\.00\.$/);
  assert.deepEqual(paymentStatusLines({ ...base, state: "refund_pending" }), [
    REFUND_IN_PROGRESS_LINE,
  ]);
  assert.deepEqual(
    paymentStatusLines({ ...base, state: "authorization_released" }),
    [HOLD_RELEASED_LINE],
  );
  assert.deepEqual(paymentStatusLines({ ...base, state: "release_pending" }), [
    HOLD_RELEASING_LINE,
  ]);
  for (const line of [
    PAYMENT_REVIEW_LINE,
    HOLD_RELEASED_LINE,
    HOLD_RELEASING_LINE,
    REFUND_IN_PROGRESS_LINE,
  ]) {
    assert.doesNotMatch(line, /entitle|will be refunded|guarantee|within \d/i);
  }
  const open = (value, id = PAYMENT) =>
    rows([{ payment_transaction_id: id, review_open: value }]);
  assert.equal(
    await resolvePaymentReviewOpen(paymentSources(open(true)), PAYMENT),
    true,
  );
  assert.equal(
    await resolvePaymentReviewOpen(paymentSources(open(false)), PAYMENT),
    false,
  );
  for (const answerRows of [
    open("yes"),
    open(true, ID(952)),
    rows([]),
    { kind: "error" },
  ]) {
    assert.equal(
      await resolvePaymentReviewOpen(paymentSources(answerRows), PAYMENT),
      null,
    );
  }
  assert.equal(
    await resolvePaymentReviewOpen(paymentSources(open(true), null), PAYMENT),
    null,
  );
  assert.equal(
    await resolvePaymentReviewOpen(paymentSources(open(true)), "x"),
    null,
  );
});

// ---------------------------------------------------------------------------
// 7. The account avatar menu and the notification popover
// ---------------------------------------------------------------------------

function standing(overrides = {}) {
  return {
    status: "ready",
    email: "member@example.invalid",
    displayName: "Synthetic Member",
    accountState: "active",
    registrationPath: "client",
    staff: false,
    client: true,
    attorney: null,
    informationRequests: [],
    ...overrides,
  };
}

test("P18B-7. the account menu lists the destinations of the account's type, its own workspace first, with no account-selection page and no client link for a professional", async () => {
  const labels = (s, area) =>
    accountMenuLinksOf(s, area).map((link) => [link.href, link.label]);
  assert.deepEqual(labels(standing(), "client"), [
    ["/client", "Client workspace"],
  ]);
  assert.deepEqual(
    labels(standing({ attorney: "approved", client: true }), "attorney"),
    [["/attorney/dashboard", "Attorney workspace"]],
  );
  assert.deepEqual(
    labels(standing({ attorney: "approved", client: true }), null),
    [["/attorney/dashboard", "Attorney workspace"]],
  );
  assert.deepEqual(
    labels(
      standing({ staff: true, attorney: "approved", client: true }),
      "staff",
    ).map(([, label]) => label),
    ["Staff workspace", "Attorney workspace"],
  );
  assert.deepEqual(
    labels(
      standing({ staff: true, attorney: "approved", client: true }),
      "client",
    ).map(([, label]) => label),
    ["Client workspace", "Staff workspace", "Attorney workspace"],
  );
  assert.equal(accountMenuLinksOf({ status: "sign-in-required" }, null), null);
  const { accountMenuViewOf, popoverEntriesOf, POPOVER_ENTRIES } = await load(
    "src/presentation/account-menu-view.ts",
  );
  const s = standing();
  const view = accountMenuViewOf(
    accountSummaryOf(s, "client"),
    accountMenuLinksOf(s, "client"),
    "/client/notifications",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(view)), {
    initials: "SM",
    name: "Synthetic Member",
    email: "member@example.invalid",
    role: "Client account",
    links: [{ href: "/client", label: "Client workspace" }],
    notificationsHref: "/client/notifications",
  });
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.links));
  const { AccountMenu } = await load("src/presentation/account-menu.tsx");
  const html = renderToStaticMarkup(
    createElement(AccountMenu, { view, signOut: async () => {} }),
  );
  assert.match(
    html,
    /<button type="button" class="rz-am__btn" aria-haspopup="menu" aria-expanded="false" aria-controls="[^"]+-menu" aria-label="Your account: Synthetic Member">/,
  );
  assert.match(
    html,
    /<div class="rz-am__pop" id="[^"]+-menu" role="menu" aria-label="Your account" hidden="">/,
  );
  assert.deepEqual(
    [...html.matchAll(/role="menuitem"[^>]*>([^<]+)</g)].map((m) => m[1]),
    ["Client workspace", "Account", "Notifications", "Sign out"],
  );
  assert.deepEqual(
    [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ["/client", "/account", "/client/notifications"],
  );
  assert.doesNotMatch(html, /style=/);
  // The popover's entries: the newest few, unread ones first, each its own
  // link or the center.
  const entries = Array.from({ length: 10 }, (_, n) => ({
    id: ID(3000 + n),
    type: "request_accepted",
    state: "unread",
    critical: n === 1,
    acknowledgementRequired: false,
    createdAt: T(50 - n),
    linkPath: n === 0 ? null : `/client/requests/${ID(4000 + n)}`,
    emailState: null,
  }));
  const shown = popoverEntriesOf(entries, 2, "/client/notifications");
  assert.equal(shown.length, POPOVER_ENTRIES);
  assert.deepEqual(
    shown.map((entry) => entry.unread),
    [true, true, false, false, false, false, false, false],
  );
  assert.equal(shown[0].href, "/client/notifications");
  assert.equal(shown[1].href, `/client/requests/${ID(4001)}`);
  assert.equal(shown[1].critical, true);
  assert.equal(shown[0].title, "Your consultation request was accepted");
  const { NotificationPopover } = await load(
    "src/presentation/notification-popover.tsx",
  );
  const bell = renderToStaticMarkup(
    createElement(NotificationPopover, {
      href: "/client/notifications",
      unread: 12,
      entries: shown,
    }),
  );
  assert.match(
    bell,
    /<button type="button" class="cx-bell" aria-haspopup="dialog" aria-expanded="false" aria-controls="[^"]+-pop" aria-label="Notifications, 12 unread">/,
  );
  assert.ok(bell.includes('<span class="cx-bdg" aria-hidden="true">9+</span>'));
  assert.doesNotMatch(bell, /style=|role="dialog"/);
});

test("P18B-8. the menu and the popover are keyboard reachable, CSP-safe and drawn in every signed-in shell; the bell reads the center's own use cases and marks nothing read", () => {
  const menu = codeOf(read("src/presentation/account-menu.tsx"));
  for (const key of [
    "ArrowDown",
    "ArrowUp",
    "Home",
    "End",
    "Escape",
    "Tab",
    "Enter",
  ]) {
    assert.ok(menu.includes(`"${key}"`), key);
  }
  assert.ok(menu.includes('event.key === " "'));
  assert.ok(menu.includes('event.pointerType !== "mouse"'));
  assert.ok(
    menu.includes('document.addEventListener("pointerdown", outside);'),
  );
  const popover = codeOf(read("src/presentation/notification-popover.tsx"));
  assert.ok(popover.includes('role="dialog"'));
  assert.ok(popover.includes('aria-label="Notifications"'));
  assert.ok(popover.includes("View all notifications"));
  assert.ok(popover.includes('event.key === "Escape"'));
  // DEV-001 release 6 pass 18d re-pin: the screen-reader prefix is the
  // popover's own fixed word, "Unread" by default and "Open" only for the
  // staff bell; nothing else can be passed.
  assert.ok(
    popover.includes('<span className="sr-only">{`${unreadLabel}: `}</span>'),
  );
  assert.ok(popover.includes('unreadLabel = "Unread",'));
  assert.ok(popover.includes('readonly unreadLabel?: "Unread" | "Open";'));
  assert.ok(
    flat(read("app/notification-bells.tsx")).includes(
      'variant="strip" unreadLabel="Open" />',
    ),
  );
  for (const code of [menu, popover]) {
    assert.doesNotMatch(
      code,
      /style=\{|dangerouslySetInnerHTML|localStorage|sessionStorage|fetch\(|\.rpc\(/,
    );
  }
  const bells = flat(read("app/notification-bells.tsx"));
  assert.doesNotMatch(
    bells,
    /markClientNotificationsRead|markAttorneyNotificationsRead|"use client"/,
  );
  // Every shell: the public header, the client header, the attorney and
  // account strips (and the staff frame's strip) draw the menu.
  assert.ok(
    flat(read("app/(public)/layout.tsx")).includes(
      "<AccountMenu view={account.menu} signOut={signOut} />",
    ),
  );
  assert.ok(flat(read("app/client/layout.tsx")).includes("menu={menu}"));
  assert.ok(
    flat(read("app/account/strip.tsx")).includes(
      '<AccountMenu view={accountMenuViewOf(summary, links, notificationsHref)} signOut={signOut} variant="strip" />',
    ),
  );
  const chrome = flat(read("src/presentation/site-chrome.tsx"));
  assert.ok(chrome.includes('<span className="row l-g4 rz-hdr-acct">'));
  // Focus stays visible on every item.
  const css = read("app/styles/product.css");
  assert.ok(
    css.includes(
      ".rz .rz-am__item:focus-visible {\n  outline: 2px solid var(--accent);",
    ),
  );
});
