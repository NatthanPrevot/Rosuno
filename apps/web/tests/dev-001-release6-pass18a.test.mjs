// DEV-001 release 6, pass 18a: the application's practice areas and About
// you, the review, information-request corrections, the account-preparation
// checklist and Go live (owner decision register row 38; migration
// 20261214010000), the staff lifecycle fixes, and the in-place corrections of
// 20261213010000 and 20261213020000 after the security review of 98fd9f1
// (M1, L1, L2, L3 and the nits). Synthetic data only.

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
  checklistOf,
  STATE_TEXT,
} from "../src/application/activation-checklist.ts";
import { informationItemsOf } from "../src/application/information-request-items.ts";
import {
  readActivation,
  resolveMarketplaceActivation,
  setMarketplaceListing,
} from "../src/application/marketplace-activation.ts";
import { resolveStaffQueue } from "../src/application/staff-verification.ts";
import {
  feesFactOf,
  photoFactOf,
  practiceAreaFactsOf,
  verificationFactsOf,
} from "../src/presentation/activation-facts.ts";
import { appLinkNavigation, writeAppLink } from "./app-link-fixture.mjs";
import {
  addAttorney,
  addGrant,
  addStaff,
  createWorld,
  staffSources,
} from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const repo = (path) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// A synthetic session token (never a real credential).
const JWT = ["synthetic", "session", "jwt"].join(".");

// ---------------------------------------------------------------------------
// A loader for the client modules (transpiled, their actions stubbed).
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-18a-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const appLink = writeAppLink(directory);
const loaded = new Map();
const stub = (name, text) => {
  const file = join(directory, name);
  writeFileSync(file, text);
  return pathToFileURL(file).href;
};
const PROFESSIONAL_ACTIONS = stub(
  "professional-actions.mjs",
  "const action = async (state) => state;\nexport const saveDetails = action, uploadPhoto = action, removePhoto = action;\n",
);
const AREA_ACTIONS = stub(
  "area-actions.mjs",
  "const action = async (state) => state;\nexport const startRequests = action, saveRequest = action, withdrawRequest = action;\n",
);

async function load(path, stubs = {}) {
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
      if (Object.hasOwn(stubs, specifier)) {
        return `${keyword}"${stubs[specifier]}"`;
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
// The checklist (one model for the applicant workspace and the Overview)
// ---------------------------------------------------------------------------

const ready = (overrides = {}) => ({
  status: "ready",
  listingState: "not_live",
  changedAt: null,
  profileState: "approved",
  twoStepEnrolled: true,
  namePresentable: true,
  listable: [ID(1)],
  listed: [],
  currentOffers: 1,
  weeklyRules: 2,
  ready: true,
  ...overrides,
});

const facts = (overrides = {}) => ({
  stage: "approved",
  informationItems: [],
  profileHref: "/attorney/professional#profile-studio",
  photoHref: "/attorney/professional?tab=photo#profile-studio",
  profile: { name: true, headline: true, bio: true },
  photo: "published",
  fees: "set",
  hours: true,
  twoStep: "on",
  configuredPending: 0,
  verification: {
    waiting: [],
    yours: [],
    insuranceRequired: false,
    licenceVerified: true,
  },
  practiceAreas: { pending: 0, approved: 1, retired: [] },
  activation: ready(),
  jurisdictionName: () => "Synthetic State A",
  ...overrides,
});

const group = (list, name) =>
  list.items.filter((entry) => entry.group === name).map((entry) => entry.key);

test("P18A-1. the workspace's states: in progress, more information (each item linked), under review, preparation complete awaiting review, approved with tasks left, ready to go live, live and paused, each in words", () => {
  assert.equal(
    checklistOf(facts({ stage: "draft", activation: null })).state,
    "draft",
  );
  const asked = checklistOf(
    facts({
      stage: "information-required",
      activation: null,
      informationItems: [
        {
          text: "Correct or withdraw your licence · Synthetic State A",
          href: "/attorney/professional?section=credentials#licence-x",
          label: "Open licence",
        },
      ],
    }),
  );
  assert.equal(asked.state, "information-required");
  assert.equal(asked.items[0].group, "you");
  assert.equal(
    asked.items[0].href,
    "/attorney/professional?section=credentials#licence-x",
  );
  const reviewing = checklistOf(
    facts({ stage: "under-review", activation: null, fees: "not-set" }),
  );
  assert.equal(reviewing.state, "under-review");
  assert.ok(group(reviewing, "rosuno").includes("review"));
  assert.equal(
    checklistOf(facts({ stage: "under-review", activation: null })).state,
    "prepared-awaiting-review",
  );
  const left = checklistOf(
    facts({ activation: ready({ ready: false }), hours: false }),
  );
  assert.equal(left.state, "approved-preparing");
  assert.equal(left.canGoLive, false);
  const go = checklistOf(facts());
  assert.equal(go.state, "ready-to-go-live");
  assert.equal(go.canGoLive, true);
  assert.equal(go.canPause, false);
  const live = checklistOf(
    facts({
      activation: ready({
        listingState: "live",
        listed: [ID(1)],
        changedAt: "2026-12-05T10:00:00Z",
      }),
    }),
  );
  assert.equal(live.state, "live");
  assert.equal(live.canGoLive, false);
  assert.equal(live.canPause, true);
  assert.equal(live.listing.text, "Listed in Synthetic State A.");
  const paused = checklistOf(
    facts({
      activation: ready({
        listingState: "paused",
        changedAt: "2026-12-05T10:00:00Z",
      }),
    }),
  );
  assert.equal(paused.state, "paused");
  assert.equal(paused.canGoLive, true);
  for (const state of Object.keys(STATE_TEXT)) {
    assert.ok(STATE_TEXT[state].title.length > 0, state);
  }
  assert.equal(STATE_TEXT.live.title, "Your profile is live");
  assert.equal(STATE_TEXT["ready-to-go-live"].title, "Ready to go live");
});

test("P18A-2. Go live is offered only from the database's own readiness (approved, ready, not live): never before approval, never while a requirement is unmet, never as Rosuno's task", () => {
  assert.equal(checklistOf(facts({ stage: "under-review" })).canGoLive, false);
  assert.equal(
    checklistOf(facts({ activation: ready({ ready: false }) })).canGoLive,
    false,
  );
  assert.equal(checklistOf(facts({ activation: null })).canGoLive, false);
  assert.equal(
    checklistOf(facts({ activation: { status: "unavailable" } })).canGoLive,
    false,
  );
});

test("P18A-3. who acts: staff checks are never attorney tasks; fees, hours and two-step sign-in are the attorney's (required), a headline, biography and photo recommended; Talk Now and insurance not required are not applicable", () => {
  const list = checklistOf(
    facts({
      fees: "not-set",
      hours: false,
      twoStep: "off",
      activation: ready({ twoStepEnrolled: false, ready: false }),
      photo: "pending",
      profile: { name: true, headline: false, bio: false },
      verification: {
        waiting: [
          {
            key: "license-check",
            title: "Your licence hasn’t been checked yet",
            detail: "Nothing to do unless they ask.",
          },
        ],
        yours: [],
        insuranceRequired: false,
        licenceVerified: false,
      },
      practiceAreas: { pending: 1, approved: 0, retired: [] },
    }),
  );
  const you = list.items.filter((entry) => entry.group === "you");
  assert.deepEqual(
    you.map((entry) => [entry.key, entry.required]),
    [
      ["about", false],
      ["fees", true],
      ["hours", true],
      ["two-step", true],
    ],
  );
  for (const entry of you) {
    assert.ok(entry.href !== null && entry.action !== null, entry.key);
  }
  assert.deepEqual(group(list, "rosuno"), [
    "photo-review",
    "license-check",
    "areas",
  ]);
  for (const entry of list.items.filter((e) => e.group === "rosuno")) {
    assert.equal(entry.href, null, entry.key);
  }
  assert.ok(group(list, "na").includes("talk-now"));
  assert.ok(group(list, "na").includes("insurance"));
  // Booking readiness is told apart from listing eligibility.
  assert.equal(list.booking.ok, false);
  assert.equal(
    list.booking.text,
    "Not bookable yet: set your fees and add weekly hours.",
  );
  assert.equal(
    list.listing.text,
    "Eligible to be listed in Synthetic State A once you go live.",
  );
});

test("P18A-4. hosted E2E r119: an approved practice area Rosuno no longer offers says so (D2), and no status line is a to-do (D3)", () => {
  const overview = {
    status: "ready",
    practiceAreas: [{ value: ID(5), label: "Offered area" }],
    memberships: [
      {
        status: "authorised",
        practiceAreaId: ID(5),
        practiceArea: "Offered area",
      },
      {
        status: "authorised",
        practiceAreaId: ID(6),
        practiceArea: "Retired area",
      },
      {
        status: "requested",
        practiceAreaId: ID(5),
        practiceArea: "Offered area",
      },
    ],
  };
  const areas = practiceAreaFactsOf(overview);
  assert.deepEqual(areas, {
    pending: 1,
    approved: 2,
    retired: ["Retired area"],
  });
  assert.equal(practiceAreaFactsOf({ status: "unavailable" }), null);
  const list = checklistOf(facts({ practiceAreas: areas }));
  const retired = list.items.find((entry) => entry.key === "areas-retired");
  assert.equal(retired.group, "na");
  assert.equal(retired.title, "Retired area is no longer offered");
  assert.match(
    retired.detail,
    /no longer offers this practice area in its catalog/,
  );
  // The Overview has no "To finish" card any more; availability is its
  // own card.
  const dashboard = codeOf(read("app/attorney/dashboard/page.tsx"));
  assert.doesNotMatch(dashboard, /To finish|todosOf|AREA_FILTER_NOTE/);
  assert.ok(dashboard.includes('title="Availability"'));
});

test("P18A-5. the facts from the reads: the listing readiness gaps split by who acts (a link is the attorney's, none or support is Rosuno's), the fees and photo facts as their reads answer", () => {
  const row = (factors, overrides = {}) => ({
    jurisdictionId: ID(1),
    waitlist: false,
    paused: false,
    listed: false,
    namePresentable: true,
    assessment: "undetermined",
    factors,
    practiceAreas: [],
    publicOffers: 0,
    offeredWindow: false,
    ...overrides,
  });
  const verification = verificationFactsOf(
    [
      row([
        {
          factor: "license",
          outcome: "undetermined",
          reason: "no_evidence",
          records: [
            {
              id: ID(7),
              outcome: "undetermined",
              reason: "no_source_observation",
            },
          ],
        },
        {
          factor: "insurance",
          outcome: "not_required",
          reason: null,
          records: [],
        },
      ]),
      row(
        [
          {
            factor: "license",
            outcome: "fail",
            reason: "license_expired",
            records: [
              { id: ID(8), outcome: "fail", reason: "license_expired" },
            ],
          },
        ],
        { jurisdictionId: ID(2) },
      ),
    ],
    {
      approved: true,
      listable: [],
      licenseNumber: (id) => (id === ID(7) ? "SYN-7" : "SYN-8"),
      jurisdictionName: () => "Synthetic State",
    },
  );
  assert.equal(verification.waiting.length, 1);
  assert.match(verification.waiting[0].title, /SYN-7/);
  assert.equal(verification.yours.length, 1);
  assert.equal(verification.yours[0].href, "/attorney/compliance#licences");
  assert.equal(verification.insuranceRequired, false);
  assert.equal(verification.licenceVerified, false);
  // A listable jurisdiction (everything met but going live) has no gap.
  assert.deepEqual(
    verificationFactsOf([row([], { jurisdictionId: ID(3) })], {
      approved: true,
      listable: [ID(3)],
      licenseNumber: () => null,
      jurisdictionName: () => "X",
    }).waiting,
    [],
  );
  assert.equal(verificationFactsOf(null, {}), null);
  assert.equal(
    feesFactOf({ status: "ready", options: null, current: [] }),
    "locked",
  );
  assert.equal(photoFactOf(null), null);
  assert.equal(
    photoFactOf({
      status: "ready",
      photo: null,
      configuration: { outcome: "none" },
    }),
    "not-offered",
  );
  assert.equal(
    photoFactOf({
      status: "ready",
      photo: { state: "pending_review" },
      configuration: { outcome: "selected" },
    }),
    "pending",
  );
});

// ---------------------------------------------------------------------------
// The activation read and command
// ---------------------------------------------------------------------------

const ROW = Object.freeze({
  listing_state: "live",
  listing_changed_at: "2026-12-05T10:00:00Z",
  profile_state: "approved",
  two_step_enrolled: true,
  name_presentable: true,
  listable_jurisdictions: [ID(1)],
  listed_jurisdictions: [ID(1)],
  current_offers: 2,
  weekly_rules: 3,
  ready: true,
});

test("P18A-6. the activation read is the database's own answer, read strictly (exact columns, states, a listed jurisdiction always listable, nothing listed unless live); no row is none; anything else unavailable", async () => {
  assert.equal(readActivation(ROW).listingState, "live");
  for (const broken of [
    { ...ROW, extra: 1 },
    { ...ROW, listing_state: "on" },
    { ...ROW, listing_state: "not_live" },
    { ...ROW, listing_changed_at: null },
    { ...ROW, listed_jurisdictions: [ID(9)] },
    { ...ROW, listing_state: "paused" },
    { ...ROW, current_offers: -1 },
    { ...ROW, ready: "yes" },
    { ...ROW, listable_jurisdictions: ["not-an-id"] },
  ]) {
    assert.equal(readActivation(broken), null, JSON.stringify(broken));
  }
  const sources = (answer) => ({
    port: async () => ({
      read: async () => answer,
      set: async () => undefined,
    }),
  });
  assert.equal(
    (await resolveMarketplaceActivation(sources({ kind: "rows", rows: [ROW] })))
      .status,
    "ready",
  );
  assert.deepEqual(
    await resolveMarketplaceActivation(sources({ kind: "rows", rows: [] })),
    { status: "none" },
  );
  for (const answer of [
    { kind: "unreadable" },
    { kind: "rows", rows: [ROW, ROW] },
    { kind: "rows", rows: [{ ...ROW, extra: 1 }] },
  ]) {
    assert.deepEqual(await resolveMarketplaceActivation(sources(answer)), {
      status: "unavailable",
    });
  }
  assert.deepEqual(
    await resolveMarketplaceActivation({ port: async () => null }),
    { status: "unavailable" },
  );
});

test("P18A-7. Go live and Pause: one fixed intent read strictly, the database's outcome mapped to a fixed state, anything else unavailable; the action asks the gate (no single-factor scope) and returns its refusal unchanged", async () => {
  const calls = [];
  const sources = (answer) => ({
    port: async () => ({
      read: async () => ({ kind: "rows", rows: [] }),
      set: async (action) => {
        calls.push(action);
        return answer;
      },
    }),
  });
  const form = (...values) => {
    const data = new FormData();
    for (const value of values) {
      data.append("intent", value);
    }
    return data;
  };
  for (const [answer, status] of [
    ["live", "live"],
    ["paused", "paused"],
    ["unchanged", "unchanged"],
    ["not_ready", "not-ready"],
    ["denied", "denied"],
    ["invalid", "unavailable"],
    ["something", "unavailable"],
    [undefined, "unavailable"],
  ]) {
    assert.deepEqual(
      await setMarketplaceListing(sources(answer), form("go_live")),
      { status },
      String(answer),
    );
  }
  calls.length = 0;
  for (const bad of [form(), form("launch"), form("go_live", "pause"), null]) {
    assert.deepEqual(await setMarketplaceListing(sources("live"), bad), {
      status: "unavailable",
    });
  }
  assert.deepEqual(calls, []);
  await setMarketplaceListing(sources("paused"), form("pause"));
  assert.deepEqual(calls, ["pause"]);
  const action = codeOf(read("app/attorney/activation-actions.ts"));
  assert.ok(
    action.includes(
      '  const refusal = await stepUpRefusal("attorney");\n  if (refusal !== null) {\n    return refusal;\n  }\n',
    ),
  );
  assert.doesNotMatch(action, /SINGLE_FACTOR_SCOPE/);
  const adapter = codeOf(
    read("src/infrastructure/professional/marketplace-activation-adapter.ts"),
  );
  assert.ok(adapter.includes('client.rpc("attorney_marketplace_activation")'));
  assert.ok(
    flat(adapter).includes(
      'client.rpc( "attorney_set_marketplace_listing", { p_action: action }, )',
    ),
  );
});

// ---------------------------------------------------------------------------
// Information-request corrections
// ---------------------------------------------------------------------------

test("P18A-8. a request for more information becomes its items, each linked to the section (and licence) it concerns, from the latest request; an unplaceable item opens the review", () => {
  const licences = [{ id: ID(11), jurisdiction: "Synthetic State A" }];
  const items = informationItemsOf(
    [
      { requestedAt: "2026-12-01T10:00:00Z", message: "Please:\n- Old item" },
      {
        requestedAt: "2026-12-03T10:00:00Z",
        message: [
          "Please:",
          "- Check and correct your personal information: the name shown to clients and your years in practice",
          "- Correct or withdraw your licence · Synthetic State A",
          "- Add your professional liability insurance",
          "- Tell us more about your practice in this area",
          "- Something unusual",
          "",
          "Thank you.",
        ].join("\n"),
      },
    ],
    licences,
    [],
  );
  assert.deepEqual(
    items.map((item) => item.href),
    [
      "/attorney/professional?section=personal",
      `/attorney/professional?section=credentials#licence-${ID(11)}`,
      "/attorney/professional?section=credentials#insurance",
      "/attorney/professional?section=practice-areas",
      "/attorney/professional?section=review",
    ],
  );
  assert.deepEqual(
    informationItemsOf(
      [
        {
          requestedAt: "2026-12-03T10:00:00Z",
          message: "Please update your photo.",
        },
      ],
      [],
      [],
    ).map((item) => [item.text, item.href]),
    [["Please update your photo.", "/attorney/professional?section=about"]],
  );
  assert.deepEqual(informationItemsOf([], [], []), []);
  // The licence cards carry the anchor the links name.
  assert.ok(
    codeOf(read("app/attorney/professional/page.tsx")).includes(
      "id={`licence-${license.id}`}",
    ),
  );
});

// ---------------------------------------------------------------------------
// Test configuration and placeholders
// ---------------------------------------------------------------------------

test("P18A-9. an unresolved placeholder is never consent: a marked test acknowledgment on Staging or in development, not available in Production; test-named configuration is marked there only", async () => {
  const config = await load("src/presentation/test-configuration.tsx");
  assert.equal(config.isPlaceholderText("[final text pending counsel]"), true);
  assert.equal(config.isPlaceholderText("I confirm the statement."), false);
  assert.equal(config.acknowledgmentLabelOf("I confirm.", false), "I confirm.");
  assert.equal(
    config.acknowledgmentLabelOf("[final text pending counsel]", false),
    null,
  );
  assert.match(
    config.acknowledgmentLabelOf("[final text pending counsel]", true),
    /^Test acknowledgment/,
  );
  assert.equal(config.isTestLabel("DEV TEST question"), true);
  assert.equal(config.isTestLabel("Synthetic Practice Area One (test)"), true);
  assert.equal(config.isTestLabel("Family law"), false);
  const marked = renderToStaticMarkup(
    createElement(config.ConfiguredName, {
      name: "Area One (test)",
      testEnvironment: true,
    }),
  );
  assert.ok(marked.includes("Test configuration"));
  const production = renderToStaticMarkup(
    createElement(config.ConfiguredName, {
      name: "Area One (test)",
      testEnvironment: false,
    }),
  );
  assert.equal(production.includes("Test configuration"), false);
  // The requirement form and the studio use it.
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  assert.ok(
    forms.includes(
      "const label = acknowledgmentLabelOf(a.text, testEnvironment);",
    ),
  );
  assert.doesNotMatch(forms, /label=\{a\.text\}/);
  const studio = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(
    studio.includes(
      "const uploadBlocked =\n    acknowledgmentText !== null && acknowledgmentLabel === null;",
    ),
  );
});

// ---------------------------------------------------------------------------
// The practice-area selector
// ---------------------------------------------------------------------------

test("P18A-10. practice areas: one searchable list, a chosen area's specializations right under it, Applies to naming the open states once (ticked, fixed) and the others with why; no Add, no Save, no nested form", async () => {
  const { PracticeAreaSelector } = await load(
    "app/attorney/practice-areas/area-selector.tsx",
    { "./actions.ts": AREA_ACTIONS },
  );
  const html = renderToStaticMarkup(
    createElement(PracticeAreaSelector, {
      areas: [
        { value: ID(21), label: "Synthetic Family" },
        { value: ID(22), label: "Synthetic Housing (test)" },
      ],
      subcategories: [
        {
          id: ID(31),
          practiceAreaId: ID(21),
          code: "custody",
          name: "Synthetic custody",
          active: true,
          approvalRequired: false,
          updatedAt: "2026-12-01T00:00:00Z",
        },
        {
          id: ID(32),
          practiceAreaId: ID(22),
          code: "eviction",
          name: "Synthetic eviction",
          active: true,
          approvalRequired: false,
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
      jurisdictions: [
        { id: ID(1), name: "Synthetic Open", status: "open" },
        { id: ID(2), name: "Synthetic Waitlist", status: "waitlist" },
      ],
      drafts: [
        {
          id: ID(41),
          jurisdictionId: ID(1),
          practiceAreaId: ID(21),
          statement: null,
          answers: {},
          acknowledgedKeys: [],
          subcategoryIds: [ID(31)],
        },
      ],
      held: [],
      editable: true,
      testEnvironment: true,
      requirements: {},
    }),
  );
  assert.ok(html.includes("Applies to"));
  assert.match(
    html,
    /<input type="checkbox"[^>]*disabled=""[^>]*\/><span class="sm">Synthetic Open<\/span>/,
  );
  assert.match(
    html,
    /<input type="checkbox"[^>]*checked=""[^>]*\/><span class="sm">Synthetic Open<\/span>/,
  );
  assert.ok(html.includes("<b>Synthetic Waitlist</b>: not open on Rosuno yet"));
  assert.ok(html.includes('placeholder="Search practice areas"'));
  // The chosen area opens its specializations, ticked as saved; the other
  // area's are not drawn.
  assert.ok(html.includes("Synthetic custody"));
  assert.equal(html.includes("Synthetic eviction"), false);
  assert.ok(html.includes("Test configuration"));
  assert.doesNotMatch(html, /<form|type="submit"|>Add |>Save</);
  const code = codeOf(read("app/attorney/practice-areas/area-selector.tsx"));
  assert.ok(
    code.includes("await startRequests(INITIAL_PRACTICE_AREA_STATE, form)"),
  );
  assert.ok(
    code.includes("await withdrawRequest(INITIAL_PRACTICE_AREA_STATE, form);"),
  );
  assert.ok(
    code.includes("await saveRequest(INITIAL_PRACTICE_AREA_STATE, form)"),
  );
  // The draft's saved statement, answers and acknowledgments go with a
  // specialization's save unchanged.
  assert.ok(code.includes('form.set("statement", draft.statement ?? "");'));
  assert.ok(code.includes('form.set(`ack.${key}`, "yes");'));
  // The application's section uses it and draws what configuration asks
  // under each area; the old Verification & documents section is gone.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(page.includes("<PracticeAreaSelector"));
  assert.ok(page.includes("<DraftRequirements"));
  assert.doesNotMatch(page, /VerificationSection|current === "verification"/);
});

// ---------------------------------------------------------------------------
// The profile studio
// ---------------------------------------------------------------------------

const STUDIO_FACTS = Object.freeze({
  attorneyId: ID(3),
  jurisdiction: "Synthetic State A",
  profileHref: null,
  practiceAreas: ["Synthetic Family"],
  availableNow: false,
  scheduledAvailability: false,
  details: null,
  photoUrl: null,
  listed: false,
  managed: [],
  focus: [
    {
      practiceArea: "Synthetic Family",
      specializations: ["Synthetic custody"],
    },
  ],
});

test("P18A-11. the profile studio: Basics, Practice and Photo; one primary action (the section's Continue in the application, one Save changes on the Public profile); the canonical card and profile previewed from the form's values; a chosen photo drawn privately on a canvas; said once that it isn't shown to clients", async () => {
  const { ProfileStudio } = await load(
    "app/attorney/professional/profile-studio.tsx",
    { "./actions.ts": PROFESSIONAL_ACTIONS },
  );
  const props = {
    facts: STUDIO_FACTS,
    displayName: "Synthetic Attorney",
    yearsExperience: "7",
    headline: "Synthetic headline",
    bio: "Synthetic biography",
    detailsEditable: true,
    photo: {
      status: "ready",
      photo: null,
      configuration: {
        outcome: "selected",
        acknowledgmentText: "[final text pending counsel]",
        reviewRequired: true,
      },
    },
    practiceHref: "/attorney/practice-areas",
    testEnvironment: false,
  };
  const application = renderToStaticMarkup(
    createElement(ProfileStudio, {
      ...props,
      mode: "application",
      nameEditable: false,
      personalHref: "/attorney/professional?section=personal",
    }),
  );
  for (const tab of ["Basics", "Practice", "Photo"]) {
    assert.ok(application.includes(`>${tab}<`), tab);
  }
  for (const preview of ["Full profile", "Homepage card", "Directory card"]) {
    assert.ok(application.includes(preview), preview);
  }
  assert.equal(application.includes("Save changes"), false);
  assert.equal(application.match(/Not shown to clients yet/g)?.length, 1);
  assert.doesNotMatch(
    application,
    /rosuno\.com|w-purl|Listed in|No availability shown/,
  );
  assert.ok(application.includes("Synthetic headline"));
  const publicPage = renderToStaticMarkup(
    createElement(ProfileStudio, {
      ...props,
      mode: "public",
      nameEditable: true,
      personalHref: null,
    }),
  );
  assert.equal(publicPage.match(/Save changes/g)?.length, 1);
  assert.ok(publicPage.includes('id="studio-name"'));
  const code = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(code.includes("const decoded = await createImageBitmap(chosen);"));
  assert.ok(code.includes("context.drawImage("));
  assert.ok(code.includes("<canvas\n"));
  assert.doesNotMatch(
    code,
    /createObjectURL|FileReader|data:image|blob:|<img\b|style=\{/,
  );
  // The upload goes on save, after the details, through the existing action.
  const save = code.indexOf("const save = async (): Promise<boolean> => {");
  assert.ok(
    code.indexOf("await saveDetails(", save) <
      code.indexOf("await uploadPhoto(", save),
  );
  // The card and profile accept the private canvas in place of the portrait.
  assert.ok(
    codeOf(read("src/presentation/attorney-card.tsx")).includes(
      "{chosen ?? (\n        <AttorneyPortrait name={entry.displayName} photoUrl={photoUrl} />\n      )}",
    ),
  );
  assert.ok(
    codeOf(read("src/presentation/attorney-profile.tsx")).includes(
      "{portrait ?? (\n              <AttorneyPortrait name={name} photoUrl={content.photoUrl} />\n            )}",
    ),
  );
});

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

test("P18A-12. the review: each section summarised with its state and Edit, the exact missing items before Submit, the draft or submitted wording, and a sent application lands in the applicant workspace", () => {
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  for (const text of [
    '"Add the name shown to clients"',
    '"Add at least one licence"',
    '"Choose at least one practice area"',
    "text: `Finish what Rosuno asks for ${draft.practiceArea} (${draft.jurisdiction})`,",
    'title="Before you submit"',
    '{ state: submitted ? "Sent" : "Complete", tone: "success" }',
    '{ state: "Recommended", tone: "neutral" }',
  ]) {
    assert.ok(page.includes(text), text);
  }
  assert.ok(
    page.includes(
      'missing.length > 0 ? (\n              <Alert tone="warning" title="Before you submit" role="status">',
    ),
  );
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  assert.ok(
    forms.includes(
      'if (state.status === "saved") {\n      router.push("/attorney/application");\n    }',
    ),
  );
});

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

test('P18A-13. staff: an "Approved — not listed" tab lists the approved profiles listed nowhere (the database\'s read), each with why; the Approve prompt and the empty status selector; a licence without an accepted status still waits on staff', async () => {
  const w = createWorld();
  const profileOf = (attorney) =>
    w.attorney_profiles.find((p) => p.id === attorney.attorneyId);
  const live = addAttorney(w, 10, "approved", {
    display_name: "Synthetic Live",
  });
  profileOf(live).listed = true;
  addAttorney(w, 11, "approved", { display_name: "Synthetic Idle" });
  const paused = addAttorney(w, 12, "approved", {
    display_name: "Synthetic Paused",
  });
  profileOf(paused).listing_state = "paused";
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const view = await resolveStaffQueue(
    staffSources(w, reviewer.authId),
    undefined,
    "unlisted",
  );
  assert.equal(view.status, "ready");
  assert.equal(view.tab, "unlisted");
  assert.deepEqual(
    view.entries.map((entry) => [entry.name, entry.notListed]).sort(),
    [
      ["Synthetic Idle", "not-live"],
      ["Synthetic Paused", "paused"],
    ],
  );
  assert.equal(view.counts.unlisted, 2);
  assert.equal(view.counts.approved, 3);
  const page = codeOf(read("app/staff/verification/page.tsx"));
  assert.ok(
    page.includes('{ label: "Not live yet", tone: "neutral" as const }'),
  );
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(record.includes("record the licence check"));
  assert.ok(record.includes("notice={approvalNotice}"));
  assert.ok(
    record.includes('label: "Attorney has gone live (their own choice)",'),
  );
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(
    forms.includes(
      '<option value="" disabled>\n          Choose the resulting status\n        </option>',
    ),
  );
  assert.ok(forms.includes('value={chosen === NO_STATUS ? "" : chosen}'));
});

// ---------------------------------------------------------------------------
// The migrations
// ---------------------------------------------------------------------------

test("P18A-14. the go-live migration: listing and requests only while live (five replaced functions, each with its marked line), Go live at aal2 only when ready, audited, the backfill of the attorneys listed then, and no API privilege on the relation", () => {
  const sql = repo(
    "supabase/migrations/20261214010000_dev_001_marketplace_go_live.sql",
  );
  assert.ok(
    sql.split("\n", 3).join("\n").includes("owner decision register row 38"),
  );
  assert.equal(
    sql.match(/^\s*and public\.attorney_marketplace_live\(p\.id\);?$/gm).length,
    5,
  );
  assert.equal(
    sql.match(
      /-- DEV-001 release 6 \(pass 18a, owner decision register row 38\): /g,
    ).length,
    5,
  );
  assert.ok(
    sql.includes("v_profile := public.lock_current_attorney_profile(true);"),
  );
  assert.ok(sql.includes("'attorney_marketplace_listing_changed'"));
  assert.ok(
    sql.includes(
      "where public.discovery_attorney_listable(p.id, j.jurisdiction_id)\n);",
    ),
  );
  assert.ok(
    sql.includes(
      "revoke all on table public.attorney_marketplace_listings\n  from public, anon, authenticated, service_role;",
    ),
  );
  assert.ok(sql.includes("and r.rule_kind = 'recurring'"));
  assert.doesNotMatch(
    sql,
    /grant (?:select|insert|update|delete)[^;]*attorney_marketplace_listings/i,
  );
});

test("P18A-15. the in-place corrections of 20261213010000 (security review M1, L3 and the nits) and 20261213020000 (the active-option bound)", () => {
  const mfa = repo(
    "supabase/migrations/20261213010000_dev_001_attorney_mfa_activation.sql",
  );
  // M1: the database records the marker at an attorney's verified write.
  assert.ok(
    mfa.includes(
      "create or replace function public.lock_current_attorney_profile(for_change boolean)",
    ),
  );
  assert.ok(
    mfa.includes(
      "perform public.account_record_mfa_enrolment_of(v_user, false);",
    ),
  );
  assert.ok(mfa.includes("for no key update skip locked;"));
  // L3: the marker is written only under its recording flag.
  assert.ok(
    mfa.includes(
      "and coalesce(current_setting('rosuno.mfa_record', true), '') <> 'on' then",
    ),
  );
  assert.equal(
    mfa.match(
      /perform pg_catalog\.set_config\('rosuno\.mfa_record', 'on', true\);/g,
    ).length,
    2,
  );
  // The nits.
  assert.ok(
    mfa.includes("-- resource_abandon_upload (latest: 20261203020000)."),
  );
  assert.equal(
    mfa.match(/client Holds and Bookings only at aal2\./g).length,
    2,
  );
  const options = repo(
    "supabase/migrations/20261213020000_dev_001_credential_type_options.sql",
  );
  assert.ok(
    options.includes(
      "where o.option_kind = p_kind and o.retired_at is null) >= 50",
    ),
  );
  assert.ok(
    options.includes(
      "    return 'rate_limited';\n  end if;\n  v_retired_at := case",
    ),
  );
});

test("P18A-16. the application's half of M1, L1 and L2: every verified factor counts (fail closed, as the database counts); a verified attorney gate pass asks the database to record the enrolment while the marker reads absent; the schedule's scope is opt-in", async () => {
  const { createSessionAssuranceSource } =
    await import("../src/infrastructure/identity/authenticator-provider.ts");
  const client = (factors) => ({
    auth: {
      getSession: async () => ({
        data: { session: { access_token: JWT } },
        error: null,
      }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1", nextLevel: "aal2" },
          error: null,
        }),
        listFactors: async () => ({ data: factors, error: null }),
      },
    },
  });
  const read = (factors) =>
    createSessionAssuranceSource(
      async () => client(factors),
      200,
    ).currentAssurance();
  assert.deepEqual(
    await read({
      all: [{ id: ID(1), factor_type: "webauthn", status: "verified" }],
      totp: [],
      phone: [],
    }),
    { kind: "assurance", currentLevel: "aal1", verifiedTotpFactors: 1 },
  );
  assert.deepEqual(
    await read({
      all: [{ id: ID(1), factor_type: "totp", status: "unverified" }],
      totp: [],
      phone: [],
    }),
    { kind: "assurance", currentLevel: "aal1", verifiedTotpFactors: 0 },
  );
  assert.deepEqual(
    await read({
      all: [],
      totp: [{ id: ID(1), factor_type: "totp", status: "verified" }],
      phone: [],
    }),
    { kind: "unreadable" },
  );
  const assurance = codeOf(read_("src/application/session-assurance.ts"));
  assert.ok(
    assurance.includes(
      'if (kind === "attorney" && (await neverEnrolled(read))) {\n          await recordEnrolmentOf(sources);\n        }\n        return PASS;',
    ),
  );
  assert.ok(
    codeOf(
      read_("src/infrastructure/identity/authenticator-provider.ts"),
    ).includes(
      // DEV-001 (release 6 pass 18d): the reset cutoff port follows the
      // enrolment recorder; both stay in the frozen trusted sources.
      // DEV-001 (release 6 pass 18g) re-pin: then the pending replacement
      // link's port, the same frozen trusted sources // DEV-001
      "  enrolment: createEnrolmentRecorder(),\n\n\n\n  resetCutoff: createResetCutoffReader(),\n\n\n\n  replacement: REPLACEMENT_PORT,\n});",
    ),
  );
  const schedule = flat(read_("app/attorney/schedule/actions.ts"));
  assert.ok(
    schedule.includes("scope: typeof SINGLE_FACTOR_SCOPE | null = null,"),
  );
});

function read_(path) {
  return read(path);
}
