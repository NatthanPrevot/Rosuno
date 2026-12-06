// DEV-001 release 6, pass 17c1 (the owner's directive of 2026-12-01 and the
// adopted decision DEC-20261201-MFA-ACTIVATION).
//
// Fixture-only checks (synthetic data) of:
// - the step-up gate's never-enrolled attorney: who it is, the exact pages
//   and changes it reaches at single-factor assurance, and everything else
//   still sent to set up two-step sign-in;
// - the enrolment record asked once a session is verified (best effort);
// - registration, the confirmation page and the application's frame and
//   welcome;
// - Add all US states (missing ones only, through the one jurisdiction
//   write), the credential option lists (staff commands and the applicant's
//   active choices) and the compact credential fields;
// - the migrations' and governance records' references.
// The database rules themselves are proven on a disposable database by
// tests/dev-001-release6-mfa-db-proof.mjs.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  ENROLMENT_COLUMNS,
  resolveStepUpGate,
  SINGLE_FACTOR_ROUTES,
  SINGLE_FACTOR_SCOPE,
  singleFactorRouteOf,
  STEP_UP_REQUIRED,
  stepUpPathOf,
  stepUpRefusalOf,
  stepUpTargetOf,
} from "../src/application/session-assurance.ts";
import {
  confirmTotpEnrollment,
  stepUpSession,
} from "../src/application/totp-step-up.ts";
import {
  ADD_MISSING_JURISDICTIONS_INTENT,
  addMissingJurisdictions,
  changeCredentialOption,
  createCredentialOption,
  moveCredentialOption,
  resolveCredentialOptions,
} from "../src/application/staff-configuration.ts";
import { resolveCredentialChoices } from "../src/application/attorney-professional.ts";
import { US_STATES_AND_DC } from "../src/presentation/code-labels.ts";
import { isPreProductionEnvironment } from "../src/infrastructure/environment/environment-configuration.ts";
import { writeAppLink } from "./app-link-fixture.mjs";
import {
  addAccount,
  createWorld,
  form,
  idOf,
  principalReadsFor,
  sourcesFor,
} from "./step-up-fixtures.mjs";
import {
  addJurisdiction,
  addStaff,
  answer,
  configurationReadsFor,
  configurationSources,
  configurationWritesFor,
  createWorld as createConfigurationWorld,
  form as configurationForm,
  grant,
  idOf as configurationIdOf,
} from "./configuration-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const repositoryRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const readRepository = (path) =>
  readFileSync(new URL(path, repositoryRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-17c1-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const appLink = writeAppLink(directory);

// A module transpiled with its imports relinked to exactly the given targets.
function transpiled(path, targets) {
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
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), `${path}: ${specifier}`);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  const file = join(directory, `${path.replace(/[/[\]]/g, "_")}.mjs`);
  writeFileSync(file, code);
  return pathToFileURL(file).href;
}

const react = import.meta.resolve("react");
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const designSystemUrl = transpiled("src/presentation/design-system.tsx", {
  "./app-link.tsx": appLink,
  "react/jsx-runtime": jsxRuntime,
});
const fields = await import(
  transpiled("app/attorney/professional/credential-fields.tsx", {
    react,
    "react/jsx-runtime": jsxRuntime,
    "../../../src/presentation/design-system.tsx": designSystemUrl,
  })
);
const frame = await import(
  transpiled("src/presentation/applicant-frame.tsx", {
    "./app-link.tsx": appLink,
    "react/jsx-runtime": jsxRuntime,
  })
);

const rowsOf = (list) => Object.freeze({ kind: "rows", rows: list });

// An attorney (no staff) at aal1 without a verified factor, whose own
// enrolment row reads as given (or a port as given).
function enrolmentWorld({
  attorney = "applicant",
  staff = null,
  factors = [],
  level = "aal1",
} = {}) {
  const world = createWorld();
  const account = addAccount(world, 1, { attorney, staff, factors, level });
  return { world, account };
}

function withEnrolment(world, account, enrolmentOf, extra = {}) {
  return sourcesFor(world, account.authId, {
    sources: {
      principals: async () =>
        Object.freeze({ ...principalReadsFor(world), enrolmentOf }),
      ...extra,
    },
  });
}

const neverRecorded = (account) => async (userId) =>
  rowsOf(
    userId === account.userId
      ? [{ id: account.userId, mfa_enrolled_at: null }]
      : [],
  );

// ---------------------------------------------------------------------------
// The step-up gate (DEC-20261201-MFA-ACTIVATION)
// ---------------------------------------------------------------------------

test("P17C1-1. the gate answers never-enrolled only for an attorney (no Staff Profile in any state) without a verified factor whose own enrolment row reads as never recorded", async () => {
  assert.equal(ENROLMENT_COLUMNS, "id, mfa_enrolled_at");
  for (const stage of ["applicant", "under_review", "approved", "suspended"]) {
    const { world, account } = enrolmentWorld({ attorney: stage });
    const gate = await resolveStepUpGate(
      withEnrolment(world, account, neverRecorded(account)),
      "attorney",
    );
    // The gate decides who; the database decides which stage may do what.
    assert.deepEqual(gate, { status: "never-enrolled" }, stage);
    assert.ok(Object.isFrozen(gate));
  }
  // Anything else is the account without a factor, as before.
  const cases = [
    ["no enrolment port", undefined],
    [
      "a recorded marker",
      async (userId) =>
        rowsOf([{ id: userId, mfa_enrolled_at: "2026-12-01T00:00:00Z" }]),
    ],
    ["unreadable", async () => ({ kind: "unreadable" })],
    ["throws", async () => Promise.reject(new Error("synthetic"))],
    ["no row", async () => rowsOf([])],
    [
      "two rows",
      async (userId) =>
        rowsOf([
          { id: userId, mfa_enrolled_at: null },
          { id: userId, mfa_enrolled_at: null },
        ]),
    ],
    [
      "another User's row",
      async () => rowsOf([{ id: idOf(2, 99), mfa_enrolled_at: null }]),
    ],
    [
      "extra columns",
      async (userId) =>
        rowsOf([{ id: userId, mfa_enrolled_at: null, extra: true }]),
    ],
    [
      "a malformed marker",
      async (userId) => rowsOf([{ id: userId, mfa_enrolled_at: "" }]),
    ],
  ];
  for (const [name, port] of cases) {
    const { world, account } = enrolmentWorld();
    const sources =
      port === undefined
        ? sourcesFor(world, account.authId)
        : withEnrolment(world, account, port);
    assert.deepEqual(
      await resolveStepUpGate(sources, "attorney"),
      { status: "enrollment-required" },
      name,
    );
  }
  // An account with a Staff Profile in any state is never never-enrolled.
  for (const staff of ["active", "deactivated"]) {
    const { world, account } = enrolmentWorld({ staff });
    const sources = withEnrolment(world, account, neverRecorded(account));
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "enrollment-required",
    });
    if (staff === "active") {
      assert.deepEqual(await resolveStepUpGate(sources, "staff"), {
        status: "enrollment-required",
      });
    }
  }
  // A verified factor without a stepped-up session is a step-up, whatever
  // the marker says; a stepped-up session passes.
  {
    const { world, account } = enrolmentWorld({ factors: [{}] });
    assert.deepEqual(
      await resolveStepUpGate(
        withEnrolment(world, account, neverRecorded(account)),
        "attorney",
      ),
      { status: "step-up-required" },
    );
  }
  {
    const { world, account } = enrolmentWorld({
      factors: [{}],
      level: "aal2",
    });
    assert.deepEqual(
      await resolveStepUpGate(
        withEnrolment(world, account, neverRecorded(account)),
        "attorney",
      ),
      { status: "pass" },
    );
  }
});

test("P17C1-2. a never-enrolled attorney opens exactly the single-factor pages, and every other page sends it to set up two-step sign-in", () => {
  assert.deepEqual(SINGLE_FACTOR_ROUTES, [
    "/attorney/apply",
    "/attorney/professional",
    "/attorney/application",
    "/attorney/offers",
    "/attorney/schedule",
    "/attorney/practice-areas/requests/[request]",
  ]);
  assert.ok(Object.isFrozen(SINGLE_FACTOR_ROUTES));
  const never = { status: "never-enrolled" };
  for (const route of SINGLE_FACTOR_ROUTES) {
    assert.equal(singleFactorRouteOf(route), true, route);
    assert.equal(stepUpPathOf(never, "attorney", null, route), null, route);
    // Only the attorney kind.
    assert.equal(
      stepUpPathOf(never, "staff", null, route),
      "/account/security?to=staff",
    );
  }
  for (const route of [
    "/attorney",
    "/attorney/dashboard",
    "/attorney/consultations",
    "/attorney/consultations/[consultation]",
    "/attorney/documents",
    "/attorney/messages",
    "/attorney/requests",
    "/attorney/requests/[request]",
    "/attorney/earnings",
    "/attorney/practice-areas",
    "/attorney/schedule/week",
    "/attorney/notifications",
    "/attorney/compliance",
    "/attorney/reviews",
    "/attorney/complaints",
    "/attorney/apply/",
    "/attorney/Apply",
    null,
    undefined,
    ["/attorney/apply"],
  ]) {
    assert.equal(singleFactorRouteOf(route), false, String(route));
    assert.equal(
      stepUpPathOf(never, "attorney", null, route),
      "/account/security?to=attorney",
      String(route),
    );
  }
  // The page's own path still returns there after setup.
  assert.equal(
    stepUpPathOf(
      never,
      "attorney",
      "/attorney/dashboard",
      "/attorney/dashboard",
    ),
    "/account/security?to=%2Fattorney%2Fdashboard",
  );
  // Every other gate state is unchanged on the single-factor pages.
  for (const route of SINGLE_FACTOR_ROUTES) {
    assert.equal(
      stepUpPathOf({ status: "enrollment-required" }, "attorney", null, route),
      "/account/security?to=attorney",
    );
    assert.equal(
      stepUpPathOf({ status: "step-up-required" }, "attorney", null, route),
      "/account/step-up?to=attorney",
    );
    assert.equal(
      stepUpPathOf({ status: "unavailable" }, "attorney", null, route),
      "/account/step-up?to=attorney",
    );
  }
  // Each single-factor page names its own route to the gate.
  const pages = {
    "/attorney/apply": "app/attorney/apply/page.tsx",
    "/attorney/professional": "app/attorney/professional/page.tsx",
    "/attorney/application": "app/attorney/application/page.tsx",
    "/attorney/offers": "app/attorney/offers/page.tsx",
    "/attorney/schedule": "app/attorney/schedule/page.tsx",
    "/attorney/practice-areas/requests/[request]":
      "app/attorney/practice-areas/requests/[request]/page.tsx",
  };
  assert.deepEqual(Object.keys(pages), [...SINGLE_FACTOR_ROUTES]);
  for (const [route, file] of Object.entries(pages)) {
    assert.ok(
      flat(read(file)).includes(
        `await requireSteppedUp( "attorney", "${route}"`,
      ) ||
        flat(read(file)).includes(
          `await requireSteppedUp("attorney", "${route}"`,
        ),
      file,
    );
  }
  // The gate hands the page's route to the path decision.
  assert.ok(
    flat(read("app/account/gate.ts")).includes(
      "const path = stepUpPathOf( await gateOfThisRender(kind), kind, routePathOf(route, await routeValues), route, );",
    ),
  );
});

test("P17C1-3. only the single-factor pages' own changes pass for a never-enrolled attorney; the scope relaxes no other gate state", () => {
  const never = { status: "never-enrolled" };
  assert.equal(SINGLE_FACTOR_SCOPE, "single-factor");
  assert.equal(stepUpRefusalOf(never, SINGLE_FACTOR_SCOPE), null);
  for (const scope of [null, undefined, "", "Single-factor", "all", 1]) {
    assert.equal(stepUpRefusalOf(never, scope), STEP_UP_REQUIRED);
  }
  assert.equal(stepUpRefusalOf(never), STEP_UP_REQUIRED);
  for (const status of ["enrollment-required", "step-up-required"]) {
    assert.equal(
      stepUpRefusalOf({ status }, SINGLE_FACTOR_SCOPE),
      STEP_UP_REQUIRED,
    );
  }
  assert.deepEqual(
    stepUpRefusalOf({ status: "unavailable" }, SINGLE_FACTOR_SCOPE),
    {
      status: "unavailable",
    },
  );
  assert.equal(stepUpRefusalOf({ status: "pass" }, null), null);
  // Exactly these action modules name the scope, each for all of its own
  // changes, except the schedule's Talk Now switch.
  const scoped = [
    "app/attorney/offers/actions.ts",
    "app/attorney/practice-areas/actions.ts",
    "app/attorney/professional/actions.ts",
  ];
  for (const file of scoped) {
    const code = codeOf(read(file));
    assert.equal(
      code.match(/stepUpRefusal\("attorney", SINGLE_FACTOR_SCOPE\)/g)?.length,
      1,
      file,
    );
    assert.doesNotMatch(code, /stepUpRefusal\("attorney"\)/, file);
  }
  {
    // DEV-001 release 6 (pass 18a) re-pin (security review L2): the scope is
    // opt-in (no scope by default); each of the ten preparation actions
    // names it, and Talk Now (setInstantMode) names none, so it needs a
    // verified factor.
    const code = flat(read("app/attorney/schedule/actions.ts"));
    assert.ok(code.includes("scope: typeof SINGLE_FACTOR_SCOPE | null = null,"));
    assert.ok(code.includes('stepUpRefusal("attorney", scope ?? undefined)'));
    assert.match(
      code,
      /export async function setInstantMode\([^)]*\)[^{]*\{ return gated\(\(\) => switchInstantMode\(ATTORNEY_SCHEDULE_SOURCES, formData\)\);/,
    );
    assert.equal(code.match(/, SINGLE_FACTOR_SCOPE, \);/g)?.length, 10);
    assert.equal(code.match(/export async function /g)?.length, 11);
  }
  // Every other attorney action module keeps the full gate.
  for (const file of [
    "app/attorney/complaints/actions.ts",
    "app/attorney/consultations/actions.ts",
    "app/attorney/notifications/actions.ts",
    "app/attorney/requests/actions.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(code, /SINGLE_FACTOR/, file);
  }
});

// ---------------------------------------------------------------------------
// The enrolment record
// ---------------------------------------------------------------------------

function recorder(behaviour = async () => ({ kind: "rows" })) {
  const calls = [];
  return {
    calls,
    source: async () =>
      Object.freeze({
        record: async () => {
          calls.push("record");
          return behaviour();
        },
      }),
  };
}

test("P17C1-4. a session verified with a factor asks the database to record the enrolment once, best effort; a refused code asks nothing", async () => {
  // First code of a new factor.
  {
    const world = createWorld();
    const pending = idOf(9, 1);
    const account = addAccount(world, 1, {
      attorney: "applicant",
      factors: [{ id: pending, status: "unverified" }],
    });
    const rec = recorder();
    const state = await confirmTotpEnrollment(
      sourcesFor(world, account.authId, {
        sources: { enrolment: rec.source },
      }),
      form({ code: "123456", to: "attorney" }),
    );
    assert.equal(state.status, "verified");
    assert.deepEqual(rec.calls, ["record"]);
  }
  // A wrong code records nothing.
  {
    const world = createWorld();
    const account = addAccount(world, 1, {
      attorney: "applicant",
      factors: [{ id: idOf(9, 1), status: "unverified" }],
    });
    const rec = recorder();
    const state = await confirmTotpEnrollment(
      sourcesFor(world, account.authId, {
        sources: { enrolment: rec.source },
      }),
      form({ code: "000000", to: "attorney" }),
    );
    assert.notEqual(state.status, "verified");
    assert.deepEqual(rec.calls, []);
  }
  // A step-up of an ordinary session.
  {
    const world = createWorld();
    const account = addAccount(world, 1, {
      attorney: "approved",
      factors: [{ id: idOf(9, 1) }],
    });
    const rec = recorder();
    const state = await stepUpSession(
      sourcesFor(world, account.authId, {
        sources: { enrolment: rec.source },
      }),
      form({ code: "123456", to: "attorney" }),
    );
    assert.equal(state.status, "verified");
    assert.deepEqual(rec.calls, ["record"]);
  }
  // A recorder that fails or throws never changes the state reported.
  for (const behaviour of [
    async () => ({ kind: "unreadable" }),
    async () => Promise.reject(new Error("synthetic")),
  ]) {
    const world = createWorld();
    const account = addAccount(world, 1, {
      attorney: "approved",
      factors: [{ id: idOf(9, 1) }],
    });
    const rec = recorder(behaviour);
    const state = await stepUpSession(
      sourcesFor(world, account.authId, {
        sources: { enrolment: rec.source },
      }),
      form({ code: "123456", to: "attorney" }),
    );
    assert.equal(state.status, "verified");
    assert.deepEqual(rec.calls, ["record"]);
  }
  // Without the recorder (earlier fixtures), nothing else changes.
  {
    const world = createWorld();
    const account = addAccount(world, 1, {
      attorney: "approved",
      factors: [{ id: idOf(9, 1) }],
    });
    const state = await stepUpSession(
      sourcesFor(world, account.authId),
      form({ code: "123456", to: "attorney" }),
    );
    assert.equal(state.status, "verified");
  }
  // The recorder is its own adapter, the one call of the database function.
  const adapter = codeOf(
    read("src/infrastructure/identity/enrolment-recorder.ts"),
  );
  assert.equal(adapter.match(/\.rpc\(/g)?.length, 1);
  assert.match(
    adapter.replace(/\s+/g, " "),
    /\.rpc\( "account_record_mfa_enrolment", ?\)/,
  );
});

test("P17C1-5. setting up two-step sign-in is the applicant workspace's preparation task, returning there", () => {
  assert.equal(
    stepUpTargetOf("/attorney/application", "attorney"),
    "/attorney/application",
  );
  // DEV-001 release 6 (pass 18a) re-pin: the checklist's task, linked to
  // the setup returning to the applicant workspace, done once on.
  const page = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(page.includes("twoStep={await attorneyTwoStepState()}"));
  const checklist = codeOf(read("src/application/activation-checklist.ts"));
  assert.ok(
    checklist.includes(
      'export const TWO_STEP_HREF = "/account/security?to=%2Fattorney%2Fapplication";',
    ),
  );
  assert.ok(checklist.includes('"Turn on two-step sign-in",'));
  assert.ok(checklist.includes('[TWO_STEP_HREF, "Set up"],'));
  // No page sends the applicant to the authenticator setup at Start.
  const apply = flat(read("app/attorney/apply/page.tsx"));
  assert.doesNotMatch(apply, /\/account\/security/);
  const gate = flat(read("app/account/gate.ts"));
  assert.ok(
    gate.includes(
      'return gate.status === "pass" ? "on" : gate.status === "never-enrolled" ? "off" : "unknown";',
    ),
  );
});

// ---------------------------------------------------------------------------
// Registration, confirmation, frame and welcome
// ---------------------------------------------------------------------------

test("P17C1-6. registration is compact: the account type once, one password toggle, and the counsel placeholder only as a pre-production environment note", () => {
  const page = codeOf(read("app/sign-up/page.tsx"));
  assert.doesNotMatch(page, /["']use (?:client|server)["']/);
  assert.ok(page.includes("environmentNote={isPreProductionEnvironment()}"));
  const formSource = read("app/sign-up/form.tsx");
  assert.match(formSource, /^"use client";\n/);
  const code = codeOf(formSource);
  assert.equal(code.match(/rz-acct-type/g)?.length, 1);
  assert.equal(code.match(/aria-label="Show passwords"/g)?.length, 1);
  assert.doesNotMatch(code, /eyebrow|\bstyle=|dangerouslySetInnerHTML/);
  assert.ok(code.includes("<AuthFrame aside={null}>"));
  assert.match(
    flat(formSource),
    /\{environmentNote \? \( <p className="rz-envnote xs"> <span className="rz-envnote__tag">Staging<\/span> The final Terms and Privacy notice wording is pending counsel; this environment shows placeholder text\. <\/p> \) : null\}/,
  );
  // Staging and development only; anything else, a missing value included,
  // is not.
  assert.equal(
    isPreProductionEnvironment({ ROSUNO_ENVIRONMENT_CLASS: "staging" }),
    true,
  );
  assert.equal(
    isPreProductionEnvironment({ ROSUNO_ENVIRONMENT_CLASS: "development" }),
    true,
  );
  for (const value of ["production", "Staging", "", undefined, " staging"]) {
    assert.equal(
      isPreProductionEnvironment({ ROSUNO_ENVIRONMENT_CLASS: value }),
      false,
      String(value),
    );
  }
});

test("P17C1-7. the email confirmation pages offer no home-page link (the brand stays the exit, Sign in the recovery)", () => {
  const route = codeOf(read("app/auth/confirm/route.ts"));
  assert.doesNotMatch(route, /HOME_LINK|Return to the home page|Back to home/);
  assert.equal(route.match(/href="\/"/g)?.length, 1);
  assert.ok(route.includes('<a class="brand" href="/">'));
  assert.ok(
    route.includes(
      '`<p>One step to finish setting up your Rosuno account.</p>\n<form method="post" action="/auth/confirm">',
    ),
  );
  assert.ok(
    route.includes("const SIGN_IN_LINK = '<a href=\"/sign-in\">Sign in</a>';"),
  );
});

test("P17C1-8. the application frame draws no breadcrumb and no workspace tabs while the application is completed", () => {
  const render = (props) =>
    renderToStaticMarkup(
      createElement(
        frame.ApplicantFrame,
        { title: "Synthetic", titleId: "synthetic-title", ...props },
        createElement("p", null, "Body"),
      ),
    );
  const completing = render({
    area: "application",
    rail: frame.railBefore(),
  });
  assert.doesNotMatch(
    completing,
    /rz-apnav|breadcrumb|aria-label="Breadcrumb"/i,
  );
  assert.doesNotMatch(completing, /href="\/"/);
  assert.match(completing, /aria-label="Application sections"/);
  const sent = render({ area: "status", nav: true, bare: true });
  assert.equal(sent.match(/<nav class="rz-apnav"/g)?.length, 1);
  assert.deepEqual(
    [...sent.matchAll(/data-section-link="">([^<]+)</g)].map((m) => m[1]),
    ["Overview", "Application", "Help"],
  );
  assert.deepEqual(
    frame.APPLICANT_NAV.map((link) => link.href),
    ["/attorney/application", "/attorney/professional", "/help"],
  );
  // The application shows the navigation only once sent; the workspace
  // only before approval.
  assert.ok(
    codeOf(read("app/attorney/professional/page.tsx")).includes(
      "nav={submitted}",
    ),
  );
  assert.ok(
    codeOf(read("app/attorney/application/page.tsx")).includes(
      "nav={!approved}",
    ),
  );
});

test("P17C1-9. the welcome is short: what you'll need, how it works, what starting does not do once, and Start my application", () => {
  const apply = codeOf(read("app/attorney/apply/page.tsx"));
  assert.equal(apply.match(/Start my application/g)?.length, 1);
  assert.ok(apply.includes('<ul className="rz-ap-needs rz-ap-needs--list">'));
  assert.ok(apply.includes('<ol className="rz-ap-steps sm">'));
  assert.equal(
    flat(apply).match(/doesn&apos;t verify or approve you\./g)?.length,
    1,
  );
  assert.doesNotMatch(
    apply,
    /ReturnHome|href="\/"|placeholder|How review works/i,
  );
  assert.ok(apply.includes("const START_RAIL = railBefore();"));
});

// ---------------------------------------------------------------------------
// Add all US states
// ---------------------------------------------------------------------------

function staffWorld({ capability = true } = {}) {
  const world = createConfigurationWorld();
  const staff = addStaff(world, 1);
  if (capability) {
    grant(world, staff.userId, "manage_jurisdiction_configuration");
  }
  return { world, staff };
}

// The fixture's write port, with each created jurisdiction recorded as the
// database would, and the credential option commands answering as given.
function writesWith(world, optionAnswers = {}) {
  const base = configurationWritesFor(world);
  return Object.freeze({
    ...base,
    createJurisdiction: async (code, name, regionType) => {
      const result = await base.createJurisdiction(code, name, regionType);
      if (result.outcome === "created") {
        world.jurisdictions.push({
          id: result.value,
          code,
          name,
          region_type: regionType,
          lifecycle_state: "unsupported",
          updated_at: "2026-12-01T00:00:00.000000+00:00",
        });
      }
      return result;
    },
    createCredentialOption: async (...args) => {
      world.writes.push({ name: "createCredentialOption", args });
      return optionAnswers.create ?? answer("created", world.nextId());
    },
    changeCredentialOption: async (...args) => {
      world.writes.push({ name: "changeCredentialOption", args });
      return optionAnswers.change ?? answer("applied");
    },
    moveCredentialOption: async (...args) => {
      world.writes.push({ name: "moveCredentialOption", args });
      return optionAnswers.move ?? answer("applied");
    },
  });
}

const ENTRIES = US_STATES_AND_DC.map((region) => ({
  code: region.code,
  name: region.name,
  regionType: region.type,
}));
const ADD_ALL = configurationForm({
  [ADD_MISSING_JURISDICTIONS_INTENT.field]:
    ADD_MISSING_JURISDICTIONS_INTENT.value,
});

test("P17C1-10. the list is the 50 states and the District of Columbia, without territories", () => {
  assert.equal(US_STATES_AND_DC.length, 51);
  assert.equal(new Set(US_STATES_AND_DC.map((r) => r.code)).size, 51);
  assert.equal(new Set(US_STATES_AND_DC.map((r) => r.name)).size, 51);
  assert.ok(US_STATES_AND_DC.some((r) => r.name === "District of Columbia"));
  assert.ok(US_STATES_AND_DC.every((r) => r.type !== "Territory"));
  assert.ok(Object.isFrozen(US_STATES_AND_DC));
});

test("P17C1-11. Add all US states creates only the missing ones through the one jurisdiction write, and a second click creates nothing", async () => {
  const { world, staff } = staffWorld();
  const [first, second] = US_STATES_AND_DC;
  // One already held by code, one by name (another code).
  addJurisdiction(world, 1, first.code, "live");
  world.jurisdictions.push({
    id: configurationIdOf(5, 2),
    code: "SYN_OTHER",
    name: second.name,
    region_type: "synthetic",
    lifecycle_state: "waitlist",
    updated_at: "2026-11-30T00:00:00.000000+00:00",
  });
  const sources = configurationSources(world, staff.authId, {
    writes: async () => writesWith(world),
  });
  assert.deepEqual(await addMissingJurisdictions(sources, ADD_ALL, ENTRIES), {
    status: "recorded",
  });
  const created = world.writes.filter((w) => w.name === "createJurisdiction");
  assert.equal(created.length, 49);
  assert.ok(created.every((w) => w.args.length === 3));
  assert.ok(!created.some((w) => w.args[0] === first.code));
  assert.ok(!created.some((w) => w.args[1] === second.name));
  assert.deepEqual(created[0].args, [
    US_STATES_AND_DC[2].code,
    US_STATES_AND_DC[2].name,
    US_STATES_AND_DC[2].type,
  ]);
  // Idempotent.
  world.writes.length = 0;
  assert.deepEqual(await addMissingJurisdictions(sources, ADD_ALL, ENTRIES), {
    status: "unchanged",
  });
  assert.deepEqual(world.writes, []);
});

test("P17C1-12. Add all US states checks the form, the staff identity and the capability first; a conflict is skipped and any other refusal stops the run", async () => {
  {
    const { world, staff } = staffWorld({ capability: false });
    const sources = configurationSources(world, staff.authId, {
      writes: async () => writesWith(world),
    });
    assert.deepEqual(await addMissingJurisdictions(sources, ADD_ALL, ENTRIES), {
      status: "denied",
    });
    assert.deepEqual(world.writes, []);
  }
  {
    const { world, staff } = staffWorld();
    const sources = configurationSources(world, staff.authId, {
      writes: async () => writesWith(world),
    });
    for (const [formData, entries] of [
      [configurationForm({}), ENTRIES],
      [configurationForm({ intent: "something-else" }), ENTRIES],
      [
        configurationForm({
          intent: [
            ADD_MISSING_JURISDICTIONS_INTENT.value,
            ADD_MISSING_JURISDICTIONS_INTENT.value,
          ],
        }),
        ENTRIES,
      ],
      [{ intent: ADD_MISSING_JURISDICTIONS_INTENT.value }, ENTRIES],
      [ADD_ALL, []],
      [ADD_ALL, [{ code: "lower", name: "Synthetic", regionType: "State" }]],
      [ADD_ALL, [{ code: "SY", name: " Padded", regionType: "State" }]],
    ]) {
      assert.deepEqual(
        await addMissingJurisdictions(sources, formData, entries),
        { status: "unavailable" },
      );
    }
    assert.deepEqual(world.writes, []);
  }
  {
    const { world, staff } = staffWorld();
    let n = 0;
    world.answers.set("createJurisdiction", () => {
      n += 1;
      return n === 1 ? answer("conflict") : answer("created", world.nextId());
    });
    const sources = configurationSources(world, staff.authId);
    assert.deepEqual(await addMissingJurisdictions(sources, ADD_ALL, ENTRIES), {
      status: "recorded",
    });
    assert.equal(n, 51);
  }
  {
    const { world, staff } = staffWorld();
    let n = 0;
    world.answers.set("createJurisdiction", () => {
      n += 1;
      return n === 3 ? answer("denied") : answer("created", world.nextId());
    });
    const sources = configurationSources(world, staff.authId);
    assert.deepEqual(await addMissingJurisdictions(sources, ADD_ALL, ENTRIES), {
      status: "denied",
    });
    assert.equal(n, 3);
  }
  // The action is the ordinary runner over the factual list; nothing seeds
  // jurisdictions.
  const actions = flat(read("app/staff/actions.ts"));
  assert.ok(
    actions.includes(
      'return run("addAllUsStates", addAllUsStates, "jurisdictions", formData);',
    ),
  );
});

// ---------------------------------------------------------------------------
// Credential option lists
// ---------------------------------------------------------------------------

const OPTION = configurationIdOf(7, 1);
const VERSION = "2026-12-01T10:00:00.000Z";

test("P17C1-13. staff add, rename, retire, restore and move options with the jurisdiction-configuration capability; each sends exactly its named values", async () => {
  const { world, staff } = staffWorld();
  const sources = configurationSources(world, staff.authId, {
    writes: async () => writesWith(world),
  });
  assert.deepEqual(
    await createCredentialOption(
      sources,
      configurationForm({ kind: "license_type", label: " Synthetic type " }),
    ),
    { status: "recorded" },
  );
  assert.deepEqual(world.writes.at(-1), {
    name: "createCredentialOption",
    args: ["license_type", "Synthetic type"],
  });
  for (const [intent, extra, retired] of [
    ["rename", { retired: "false" }, false],
    ["rename", { retired: "true" }, true],
    ["retire", {}, true],
    ["restore", {}, false],
  ]) {
    assert.deepEqual(
      await changeCredentialOption(
        sources,
        configurationForm({
          option: OPTION,
          expected_updated_at: VERSION,
          intent,
          label: "Synthetic renamed",
          ...extra,
        }),
      ),
      { status: "recorded" },
      intent,
    );
    assert.deepEqual(world.writes.at(-1), {
      name: "changeCredentialOption",
      args: [OPTION, VERSION, "Synthetic renamed", retired],
    });
  }
  for (const direction of ["up", "down"]) {
    assert.deepEqual(
      await moveCredentialOption(
        sources,
        configurationForm({
          option: OPTION,
          expected_updated_at: VERSION,
          direction,
        }),
      ),
      { status: "recorded" },
    );
    assert.deepEqual(world.writes.at(-1), {
      name: "moveCredentialOption",
      args: [OPTION, VERSION, direction],
    });
  }
});

test("P17C1-14. option commands refuse without the capability, check every field first, and map the database's answers", async () => {
  {
    const { world, staff } = staffWorld({ capability: false });
    const sources = configurationSources(world, staff.authId, {
      writes: async () => writesWith(world),
    });
    assert.deepEqual(
      await createCredentialOption(
        sources,
        configurationForm({ kind: "coverage_type", label: "Synthetic" }),
      ),
      { status: "denied" },
    );
    assert.deepEqual(world.writes, []);
  }
  const { world, staff } = staffWorld();
  const sources = configurationSources(world, staff.authId, {
    writes: async () => writesWith(world),
  });
  for (const fields of [
    { kind: "jurisdiction", label: "Synthetic" },
    { label: "Synthetic" },
  ]) {
    assert.deepEqual(
      await createCredentialOption(sources, configurationForm(fields)),
      { status: "unavailable" },
    );
  }
  const blank = await createCredentialOption(
    sources,
    configurationForm({ kind: "license_type", label: "  " }),
  );
  assert.equal(blank.status, "invalid");
  const long = await createCredentialOption(
    sources,
    configurationForm({ kind: "license_type", label: "x".repeat(81) }),
  );
  assert.equal(long.status, "invalid");
  for (const fields of [
    {
      option: "not-an-id",
      expected_updated_at: VERSION,
      intent: "rename",
      label: "S",
    },
    {
      option: OPTION,
      expected_updated_at: "yesterday",
      intent: "rename",
      label: "S",
    },
    {
      option: OPTION,
      expected_updated_at: VERSION,
      intent: "delete",
      label: "S",
    },
  ]) {
    assert.deepEqual(
      await changeCredentialOption(sources, configurationForm(fields)),
      { status: "unavailable" },
    );
  }
  assert.deepEqual(
    await moveCredentialOption(
      sources,
      configurationForm({
        option: OPTION,
        expected_updated_at: VERSION,
        direction: "left",
      }),
    ),
    { status: "unavailable" },
  );
  assert.deepEqual(world.writes, []);
  // Answers.
  const answered = async (optionAnswers, run, fields) =>
    run(
      configurationSources(world, staff.authId, {
        writes: async () => writesWith(world, optionAnswers),
      }),
      configurationForm(fields),
    );
  const create = { kind: "license_type", label: "Synthetic" };
  assert.deepEqual(
    await answered(
      { create: answer("rate_limited") },
      createCredentialOption,
      create,
    ),
    { status: "refused", reason: "locked" },
  );
  assert.deepEqual(
    await answered(
      { create: answer("conflict") },
      createCredentialOption,
      create,
    ),
    { status: "refused", reason: "conflict" },
  );
  assert.deepEqual(
    await answered(
      { create: answer("created", "not-an-id") },
      createCredentialOption,
      create,
    ),
    { status: "unconfirmed" },
  );
  const change = {
    option: OPTION,
    expected_updated_at: VERSION,
    intent: "retire",
    label: "Synthetic",
  };
  assert.deepEqual(
    await answered(
      { change: answer("unchanged") },
      changeCredentialOption,
      change,
    ),
    { status: "unchanged" },
  );
  // DEV-001 release 6 (pass 18a) re-pin (security review nit): restoring
  // into a list of 50 active options answers rate_limited, said as "not
  // possible in this state", as adding to a full list does.
  assert.deepEqual(
    await answered(
      { change: answer("rate_limited") },
      changeCredentialOption,
      change,
    ),
    { status: "refused", reason: "locked" },
  );
});

test("P17C1-15. staff read both lists only with the capability; applicants read the active labels in order, or none", async () => {
  const optionRow = (n, kind, label, retired = null) => ({
    option_id: configurationIdOf(7, n),
    option_kind: kind,
    label,
    sort_position: n,
    retired_at: retired,
    updated_at: VERSION,
  });
  {
    const { world, staff } = staffWorld();
    let reads = 0;
    const sources = configurationSources(world, staff.authId, {
      reads: async () =>
        Object.freeze({
          ...configurationReadsFor(world, staff.authId),
          credentialOptions: async () => {
            reads += 1;
            return rowsOf([
              optionRow(1, "license_type", "Synthetic licence"),
              optionRow(2, "coverage_type", "Synthetic cover", VERSION),
            ]);
          },
        }),
    });
    const view = await resolveCredentialOptions(sources);
    assert.equal(view.status, "ready");
    assert.equal(view.canManage, true);
    assert.deepEqual(
      view.licenseTypes.map((o) => [o.label, o.retired]),
      [["Synthetic licence", false]],
    );
    assert.deepEqual(
      view.coverageTypes.map((o) => [o.label, o.retired]),
      [["Synthetic cover", true]],
    );
    assert.equal(reads, 1);
  }
  {
    const { world, staff } = staffWorld({ capability: false });
    let reads = 0;
    const sources = configurationSources(world, staff.authId, {
      reads: async () =>
        Object.freeze({
          ...configurationReadsFor(world, staff.authId),
          credentialOptions: async () => {
            reads += 1;
            return rowsOf([]);
          },
        }),
    });
    assert.deepEqual(await resolveCredentialOptions(sources), {
      status: "ready",
      canManage: false,
      licenseTypes: [],
      coverageTypes: [],
    });
    assert.equal(reads, 0);
  }
  // The applicant's choices.
  const applicant = (answers) => ({
    reads: async () =>
      Object.freeze({
        credentialOptions: async (kind) => answers[kind],
      }),
  });
  const active = (n, label) => ({
    option_id: configurationIdOf(7, n),
    label,
    sort_position: n,
  });
  assert.deepEqual(
    await resolveCredentialChoices(
      applicant({
        license_type: rowsOf([
          active(1, "Synthetic A"),
          active(2, "Synthetic B"),
        ]),
        coverage_type: rowsOf([active(3, "Synthetic C")]),
      }),
    ),
    {
      licenseTypes: ["Synthetic A", "Synthetic B"],
      coverageTypes: ["Synthetic C"],
    },
  );
  // A list that doesn't add up is empty (the free text alone), the other
  // kept.
  assert.deepEqual(
    await resolveCredentialChoices(
      applicant({
        license_type: rowsOf([{ ...active(1, "Synthetic A"), extra: 1 }]),
        coverage_type: { kind: "unreadable" },
      }),
    ),
    { licenseTypes: [], coverageTypes: [] },
  );
  assert.deepEqual(
    await resolveCredentialChoices(
      applicant({
        license_type: rowsOf([active(1, "Same"), active(2, "Same")]),
        coverage_type: rowsOf([active(3, "Synthetic C")]),
      }),
    ),
    { licenseTypes: [], coverageTypes: ["Synthetic C"] },
  );
  assert.deepEqual(
    await resolveCredentialChoices({ reads: async () => Object.freeze({}) }),
    { licenseTypes: [], coverageTypes: [] },
  );
});

test("P17C1-16. nothing is seeded: the suggestions are offered on the page and created only by the ordinary add", () => {
  const panel = read("app/staff/jurisdictions/credential-options.tsx");
  assert.match(panel, /^"use client";\n/);
  const code = codeOf(panel);
  assert.doesNotMatch(code, /\bstyle=|dangerouslySetInnerHTML|infrastructure/);
  for (const label of [
    "Full admission (active)",
    "Pro hac vice",
    "Registered in-house counsel",
    "Foreign legal consultant",
    "Inactive/retired status",
    "Lawyers professional liability (claims-made)",
    "Occurrence-based",
    "Tail/extended reporting",
  ]) {
    assert.equal(code.split(`"${label}"`).length - 1, 1, label);
  }
  // Each suggestion posts the ordinary add.
  assert.ok(
    flat(panel).includes(
      '<form action={formAction} key={label}> <input type="hidden" name="kind" value={kind} /> <input type="hidden" name="label" value={label} />',
    ),
  );
  const migration = readRepository(
    "supabase/migrations/20261213020000_dev_001_credential_type_options.sql",
  );
  assert.equal(
    migration.match(/insert into public\.credential_type_options/g)?.length,
    1,
  );
  for (const label of ["Pro hac vice", "Occurrence-based", "Full admission"]) {
    assert.ok(!migration.includes(label), label);
  }
  // The jurisdiction list draws the panel for staff who may manage it.
  const page = flat(read("app/staff/jurisdictions/page.tsx"));
  assert.ok(
    page.includes("resolveCredentialOptions(STAFF_CONFIGURATION_SOURCES)"),
  );
  assert.ok(page.includes("<CredentialOptionsPanel"));
});

// ---------------------------------------------------------------------------
// Compact credential fields
// ---------------------------------------------------------------------------

test("P17C1-17. the type selector offers the active options and Other (describe), posting one value; without options the free text alone", () => {
  const html = (props) =>
    renderToStaticMarkup(
      createElement(fields.TypeChoiceField, {
        id: "license-type",
        name: "license_type",
        label: "Licence type",
        otherLabel: "Describe the licence type",
        ...props,
      }),
    );
  const none = html({ options: [] });
  assert.match(none, /<input[^>]*name="license_type"/);
  assert.doesNotMatch(none, /<select/);
  const some = html({ options: ["Synthetic A", "Synthetic B"] });
  assert.match(some, /<select/);
  assert.deepEqual(
    [...some.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [
      m[1],
      m[2],
    ]),
    [
      ["", "Not stated"],
      ["Synthetic A", "Synthetic A"],
      ["Synthetic B", "Synthetic B"],
      ["__other__", "Other (describe)"],
    ],
  );
  // The select itself posts nothing; one hidden field carries the value.
  assert.doesNotMatch(some, /<select[^>]*name=/);
  assert.equal(some.match(/name="license_type"/g)?.length, 1);
  assert.match(some, /<input type="hidden" name="license_type" value=""\/>/);
  const known = html({ options: ["Synthetic A"], defaultValue: "Synthetic A" });
  assert.match(
    known,
    /<input type="hidden" name="license_type" value="Synthetic A"\/>/,
  );
  // A saved text that isn't an option is kept as Other, with its text.
  const other = html({ options: ["Synthetic A"], defaultValue: "Own words" });
  assert.match(
    other,
    /<input type="hidden" name="license_type" value="Own words"\/>/,
  );
  assert.match(other, /value="Own words"/);
  assert.match(other, /Describe the licence type/);
});

test("P17C1-18. amounts show digit grouping in the named currency; the jurisdiction picker posts the chosen id and notes only where it matters", () => {
  const money = renderToStaticMarkup(
    createElement(fields.MoneyField, {
      id: "per-occurrence",
      name: "per_occurrence_limit",
      label: "Per claim",
      currency: "USD",
      defaultValue: "1000000",
    }),
  );
  assert.match(money, /Per claim \(USD\)/);
  assert.match(money, /name="per_occurrence_limit"/);
  assert.match(money, /value="1,000,000"/);
  assert.match(money, /inputMode="decimal"|inputmode="decimal"/);
  const kept = renderToStaticMarkup(
    createElement(fields.MoneyField, {
      id: "aggregate",
      name: "aggregate_limit",
      label: "Aggregate",
      currency: "",
      defaultValue: "about a million",
    }),
  );
  assert.match(kept, /value="about a million"/);
  assert.match(kept, />Aggregate</);
  const options = [
    { value: configurationIdOf(5, 1), label: "Synthetic One" },
    { value: configurationIdOf(5, 2), label: "Synthetic Two" },
  ];
  const picker = (defaultValue) =>
    renderToStaticMarkup(
      createElement(fields.JurisdictionPicker, {
        id: "jurisdiction",
        options,
        defaultValue,
        notes: { [configurationIdOf(5, 2)]: "waitlist" },
      }),
    );
  const plain = picker(configurationIdOf(5, 1));
  assert.match(
    plain,
    new RegExp(
      `<input type="hidden" name="jurisdiction_id" value="${configurationIdOf(5, 1)}"/>`,
    ),
  );
  assert.match(plain, /role="combobox"/);
  assert.match(plain, /value="Synthetic One"/);
  assert.doesNotMatch(plain, /rz-jpick__note/);
  const noted = picker(configurationIdOf(5, 2));
  assert.match(noted, /rz-jpick__note/);
  assert.match(noted, /Rosuno isn(?:&#x27;|')t open here yet/);
  // The source holds no inline style or raw markup.
  assert.doesNotMatch(
    codeOf(read("app/attorney/professional/credential-fields.tsx")),
    /\bstyle=|dangerouslySetInnerHTML|\.rpc\(|process\.env|infrastructure/,
  );
});

test("P17C1-19. licences are numbered cards with add-another inline, and corrections keep the release 5 flow", () => {
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(page.includes('<ol className="rz-creds">'));
  assert.match(page, /Admission \$\{/);
  assert.ok(page.includes("+ Add another licence"));
  assert.ok(page.includes("+ Add another policy"));
  assert.ok(page.includes("<FlaggedClaim"));
  assert.ok(
    page.includes("resolveCredentialChoices(ATTORNEY_PROFESSIONAL_SOURCES)"),
  );
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  for (const label of [
    "Add licence",
    "Save licence",
    "Save corrected licence",
    "Add policy",
    "Save policy",
    "More details: limits and dates (optional)",
  ]) {
    assert.ok(forms.includes(label), label);
  }
  assert.ok(forms.includes("<JurisdictionPicker"));
  assert.ok(forms.includes("<TypeChoiceField"));
  assert.ok(forms.includes("<MoneyField"));
  assert.doesNotMatch(forms, /\bstyle=|dangerouslySetInnerHTML/);
});

// ---------------------------------------------------------------------------
// Migrations and governance records
// ---------------------------------------------------------------------------

test("P17C1-20. the migrations, the decision log, the work item and the migration register reference the adopted decision", () => {
  const decisionId = "DEC-20261201-MFA-ACTIVATION";
  const mfa = readRepository(
    "supabase/migrations/20261213010000_dev_001_attorney_mfa_activation.sql",
  );
  assert.ok(mfa.split("\n").slice(0, 4).join("\n").includes(decisionId));
  assert.ok(
    mfa.includes("create function public.attorney_assurance_met(p_scope text)"),
  );
  assert.ok(
    mfa.includes(
      "create function public.lock_current_attorney_profile_preactivation(for_change boolean, p_scope text)",
    ),
  );
  assert.ok(
    mfa.includes("create function public.account_record_mfa_enrolment()"),
  );
  // Listing and booking need the recorded marker.
  assert.ok(
    (mfa.match(/and u\.mfa_enrolled_at is not null/g)?.length ?? 0) >= 4,
  );
  const log = JSON.parse(readRepository("governance/decision-log.json"));
  const entry = log.decisions.find((d) => d.decision_id === decisionId);
  assert.ok(entry);
  assert.equal(entry.status, "accepted");
  const items = JSON.parse(readRepository("governance/work-items/index.json"));
  const program = items.work_items.find(
    (w) => w.work_item_id === "WI-P2-DEV-001-ENGINEERING-PROGRAM",
  );
  assert.ok(program.decision_refs.includes(decisionId));
  const register = JSON.parse(
    readRepository("governance/migrations/reviewed-migrations.json"),
  );
  const byId = new Map(register.migrations.map((m) => [m.migration_id, m]));
  const first = byId.get("20261213010000_dev_001_attorney_mfa_activation");
  const second = byId.get("20261213020000_dev_001_credential_type_options");
  assert.ok(first.decision_refs.includes(decisionId));
  assert.equal(first.applied_environment, "none");
  assert.equal(second.applied_environment, "none");
  assert.equal(second.sequence, first.sequence + 1);
});
