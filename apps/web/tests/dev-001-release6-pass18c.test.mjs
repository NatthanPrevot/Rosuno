// DEV-001 release 6, pass 18c (the owner's direction of 2026-12-05:
// DEC-20261205-REFERENCE-CATALOGS and owner decision #40,
// DEC-20261205-AUTHENTICATOR-RESET).
//
// Fixture-only checks (synthetic data) of:
// - the reference catalogs' strict readers (a jurisdiction's overview and
//   readiness, the practice-area library, a jurisdiction's management
//   document, the dependency summary) and the lists' strict filters;
// - the catalog use cases: who is admitted, what is read, and that every
//   command checks its form first, then the caller's capability, then sends
//   exactly one write and reads its answer against that function's outcomes;
// - the staff-assisted authenticator reset: its form's required fields and
//   confirmation, its capability, and the attorney's "Set up your new
//   authenticator" notice (read strictly, never a gate);
// - the adapters' staff function calls (named arguments only, no actor);
// - the pages' sources: no inline style, no "turn off" wording, plain
//   sections, and the 50 states and DC added by the migration, not a button.
// The database rules are proven on a disposable database by
// tests/dev-001-release6-pass18c-db-proof.mjs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  authenticatorResetHeld,
  CORE_POLICY_COUNT,
  deleteJurisdiction,
  deletePracticeArea,
  DELETE_AREA_OUTCOMES,
  DELETE_JURISDICTION_OUTCOMES,
  directoryFilterOf,
  filterDirectory,
  filterLibrary,
  libraryFilterOf,
  readAttorneyAuthenticator,
  readinessOf,
  readLibraryArea,
  readManagement,
  readOverview,
  readReference,
  renamePracticeArea,
  renameSubcategory,
  RESET_AUTHENTICATOR_OUTCOMES,
  resetAttorneyAuthenticator,
  resolveAttorneyAuthenticator,
  resolveJurisdictionDirectory,
  resolveJurisdictionManagement,
  resolvePracticeArea,
  resolvePracticeAreaLibrary,
} from "../src/application/staff-catalogs.ts";
import { resetNoticeOf } from "../src/application/authenticator-reset-notice.ts";
import {
  createCatalogReads,
  createCatalogWrites,
  STAFF_CATALOG_SOURCES,
} from "../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { createResetNoticeSource } from "../src/infrastructure/identity/authenticator-reset-notice-adapter.ts";
import {
  policyOutcomeLabel,
  relationWords,
} from "../src/presentation/catalog-labels.ts";
import { outcomeMessage } from "../src/presentation/staff-configuration-labels.ts";
import { US_STATES_AND_DC } from "../src/presentation/code-labels.ts";
import {
  addStaff,
  configurationSources,
  createWorld,
  form,
  grant,
} from "./configuration-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const repositoryRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const readRepository = (path) =>
  readFileSync(new URL(path, repositoryRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-05T10:00:00.000000+00:00";

const overviewRow = (overrides = {}) => ({
  jurisdiction_id: ID(1),
  code: "US-CA",
  name: "California",
  region_type: "state",
  lifecycle_state: "unsupported",
  updated_at: AT,
  licensed_attorneys: 0,
  approved_attorneys: 0,
  listed: false,
  required_gates: 0,
  passed_gates: 0,
  authorization_active: false,
  core_policies_selected: 0,
  regulatory_modes: 0,
  ...overrides,
});

const libraryRow = (overrides = {}) => ({
  practice_area_id: ID(2),
  code: "family_law",
  name: "Family law",
  active: true,
  subcategories: 0,
  active_subcategories: 0,
  attorneys_authorised: 0,
  jurisdictions_authorised: 0,
  open_requests: 0,
  has_presentation: false,
  referenced: false,
  ...overrides,
});

const policy = (type_code, scope, overrides = {}) => ({
  type_code,
  scope,
  outcome: "no_applicable_policy",
  readable: true,
  version_id: null,
  version_label: null,
  status: null,
  development_only: null,
  effective_from: null,
  parameters: null,
  ...overrides,
});

const managementDocument = (overrides = {}) => ({
  jurisdiction: {
    id: ID(1),
    code: "US-CA",
    name: "California",
    region_type: "state",
    lifecycle_state: "unsupported",
    updated_at: AT,
  },
  overview: overviewRow(),
  capabilities: {
    manage_jurisdiction_configuration: true,
    manage_policy_configuration: false,
    authorize_jurisdiction_launch: false,
  },
  regulatory_modes: [],
  policies: [policy("eligibility", "jurisdiction"), policy("fee", "platform")],
  practice_areas: [],
  ...overrides,
});

const authenticatorDocument = (overrides = {}) => ({
  attorney_id: ID(3),
  display_name: "Synthetic Attorney",
  profile_state: "approved",
  account_state: "active",
  has_verified_factor: true,
  factor_count: 1,
  enrolment_recorded: true,
  is_self: false,
  is_staff: false,
  resets: [],
  // DEV-001 (release 6 pass 18d; owner decision #52): the reset page's read
  // lists the recorded identity checks and the alternative path's state in
  // place of the method list.
  checks: [
    {
      check_id: ID(4),
      kind: "bar_record_phone_callback",
      outcome: "succeeded",
      performed_at: AT,
      recorded_at: AT,
      source: "Synthetic state bar record",
      contact: "+1 555 0100",
      by_you: true,
      used: false,
      // DEV-001 (release 6 pass 18g; owner decision #54): where the contact
      // came from // DEV-001
      source_type: "bar_record",
    },
  ],
  alternative_available: false,
  // DEV-001 (release 6 pass 18g; owner decisions #54 and #55): the account's
  // own contact details, the open email check and the latest replacement
  // link // DEV-001
  account_email: "attorney@example.test",
  account_phone: null,
  email_challenge: null,
  replacement: null,
  // DEV-001 release 6 staging fixes (D5, r6fix-2): the current email, a
  // field of its own (display only).
  account_current_email: "attorney-now@example.test",
  ...overrides,
});

// --- Readers ---------------------------------------------------------------

test("P18C-1. a jurisdiction's overview is read strictly, and its readiness only from the database's own facts", () => {
  const row = readOverview(overviewRow());
  assert.ok(row !== null && Object.isFrozen(row));
  assert.equal(readinessOf(row), "not_started");
  for (const bad of [
    { extra: 1 },
    { jurisdiction_id: "x" },
    { lifecycle_state: "open" },
    { approved_attorneys: 1 },
    { passed_gates: 1 },
    { core_policies_selected: CORE_POLICY_COUNT + 1 },
    { licensed_attorneys: -1 },
    { listed: "no" },
    { updated_at: "yesterday" },
  ]) {
    assert.equal(readOverview(overviewRow(bad)), null, JSON.stringify(bad));
  }
  const { code: _dropped, ...missing } = overviewRow();
  assert.equal(readOverview(missing), null);
  const state = (overrides) =>
    readinessOf(readOverview(overviewRow(overrides)));
  assert.equal(state({ lifecycle_state: "live" }), "live");
  assert.equal(
    state({
      required_gates: 2,
      passed_gates: 2,
      core_policies_selected: CORE_POLICY_COUNT,
    }),
    "ready",
  );
  // No gate defined is never "ready", whatever is selected.
  assert.equal(
    state({ core_policies_selected: CORE_POLICY_COUNT }),
    "in_progress",
  );
  assert.equal(
    state({ required_gates: 2, passed_gates: 1, core_policies_selected: 6 }),
    "in_progress",
  );
  assert.equal(state({ regulatory_modes: 1 }), "in_progress");
  assert.equal(state({ authorization_active: true }), "in_progress");
});

test("P18C-2. a library area, an area's reference and the management document are read strictly", () => {
  assert.ok(readLibraryArea(libraryRow()) !== null);
  for (const bad of [
    { active_subcategories: 1 },
    { subcategories: 1 },
    { has_presentation: true },
    { name: "" },
    { name: "x".repeat(121) },
    { open_requests: 1.5 },
  ]) {
    assert.equal(readLibraryArea(libraryRow(bad)), null, JSON.stringify(bad));
  }
  assert.ok(
    readLibraryArea(
      libraryRow({
        subcategories: 1,
        active_subcategories: 1,
        referenced: true,
      }),
    ) !== null,
  );
  assert.deepEqual(
    readReference({ relation_name: "licenses", via: null, reference_count: 2 }),
    { relation: "licenses", via: null, count: 2 },
  );
  for (const bad of [
    { relation_name: "licenses", via: null, reference_count: 0 },
    { relation_name: "Licenses", via: null, reference_count: 1 },
    { relation_name: "licenses", via: "other", reference_count: 1 },
  ]) {
    assert.equal(readReference(bad), null);
  }
  const management = readManagement(managementDocument(), ID(1));
  assert.ok(management !== null);
  assert.deepEqual(management.capabilities, {
    configure: true,
    policies: false,
    launch: false,
  });
  assert.equal(management.policies.length, 2);
  // Another jurisdiction's document, values without a readable version, and
  // a version without its label are each unreadable.
  assert.equal(readManagement(managementDocument(), ID(9)), null);
  assert.equal(
    readManagement(
      managementDocument({
        policies: [
          policy("fee", "platform", { readable: false, parameters: {} }),
        ],
      }),
      ID(1),
    ),
    null,
  );
  assert.equal(
    readManagement(
      managementDocument({
        policies: [policy("fee", "platform", { version_id: ID(7) })],
      }),
      ID(1),
    ),
    null,
  );
  assert.equal(
    readManagement(
      managementDocument({ policies: [policy("payments", "platform")] }),
      ID(1),
    ),
    null,
  );
  // A policy with no approved version is "Not decided"; a development test
  // version is marked as such.
  assert.equal(policyOutcomeLabel(management.policies[0]).label, "Not decided");
  assert.equal(
    policyOutcomeLabel({
      ...management.policies[0],
      outcome: "selected",
      developmentOnly: true,
    }).label,
    // DEV-001 release 6 (pass 18e): owner decision #53's wording; as strict.
    "Development test policy — not a regulatory requirement",
  );
  assert.equal(
    relationWords("licenses", "subcategory"),
    "Attorney licences (through a specialization)",
  );
});

test("P18C-3. the reset page's facts are read strictly for the attorney named", () => {
  const facts = readAttorneyAuthenticator(authenticatorDocument(), ID(3));
  assert.ok(facts !== null);
  // DEV-001 (release 6 pass 18d): the checks in place of the methods.
  assert.deepEqual(facts.checks, [
    {
      id: ID(4),
      kind: "bar_record_phone_callback",
      outcome: "succeeded",
      performedAt: AT,
      recordedAt: AT,
      source: "Synthetic state bar record",
      contact: "+1 555 0100",
      byYou: true,
      used: false,
      sourceType: "bar_record",
    },
  ]);
  assert.equal(facts.alternativeAvailable, false);
  // DEV-001 (release 6 pass 18g) // DEV-001
  assert.equal(facts.accountEmail, "attorney@example.test");
  assert.equal(facts.accountCurrentEmail, "attorney-now@example.test");
  assert.equal(
    readAttorneyAuthenticator(
      authenticatorDocument({ account_current_email: null }),
      ID(3),
    )?.accountCurrentEmail,
    null,
  );
  assert.equal(facts.accountPhone, null);
  assert.equal(facts.emailChallenge, null);
  assert.equal(facts.replacement, null);
  assert.equal(readAttorneyAuthenticator(authenticatorDocument(), ID(9)), null);
  assert.ok(
    readAttorneyAuthenticator(
      authenticatorDocument({ has_verified_factor: null, factor_count: null }),
      ID(3),
    ) !== null,
  );
  for (const bad of [
    { factor_count: -1 },
    { is_self: "no" },
    // DEV-001 release 6 staging fixes (D5): the current email is text.
    { account_current_email: 7 },
    { account_current_email: "" },
    { account_current_email: undefined },
    // DEV-001 (release 6 pass 18d): a malformed check, an unknown kind, an
    // unknown outcome, notes read back, or an alternative path offered.
    { checks: [{ ...authenticatorDocument().checks[0], check_id: "x" }] },
    { checks: [{ ...authenticatorDocument().checks[0], kind: "sms_code" }] },
    { checks: [{ ...authenticatorDocument().checks[0], outcome: "maybe" }] },
    { checks: [{ ...authenticatorDocument().checks[0], notes: "n" }] },
    { alternative_available: true },
    { methods: [] },
    // DEV-001 (release 6 pass 18g): an unknown source type, an email check
    // with none, a malformed email check or replacement, an exhausted email
    // check, or a missing contact field // DEV-001
    {
      checks: [
        { ...authenticatorDocument().checks[0], source_type: "phone_book" },
      ],
    },
    {
      checks: [
        {
          ...authenticatorDocument().checks[0],
          kind: "email_code",
          source_type: null,
        },
      ],
    },
    { email_challenge: { challenge_id: ID(6) } },
    {
      email_challenge: {
        challenge_id: ID(6),
        destination_kind: "account_email",
        destination: "attorney@example.test",
        sent: true,
        expires_at: AT,
        attempts: 5,
        by_you: true,
      },
    },
    {
      replacement: {
        reset_id: ID(5),
        state: "completed",
        expires_at: AT,
        completed_at: null,
      },
    },
    { account_phone: 5 },
    // DEV-001 (release 6 pass 18g; owner decision #55) re-pin: a reset that
    // re-issues an unredeemed replacement link removes no factor, so zero is
    // now a valid count; a negative or fractional count is still refused
    // // DEV-001
    {
      resets: [
        {
          reset_id: ID(5),
          at: AT,
          method: "Call",
          by_you: false,
          factors_removed: -1,
        },
      ],
    },
    {
      resets: [
        {
          reset_id: ID(5),
          at: AT,
          method: "Call",
          by_you: false,
          factors_removed: 0.5,
        },
      ],
    },
  ]) {
    assert.equal(
      readAttorneyAuthenticator(authenticatorDocument(bad), ID(3)),
      null,
      JSON.stringify(bad),
    );
  }
});

test("P18C-4. the lists' filters read one known value each; an unknown value filters nothing", () => {
  assert.deepEqual(directoryFilterOf({}), {
    q: "",
    status: "",
    readiness: "",
  });
  assert.deepEqual(
    directoryFilterOf({ q: "  cal ", status: "staged", readiness: "ready" }),
    { q: "cal", status: "staged", readiness: "ready" },
  );
  assert.deepEqual(
    directoryFilterOf({
      q: ["a", "b"],
      status: "open",
      readiness: "done",
    }),
    { q: "", status: "", readiness: "" },
  );
  assert.equal(directoryFilterOf({ q: "x".repeat(81) }).q, "");
  const rows = [
    readOverview(overviewRow()),
    readOverview(
      overviewRow({
        jurisdiction_id: ID(2),
        code: "US-NY",
        name: "New York",
        lifecycle_state: "live",
      }),
    ),
  ];
  assert.deepEqual(
    filterDirectory(rows, directoryFilterOf({ q: "us-ny" })).map((r) => r.id),
    [ID(2)],
  );
  assert.deepEqual(
    filterDirectory(rows, directoryFilterOf({ readiness: "not_started" })).map(
      (r) => r.id,
    ),
    [ID(1)],
  );
  assert.deepEqual(libraryFilterOf({ status: "retired" }), {
    q: "",
    status: "",
  });
  const areas = [
    readLibraryArea(libraryRow()),
    readLibraryArea(
      libraryRow({
        practice_area_id: ID(3),
        code: "tax",
        name: "Tax",
        active: false,
      }),
    ),
  ];
  assert.deepEqual(
    filterLibrary(areas, libraryFilterOf({ status: "inactive" })).map(
      (a) => a.id,
    ),
    [ID(3)],
  );
  assert.deepEqual(
    filterLibrary(areas, libraryFilterOf({ q: "FAMILY" })).map((a) => a.id),
    [ID(2)],
  );
});

// --- Use cases -------------------------------------------------------------

function catalogWorld() {
  const w = createWorld();
  const admin = addStaff(w, 1);
  grant(w, admin.userId, "manage_jurisdiction_configuration");
  grant(w, admin.userId, "reset_attorney_authenticator");
  const plain = addStaff(w, 2);
  const launcher = addStaff(w, 3);
  grant(w, launcher.userId, "authorize_jurisdiction_launch", {
    jurisdiction_id: ID(1),
  });
  return { w, admin, plain, launcher };
}

function recordingSources(w, who, answers = {}) {
  const calls = [];
  const reads = {
    overview: async () => ({ kind: "rows", rows: [overviewRow()] }),
    management: async (id) => {
      calls.push(["management", id]);
      return { kind: "document", value: managementDocument() };
    },
    library: async () => ({ kind: "rows", rows: [libraryRow()] }),
    areaJurisdictions: async (id) => {
      calls.push(["areaJurisdictions", id]);
      return { kind: "rows", rows: [] };
    },
    references: async (kind, id) => {
      calls.push(["references", kind, id]);
      return { kind: "rows", rows: [] };
    },
    attorneyAuthenticator: async (id) => {
      calls.push(["attorneyAuthenticator", id]);
      return { kind: "document", value: authenticatorDocument() };
    },
    ...answers.reads,
  };
  const answer =
    (name, outcome, value = null) =>
    async (...args) => {
      calls.push([name, ...args]);
      return { kind: "answer", outcome, value };
    };
  const writes = {
    renamePracticeArea: answer("renamePracticeArea", "applied"),
    renameSubcategory: answer("renameSubcategory", "applied"),
    deletePracticeArea: answer("deletePracticeArea", "referenced"),
    deleteJurisdiction: answer("deleteJurisdiction", "applied"),
    resetAuthenticator: answer("resetAuthenticator", "created", ID(8)),
    ...answers.writes,
  };
  // DEV-001 (release 6 pass 18g; owner decisions #54 and #55): the
  // recovery emails' delivery, recorded like the calls // DEV-001
  const delivery =
    answers.delivery === null
      ? undefined
      : async () => ({
          sendEmailCode: async (id) => {
            calls.push(["sendEmailCode", id]);
            return answers.delivery?.sendEmailCode ?? "sent";
          },
          sendReplacementLink: async (id) => {
            calls.push(["sendReplacementLink", id]);
            return answers.delivery?.sendReplacementLink ?? "sent";
          },
        });
  return {
    calls,
    sources: {
      staff: configurationSources(w, who.authId),
      reads: async () => reads,
      writes: async () => writes,
      ...(delivery === undefined ? {} : { delivery }),
    },
  };
}

test("P18C-5. the directory admits any jurisdiction capability holder; the library, an area and the reset page only their own capability", async () => {
  const { w, admin, plain, launcher } = catalogWorld();
  const directory = await resolveJurisdictionDirectory(
    recordingSources(w, launcher).sources,
  );
  assert.equal(directory.status, "ready");
  assert.equal(directory.rows.length, 1);
  assert.equal(
    (await resolveJurisdictionDirectory(recordingSources(w, plain).sources))
      .status,
    "denied",
  );
  for (const who of [plain, launcher]) {
    const { sources, calls } = recordingSources(w, who);
    assert.equal((await resolvePracticeAreaLibrary(sources)).status, "denied");
    assert.equal((await resolvePracticeArea(sources, ID(2))).status, "denied");
    assert.equal(
      (await resolveAttorneyAuthenticator(sources, ID(3))).status,
      "denied",
    );
    assert.equal(await authenticatorResetHeld(sources), false);
    assert.deepEqual(calls, []);
  }
  const { sources, calls } = recordingSources(w, admin);
  assert.equal((await resolvePracticeAreaLibrary(sources)).status, "ready");
  const area = await resolvePracticeArea(sources, ID(2));
  assert.equal(area.status, "ready");
  assert.equal(area.area.name, "Family law");
  assert.equal((await resolvePracticeArea(sources, ID(9))).status, "denied");
  assert.equal((await resolvePracticeArea(sources, "x")).status, "denied");
  const reset = await resolveAttorneyAuthenticator(sources, ID(3));
  assert.equal(reset.status, "ready");
  assert.equal(await authenticatorResetHeld(sources), true);
  const management = await resolveJurisdictionManagement(sources, ID(1));
  assert.equal(management.status, "ready");
  assert.deepEqual(management.references, []);
  assert.deepEqual(calls, [
    ["areaJurisdictions", ID(2)],
    ["references", "practice_area", ID(2)],
    ["attorneyAuthenticator", ID(3)],
    ["management", ID(1)],
    ["references", "jurisdiction", ID(1)],
  ]);
  // Nothing for the caller is a refusal; an unreadable answer unavailable.
  const none = recordingSources(w, admin, {
    reads: {
      management: async () => ({ kind: "document", value: null }),
      attorneyAuthenticator: async () => ({ kind: "unreadable" }),
      library: async () => ({ kind: "rows", rows: [libraryRow({ extra: 1 })] }),
    },
  });
  assert.equal(
    (await resolveJurisdictionManagement(none.sources, ID(1))).status,
    "denied",
  );
  assert.equal(
    (await resolveAttorneyAuthenticator(none.sources, ID(3))).status,
    "unavailable",
  );
  assert.equal(
    (await resolvePracticeAreaLibrary(none.sources)).status,
    "unavailable",
  );
});

test("P18C-6. each catalog command checks its form, then the capability, then sends exactly one write and reads its own outcomes", async () => {
  const { w, admin, plain } = catalogWorld();
  {
    const { sources, calls } = recordingSources(w, admin);
    assert.equal(
      (
        await renamePracticeArea(
          sources,
          form({ practice_area: ID(2), name: "  Family law  " }),
        )
      ).status,
      "recorded",
    );
    assert.equal(
      (
        await renameSubcategory(
          sources,
          form({
            subcategory: ID(5),
            expected_updated_at: AT,
            name: "Custody",
          }),
        )
      ).status,
      "recorded",
    );
    const refused = await deletePracticeArea(
      sources,
      form({ practice_area: ID(2), confirm: "delete" }),
    );
    assert.equal(refused.status, "refused");
    assert.equal(refused.reason, "referenced");
    assert.equal(
      (
        await deleteJurisdiction(
          sources,
          form({ jurisdiction: ID(1), confirm: "delete" }),
        )
      ).status,
      "recorded",
    );
    assert.deepEqual(calls, [
      ["renamePracticeArea", ID(2), "Family law"],
      ["renameSubcategory", ID(5), AT, "Custody"],
      ["deletePracticeArea", ID(2)],
      ["deleteJurisdiction", ID(1)],
    ]);
  }
  {
    // A form that fails its own checks sends nothing, whoever asks.
    const { sources, calls } = recordingSources(w, admin);
    assert.equal(
      (
        await renamePracticeArea(
          sources,
          form({ practice_area: ID(2), name: "" }),
        )
      ).status,
      "invalid",
    );
    assert.equal(
      (
        await renamePracticeArea(
          sources,
          form({ practice_area: ID(2), name: "x".repeat(121) }),
        )
      ).status,
      "invalid",
    );
    assert.equal(
      (await deletePracticeArea(sources, form({ practice_area: ID(2) })))
        .status,
      "invalid",
    );
    assert.equal(
      (
        await deleteJurisdiction(
          sources,
          form({ jurisdiction: ID(1), confirm: "yes" }),
        )
      ).status,
      "invalid",
    );
    assert.equal(
      (
        await renameSubcategory(
          sources,
          form({ subcategory: ID(5), name: "A" }),
        )
      ).status,
      "unavailable",
    );
    assert.equal((await deletePracticeArea(sources, {})).status, "unavailable");
    assert.deepEqual(calls, []);
  }
  {
    const { sources, calls } = recordingSources(w, plain);
    assert.equal(
      (
        await deletePracticeArea(
          sources,
          form({ practice_area: ID(2), confirm: "delete" }),
        )
      ).status,
      "denied",
    );
    assert.deepEqual(calls, []);
  }
  {
    // An outcome outside the function's own list is unknown.
    const { sources } = recordingSources(w, admin, {
      writes: {
        deletePracticeArea: async () => ({
          kind: "answer",
          outcome: "not_supported_state",
          value: null,
        }),
      },
    });
    assert.equal(
      (
        await deletePracticeArea(
          sources,
          form({ practice_area: ID(2), confirm: "delete" }),
        )
      ).status,
      "unconfirmed",
    );
  }
  assert.ok(DELETE_JURISDICTION_OUTCOMES.includes("not_supported_state"));
  assert.equal(DELETE_AREA_OUTCOMES.includes("not_supported_state"), false);
});

// DEV-001 (release 6 pass 18d; owner decision #52): the reset names the
// succeeded phone call-back and email confirmation in place of one method
// and its notes; the checks' own form is proven in pass 18d's tests.
test("P18C-7. the reset needs both identity checks, the policy reference, a reason and the confirmation, and only its own capability", async () => {
  const { w, admin, plain } = catalogWorld();
  const complete = {
    attorney: ID(3),
    phone_check: ID(4),
    email_check: ID(6),
    policy_reference: "Synthetic policy §2",
    reason: "Lost phone",
    confirm: "reset",
  };
  {
    const { sources, calls } = recordingSources(w, admin);
    const state = await resetAttorneyAuthenticator(sources, form(complete));
    assert.equal(state.status, "recorded");
    // DEV-001 (release 6 pass 18g; owner decision #55) re-pin: the created
    // reset's replacement link is then emailed, once // DEV-001
    assert.deepEqual(calls, [
      [
        "resetAuthenticator",
        ID(3),
        ID(4),
        ID(6),
        "Synthetic policy §2",
        "Lost phone",
      ],
      ["sendReplacementLink", ID(8)],
    ]);
  }
  {
    // DEV-001 (release 6 pass 18g): without email delivery nothing is reset;
    // a link that could not be sent is its own refusal // DEV-001
    const unconfigured = recordingSources(w, admin, { delivery: null });
    const refused = await resetAttorneyAuthenticator(
      unconfigured.sources,
      form(complete),
    );
    assert.equal(refused.status, "refused");
    assert.equal(refused.reason, "email_not_configured");
    assert.deepEqual(unconfigured.calls, []);
    const undelivered = recordingSources(w, admin, {
      delivery: { sendReplacementLink: "not_delivered" },
    });
    const notSent = await resetAttorneyAuthenticator(
      undelivered.sources,
      form(complete),
    );
    assert.equal(notSent.status, "refused");
    assert.equal(notSent.reason, "replacement_not_delivered");
    assert.deepEqual(undelivered.calls.at(-1), ["sendReplacementLink", ID(8)]);
  }
  {
    const { sources, calls } = recordingSources(w, admin);
    const state = await resetAttorneyAuthenticator(
      sources,
      form({ attorney: ID(3) }),
    );
    assert.equal(state.status, "invalid");
    assert.deepEqual(Object.keys(state.fieldErrors).sort(), [
      "confirm",
      "email_check",
      "phone_check",
      "policy_reference",
      "reason",
    ]);
    for (const [field, value] of [
      ["confirm", "delete"],
      ["policy_reference", "   "],
      ["reason", "x".repeat(2001)],
      ["phone_check", "video"],
      ["email_check", ""],
    ]) {
      const other = await resetAttorneyAuthenticator(
        sources,
        form({ ...complete, [field]: value }),
      );
      assert.deepEqual(Object.keys(other.fieldErrors), [field], field);
    }
    assert.deepEqual(calls, []);
  }
  {
    // Holding the catalog grant is not the reset grant.
    const holder = addStaff(w, 4);
    grant(w, holder.userId, "manage_jurisdiction_configuration");
    for (const who of [plain, holder]) {
      const { sources, calls } = recordingSources(w, who);
      assert.equal(
        (await resetAttorneyAuthenticator(sources, form(complete))).status,
        "denied",
      );
      assert.deepEqual(calls, []);
    }
  }
  // Each refusal the database gives has its own words, and none speaks of
  // turning two-step sign-in off.
  for (const outcome of RESET_AUTHENTICATOR_OUTCOMES.filter(
    (o) => !["created", "invalid", "denied", "not_found"].includes(o),
  )) {
    const { sources } = recordingSources(w, admin, {
      writes: {
        resetAuthenticator: async () => ({
          kind: "answer",
          outcome,
          value: null,
        }),
      },
    });
    const state = await resetAttorneyAuthenticator(sources, form(complete));
    assert.equal(state.status, "refused", outcome);
    const message = outcomeMessage(state);
    assert.match(message.body, /nothing was saved/i, outcome);
    assert.doesNotMatch(
      `${message.title} ${message.body}`,
      /turn(?:ed|s)? off|disabl|bypass/i,
      outcome,
    );
  }
});

test("P18C-8. the attorney's reset notice is a timestamp or nothing, and never throws", async () => {
  assert.equal(await resetNoticeOf(async () => AT), AT);
  for (const answer of [null, undefined, "", "soon", 1, { at: AT }]) {
    assert.equal(await resetNoticeOf(async () => answer), null);
  }
  assert.equal(
    await resetNoticeOf(async () => {
      throw new Error("synthetic");
    }),
    null,
  );
  const log = [];
  const source = createResetNoticeSource(
    async () => ({
      rpc: async (...args) => {
        log.push(args);
        return { data: AT, error: null };
      },
    }),
    50,
  );
  assert.equal(await source(), AT);
  assert.deepEqual(log, [["account_authenticator_reset_notice"]]);
  assert.equal(
    await createResetNoticeSource(
      async () => ({
        rpc: async () => ({ data: AT, error: { code: "42501" } }),
      }),
      50,
    )(),
    undefined,
  );
  assert.equal(
    await createResetNoticeSource(
      async () => ({ rpc: () => new Promise(() => {}) }),
      20,
    )(),
    undefined,
  );
  assert.equal(
    await createResetNoticeSource(async () => null, 20)(),
    undefined,
  );
});

test("P18C-9. the adapters call each staff function with its named arguments only, no actor", async () => {
  const log = [];
  const client = {
    rpc: async (name, args) => {
      log.push(args === undefined ? [name] : [name, args]);
      // DEV-001 (release 6 pass 18d): the checked reset.
      if (name === "staff_reset_attorney_authenticator_checked") {
        return {
          data: [{ outcome: "created", reset_id: ID(8) }],
          error: null,
          status: 200,
        };
      }
      if (name.startsWith("staff_delete") || name.startsWith("staff_rename")) {
        return { data: "applied", error: null, status: 200 };
      }
      if (name === "staff_jurisdiction_management") {
        return { data: { synthetic: true }, error: null, status: 200 };
      }
      if (name === "staff_attorney_authenticator") {
        return { data: null, error: null, status: 200 };
      }
      return { data: [], error: null, status: 200 };
    },
  };
  const reads = await createCatalogReads(async () => client, 50)();
  assert.ok(Object.isFrozen(reads));
  assert.deepEqual(await reads.overview(), { kind: "rows", rows: [] });
  assert.deepEqual(await reads.management(ID(1)), {
    kind: "document",
    value: { synthetic: true },
  });
  assert.deepEqual(await reads.library(), { kind: "rows", rows: [] });
  await reads.areaJurisdictions(ID(2));
  await reads.references("practice_area", ID(2));
  assert.deepEqual(await reads.attorneyAuthenticator(ID(3)), {
    kind: "document",
    value: null,
  });
  // A value that is not an id, or an unknown kind, sends nothing.
  assert.deepEqual(await reads.management("x"), { kind: "unreadable" });
  assert.deepEqual(await reads.references("attorney", ID(2)), {
    kind: "unreadable",
  });
  const writes = await createCatalogWrites(async () => client, 50)();
  assert.deepEqual(await writes.renamePracticeArea(ID(2), "Family law"), {
    kind: "answer",
    outcome: "applied",
    value: null,
  });
  await writes.renameSubcategory(ID(5), AT, "Custody");
  assert.deepEqual(await writes.renameSubcategory(ID(5), "x", "Custody"), {
    kind: "unreadable",
  });
  await writes.deletePracticeArea(ID(2));
  await writes.deleteJurisdiction(ID(1));
  assert.deepEqual(
    await writes.resetAuthenticator(ID(3), ID(4), ID(6), "Policy", "Reason"),
    { kind: "answer", outcome: "created", value: ID(8) },
  );
  assert.deepEqual(log, [
    ["staff_jurisdiction_overview"],
    ["staff_jurisdiction_management", { p_jurisdiction_id: ID(1) }],
    ["staff_practice_area_library"],
    ["staff_practice_area_jurisdictions", { p_practice_area_id: ID(2) }],
    ["staff_catalog_references", { p_kind: "practice_area", p_id: ID(2) }],
    ["staff_attorney_authenticator", { p_attorney_id: ID(3) }],
    [
      "staff_rename_practice_area",
      { p_practice_area_id: ID(2), p_name: "Family law" },
    ],
    [
      "staff_rename_practice_area_subcategory",
      {
        p_subcategory_id: ID(5),
        p_expected_updated_at: AT,
        p_name: "Custody",
      },
    ],
    ["staff_delete_practice_area", { p_practice_area_id: ID(2) }],
    ["staff_delete_jurisdiction", { p_jurisdiction_id: ID(1) }],
    [
      "staff_reset_attorney_authenticator_checked",
      {
        p_attorney_id: ID(3),
        p_phone_check_id: ID(4),
        p_email_check_id: ID(6),
        p_policy_reference: "Policy",
        p_reason: "Reason",
      },
    ],
  ]);
  for (const [, args] of log) {
    for (const key of Object.keys(args ?? {})) {
      assert.doesNotMatch(key, /actor|staff_user|auth_user|user_id/);
    }
  }
  // A slow call is unreadable; a missing client is null; the deployed
  // wiring, unconfigured, builds no client.
  const slow = await createCatalogReads(
    async () => ({ rpc: () => new Promise(() => {}) }),
    20,
  )();
  assert.deepEqual(await slow.library(), { kind: "unreadable" });
  assert.equal(await createCatalogWrites(async () => null, 20)(), null);
  assert.equal(await STAFF_CATALOG_SOURCES.reads(), null);
  assert.equal(await STAFF_CATALOG_SOURCES.writes(), null);
});

// --- Pages and records -----------------------------------------------------

const PASS_FILES = [
  "app/staff/catalogs.tsx",
  "app/staff/catalog-forms.tsx",
  "app/staff/catalog/page.tsx",
  "app/staff/catalog/[area]/page.tsx",
  "app/staff/jurisdictions/page.tsx",
  "app/staff/jurisdictions/[jurisdiction]/page.tsx",
  "app/staff/attorneys/[attorney]/authenticator/page.tsx",
  "app/account/security/page.tsx",
];

test("P18C-10. the pages use the shared parts: no inline style, no raw markup, and nothing that speaks of turning two-step sign-in off", () => {
  for (const file of PASS_FILES) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code.replace(/style="(?:datetime|day-time|date|month-time)"/g, ""),
      /\bstyle=|dangerouslySetInnerHTML|innerHTML|<img\b|process\.env|\.rpc\(/,
      file,
    );
    assert.doesNotMatch(
      code,
      /turn(?:ed|s)? off two-step|disable (?:two-step|mfa)|mfa bypass/i,
      file,
    );
  }
  const forms = codeOf(read("app/staff/catalog-forms.tsx"));
  // DEV-001 (release 6 pass 18d; owner decision #52): the two checks' fields
  // in place of the method and its notes.
  // DEV-001 (release 6 pass 18g; owner decision #54) re-pin: the phone
  // call-back's source type, bar record reference and number, and the email
  // code check's destination, bar email, challenge and code, in place of the
  // check kind and the free-text contact fields // DEV-001
  for (const field of [
    'name="phone_check"',
    'name="email_check"',
    'name="source_type"',
    'name="bar_record_reference"',
    'name="phone"',
    'name="destination_kind"',
    'name="bar_email"',
    'name="challenge"',
    'name="code"',
    'name="performed_at"',
    'name="outcome"',
    'name="notes"',
    'name="policy_reference"',
    'name="reason"',
    'name="confirm"',
    'value="reset"',
    'value="delete"',
  ]) {
    assert.ok(forms.includes(field), field);
  }
  assert.doesNotMatch(forms, /<button\b|<a\s/);
  const reset = codeOf(
    read("app/staff/attorneys/[attorney]/authenticator/page.tsx"),
  );
  assert.ok(reset.includes("It never turns two-step sign-in off."));
  // DEV-001 (release 6 pass 18d): the alternative path's reason in place of
  // the empty method list's.
  assert.ok(reset.includes("{ALTERNATIVE_RECOVERY_UNAVAILABLE}."));
  const security = codeOf(read("app/account/security/page.tsx"));
  assert.ok(
    security.includes('const RESET_TITLE = "Set up your new authenticator";'),
  );
  assert.ok(
    security.includes(
      'const resetAt =\n      view.kind === "attorney"\n        ? await resetNoticeOf(AUTHENTICATOR_RESET_NOTICE_SOURCE)\n        : null;',
    ) ||
      security.includes(
        'const resetAt = view.kind === "attorney" ? await resetNoticeOf(AUTHENTICATOR_RESET_NOTICE_SOURCE) : null;',
      ),
  );
  // A jurisdiction's page names every section the owner asked for.
  const parts = codeOf(read("app/staff/catalogs.tsx"));
  for (const section of [
    "Marketplace status",
    "Practice areas",
    "Attorney requirements",
    "Payment architecture and platform fees",
    "Cancellation and refunds",
    "Verification requirements",
    "Readiness checklist",
    "Related records and removal",
    "Availability by jurisdiction",
    "Specializations",
  ]) {
    assert.ok(parts.includes(`"${section}"`), section);
  }
  // The identity checks offered start empty: nothing is suggested.
  const options = codeOf(
    read("app/staff/jurisdictions/credential-options.tsx"),
  );
  assert.match(
    options,
    /identity_verification_method: Object\.freeze\(\[\]\),/,
  );
});

test("P18C-11. the reference catalog migration inserts only jurisdictions, practice areas and specializations, and no page offers to add the states", () => {
  // The rows themselves are pinned by P17C1-12 (51 rows, unsupported).
  const migration = readRepository(
    "supabase/migrations/20261216010000_dev_001_reference_catalogs.sql",
  ).replace(/^\s*--.*$/gm, "");
  assert.deepEqual(
    [...migration.matchAll(/insert into public\.(\w+)/gi)].map((m) => m[1]),
    ["jurisdictions", "practice_areas", "practice_area_subcategories"],
  );
  assert.equal(US_STATES_AND_DC.length, 51);
  for (const file of [
    "app/staff/actions.ts",
    "app/staff/jurisdictions/forms.tsx",
    "app/staff/marketplace.tsx",
    "app/staff/jurisdictions/page.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /AddAllUsStates|addAllUsStates|Add all/,
      file,
    );
  }
});

test("P18C-12. the reset's migration keeps the enrolment marker and the governance records name this pass", () => {
  const reset = readRepository(
    "supabase/migrations/20261216030000_dev_001_authenticator_reset.sql",
  ).replace(/^\s*--.*$/gm, "");
  assert.doesNotMatch(reset, /mfa_enrolled_at\s*=/i);
  assert.match(reset, /reset_attorney_authenticator/);
  const decisions = readRepository("governance/decision-log.json");
  assert.ok(decisions.includes("DEC-20261205-REFERENCE-CATALOGS"));
  assert.ok(decisions.includes("DEC-20261205-AUTHENTICATOR-RESET"));
  const register = readRepository(
    "governance/migrations/reviewed-migrations.json",
  );
  for (const name of [
    "20261216010000_dev_001_reference_catalogs",
    "20261216020000_dev_001_catalog_management",
    "20261216030000_dev_001_authenticator_reset",
  ]) {
    assert.ok(register.includes(name), name);
  }
});
