// P3-003 infrastructure and source contract tests (fixture-only).
//
// The two narrow P3-003 privileged read ports and the request-scoped read
// and write adapters (P3-904) run against recording stand-ins for the
// installed client: every query chain and write function call they build is
// captured and compared exactly, and nothing is sent anywhere.
// Synthetic project values only; no provider, network, credential, or
// database is contacted.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  DISCIPLINE_COLUMNS,
  EVALUATION_COLUMNS,
  EVIDENCE_COLUMNS,
  EVIDENCE_SUBJECT_COLUMNS,
  INSURANCE_COLUMNS,
  JURISDICTION_COLUMNS,
  LICENSE_COLUMNS,
  PRACTICE_AUTHORISATION_COLUMNS,
  PROFILE_COLUMNS,
} from "../src/application/professional-records.ts";
import { POLICY_VERSION_COLUMNS } from "../src/application/policy-selection.ts";
import {
  createAttorneyProfessionalProvisioning,
  createStaffVerificationProvisioning,
} from "../src/infrastructure/identity/registration-provisioning.ts";
import {
  ATTORNEY_PROFESSIONAL_SOURCES,
  createAttorneyProfessionalReads,
  createAttorneyProfessionalWrites,
  createBoundedProfessionalProvisioning,
} from "../src/infrastructure/professional/attorney-professional-adapter.ts";
import {
  createRequestAccountSource,
  writeAnswerOf,
} from "../src/infrastructure/professional/professional-request-client.ts";
import {
  createStaffReads,
  createStaffWrites,
  STAFF_VERIFICATION_SOURCES,
} from "../src/infrastructure/staff/staff-verification-adapter.ts";
import { withoutLoadingBoundaries } from "./loading-boundaries.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*\n/gm, "")
    .replace(/\s\/\/ .*$/gm, "");
const importsOf = (source) =>
  [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((m) => m[1]);
// DEV-001 release 6 (pass 17a): without the workspaces' loading boundaries,
// each checked against its one template (./loading-boundaries.mjs).
function filesIn(directory) {
  return withoutLoadingBoundaries(
    readdirSync(new URL(directory, appRoot), { recursive: true })
      .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
      .filter((file) => statSync(new URL(file, appRoot)).isFile())
      .sort(),
  );
}

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROJECT_REF = "syntheticprojectrefa";
const ENVIRONMENT = Object.freeze({
  NEXT_PUBLIC_SUPABASE_URL: `https://${PROJECT_REF}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic7f3a",
  ROSUNO_SUPABASE_ADMIN_KEY: "sb_secret_synthetic7f3a",
  ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: PROJECT_REF,
});

// A recording client: every builder call is captured in order, and the
// awaited query answers what the test configures.
function recordingClient(answer = () => ({ data: [], error: null })) {
  const log = [];
  const builderFor = (chain) => {
    const builder = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") {
            return (resolve, reject) =>
              Promise.resolve(answer(chain)).then(resolve, reject);
          }
          return (...args) => {
            chain.push([property, ...args]);
            return builder;
          };
        },
      },
    );
    return builder;
  };
  const client = {
    auth: {
      getUser: async () => ({
        data: {
          user: {
            id: ID(1),
            email_confirmed_at: "2026-10-01T00:00:00Z",
            email: "x@synthetic.invalid",
          },
        },
        error: null,
      }),
    },
    from(table) {
      const chain = [["from", table]];
      log.push(chain);
      return builderFor(chain);
    },
    rpc(name, args) {
      const chain = [["rpc", name, args]];
      log.push(chain);
      return builderFor(chain);
    },
  };
  return { client, log };
}

function factoryOf(client) {
  const made = [];
  return {
    made,
    create: (...args) => {
      made.push(args);
      return client;
    },
  };
}

test("M4-I1. both P3-003 privileged ports are built only for a verified project binding, as one cookie-free client each, and offer reads only", async () => {
  for (const factory of [
    createAttorneyProfessionalProvisioning,
    createStaffVerificationProvisioning,
  ]) {
    for (const broken of [
      { ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: undefined },
      { ROSUNO_SUPABASE_ADMIN_KEY: "sb_publishable_synthetic7f3a" },
      { NEXT_PUBLIC_SUPABASE_URL: "https://elsewhere.invalid" },
    ]) {
      const recorder = factoryOf(recordingClient().client);
      assert.equal(
        await factory({ ...ENVIRONMENT, ...broken }, recorder.create),
        null,
      );
      assert.deepEqual(recorder.made, []);
    }
    assert.equal(await factory(), null);
    const recorder = factoryOf(recordingClient().client);
    assert.ok(Object.isFrozen(await factory(ENVIRONMENT, recorder.create)));
    assert.deepEqual(recorder.made, [
      [
        ENVIRONMENT.NEXT_PUBLIC_SUPABASE_URL,
        ENVIRONMENT.ROSUNO_SUPABASE_ADMIN_KEY,
        {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        },
      ],
    ]);
  }
  const attorney = await createAttorneyProfessionalProvisioning(
    ENVIRONMENT,
    factoryOf(recordingClient().client).create,
  );
  assert.deepEqual(Object.keys(attorney), [
    "jurisdictions",
    "evidenceSubjectsOf",
    "evidenceFlagsOf",
    "evaluationsOf",
    "informationRequestsOf",
    // DEV-001 release 5: the applicant's own declined application (its
    // audit event, exact keys), a read like the requests above.
    "declinesOf",
  ]);
  const staff = await createStaffVerificationProvisioning(
    ENVIRONMENT,
    factoryOf(recordingClient().client).create,
  );
  assert.deepEqual(Object.keys(staff), [
    "jurisdictions",
    "attorneyProfileOf",
    "accountStateOf",
    "licensesIn",
    "insuranceIn",
    "disciplineIn",
    "authorisationsIn",
    "evidenceSubjectsOf",
    "evidenceOf",
    "policyVersionsFor",
    "authorityReferencesFor",
    "profileHistoryOf",
  ]);
  // The privileged module itself no longer contains any write builder.
  const privileged = codeOf(
    read("src/infrastructure/identity/registration-provisioning.ts"),
  );
  const professional = privileged.slice(
    privileged.indexOf(
      "export async function createAttorneyProfessionalProvisioning",
    ),
    privileged.indexOf("type QuotaDigests"),
  );
  assert.doesNotMatch(professional, /\.(insert|update|upsert|delete)\(/);
  assert.doesNotMatch(professional, /\brpc\b/);
  assert.ok(professional.includes("createAttorneyApplicantProvisioning"));
  // The unconfigured deployed wiring builds nothing privileged, and no
  // request client exists to write through.
  assert.equal(await ATTORNEY_PROFESSIONAL_SOURCES.provisioning(), null);
  assert.equal(await STAFF_VERIFICATION_SOURCES.provisioning(), null);
  assert.equal(await ATTORNEY_PROFESSIONAL_SOURCES.writes(), null);
  assert.equal(await STAFF_VERIFICATION_SOURCES.writes(), null);
});

test("M4-I2. the attorney write port calls exactly one fixed write function per change through the request's own client, with only named arguments and no actor, User, or profile", async () => {
  const { client, log } = recordingClient(() => ({
    data: "applied",
    error: null,
    status: 200,
  }));
  const writes = await createAttorneyProfessionalWrites(
    async () => client,
    50,
  )();
  assert.ok(Object.isFrozen(writes));
  assert.deepEqual(Object.keys(writes), [
    "saveProfileDetails",
    "saveLicense",
    "saveInsurance",
    "requestPracticeArea",
    "changePracticeAreaRequest",
    "submitApplication",
    // DEV-001 release 5 (20261210020000): a flagged claim's withdrawal and
    // replacement, each one fixed write function (asserted below).
    "withdrawFlaggedClaim",
    "replaceFlaggedLicense",
    "replaceFlaggedInsurance",
  ]);
  const claim = {
    jurisdiction_id: ID(5),
    license_number: "SYN-1",
    license_type: null,
    effective_from: null,
    effective_until: null,
  };
  const insurance = {
    jurisdiction_id: ID(5),
    carrier_name: "Synthetic",
    policy_reference: null,
    coverage_type: null,
    per_occurrence_limit_minor: 100,
    aggregate_limit_minor: null,
    currency_code: "XTS",
    coverage_from: null,
    coverage_until: null,
  };
  const applied = { kind: "outcome", outcome: "applied" };
  assert.deepEqual(
    await writes.saveProfileDetails("approved", {
      display_name: "S",
      headline: null,
      bio: null,
      years_experience: 1,
    }),
    applied,
  );
  // SCH-1: a create sends no key (the database generates it).
  await writes.saveLicense(null, null, claim);
  await writes.saveLicense(ID(7), "2026-11-04T12:00:00.000000+00:00", claim);
  await writes.saveInsurance(null, null, insurance);
  await writes.requestPracticeArea(ID(5), ID(6));
  await writes.changePracticeAreaRequest(
    ID(9),
    "withdraw",
    "2026-11-04T12:00:00.000000+00:00",
  );
  await writes.submitApplication();
  // DEV-001 release 5: the corrections name the record and its version.
  await writes.withdrawFlaggedClaim(
    "license",
    ID(7),
    "2026-11-04T12:00:00.000000+00:00",
  );
  await writes.replaceFlaggedLicense(
    ID(7),
    "2026-11-04T12:00:00.000000+00:00",
    claim,
  );
  await writes.replaceFlaggedInsurance(
    ID(8),
    "2026-11-04T12:00:00.000000+00:00",
    insurance,
  );
  assert.deepEqual(log, [
    [
      [
        "rpc",
        "attorney_save_profile_details",
        {
          p_expected_state: "approved",
          p_display_name: "S",
          p_headline: null,
          p_bio: null,
          p_years_experience: 1,
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_save_license_claim",
        {
          p_license_id: null,
          p_expected_updated_at: null,
          p_jurisdiction_id: ID(5),
          p_license_number: "SYN-1",
          p_license_type: null,
          p_effective_from: null,
          p_effective_until: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_save_license_claim",
        {
          p_license_id: ID(7),
          p_expected_updated_at: "2026-11-04T12:00:00.000000+00:00",
          p_jurisdiction_id: ID(5),
          p_license_number: "SYN-1",
          p_license_type: null,
          p_effective_from: null,
          p_effective_until: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_save_insurance_claim",
        {
          p_record_id: null,
          p_expected_updated_at: null,
          p_jurisdiction_id: ID(5),
          p_carrier_name: "Synthetic",
          p_policy_reference: null,
          p_coverage_type: null,
          p_per_occurrence_limit_minor: 100,
          p_aggregate_limit_minor: null,
          p_currency_code: "XTS",
          p_coverage_from: null,
          p_coverage_until: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_request_practice_area",
        {
          p_authorisation_id: null,
          p_jurisdiction_id: ID(5),
          p_practice_area_id: ID(6),
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_change_practice_area_request",
        {
          p_authorisation_id: ID(9),
          p_intent: "withdraw",
          p_expected_updated_at: "2026-11-04T12:00:00.000000+00:00",
        },
      ],
    ],
    [["rpc", "attorney_submit_application", {}]],
    [
      [
        "rpc",
        "attorney_withdraw_flagged_claim",
        {
          p_kind: "license",
          p_record_id: ID(7),
          p_expected_updated_at: "2026-11-04T12:00:00.000000+00:00",
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_replace_flagged_license",
        {
          p_license_id: ID(7),
          p_expected_updated_at: "2026-11-04T12:00:00.000000+00:00",
          p_jurisdiction_id: ID(5),
          p_license_number: "SYN-1",
          p_license_type: null,
          p_effective_from: null,
          p_effective_until: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "attorney_replace_flagged_insurance",
        {
          p_record_id: ID(8),
          p_expected_updated_at: "2026-11-04T12:00:00.000000+00:00",
          p_jurisdiction_id: ID(5),
          p_carrier_name: "Synthetic",
          p_policy_reference: null,
          p_coverage_type: null,
          p_per_occurrence_limit_minor: 100,
          p_aggregate_limit_minor: null,
          p_currency_code: "XTS",
          p_coverage_from: null,
          p_coverage_until: null,
        },
      ],
    ],
  ]);
  // No request client: no port. A slow or throwing client: unreadable.
  assert.equal(
    await createAttorneyProfessionalWrites(async () => null, 50)(),
    null,
  );
  const slow = await createAttorneyProfessionalWrites(
    async () => ({
      rpc: () => new Promise(() => {}),
    }),
    25,
  )();
  assert.deepEqual(await slow.submitApplication(), { kind: "unreadable" });
});

test("M4-I3. the staff write port calls exactly one fixed write function per change with only named arguments and no reviewer, User, grant, or scope; a malformed evaluation row is refused before sending; answers are read strictly", async () => {
  const { client, log } = recordingClient(() => ({
    data: "applied",
    error: null,
    status: 200,
  }));
  const writes = await createStaffWrites(async () => client, 50)();
  assert.deepEqual(Object.keys(writes), [
    "recordFinding",
    "recordSourceUnavailable",
    "recordDisciplineFinding",
    "decidePracticeArea",
    "changeProfileStage",
    "recordEvaluation",
  ]);
  const evidence = {
    source_type: "synthetic register",
    source_uri: null,
    source_reference: "synthetic entry",
    retrieved_at: "2026-11-04T11:00:00.000Z",
    evidence_summary: "synthetic",
    evidence_digest: null,
    verification_method: "synthetic lookup",
    discrepancy_flag: false,
  };
  const evidenceArgs = {
    p_source_type: "synthetic register",
    p_source_uri: null,
    p_source_reference: "synthetic entry",
    p_retrieved_at: "2026-11-04T11:00:00.000Z",
    p_verification_method: "synthetic lookup",
    p_evidence_summary: "synthetic",
    p_evidence_digest: null,
    p_discrepancy_flag: false,
  };
  // SCH-1: no write carries a key; the database generates each one.
  await writes.recordFinding({
    subjectKind: "license",
    subjectId: ID(7),
    expectedUpdatedAt: "u",
    evidence,
    observedStatus: "synthetic-active",
    disciplineStatus: null,
    resolvedAt: null,
  });
  await writes.recordSourceUnavailable("insurance", ID(8), "synthetic");
  await writes.recordDisciplineFinding({
    attorneyId: ID(3),
    record: {
      jurisdiction_id: ID(5),
      external_reference: null,
      finding_type: null,
      opened_at: null,
      resolved_at: null,
      status: "synthetic",
    },
    evidence,
  });
  await writes.decidePracticeArea(
    ID(9),
    "u",
    { status: "authorised", effective_from: "f", effective_until: null },
    "basis",
  );
  await writes.changeProfileStage(ID(3), "request_information", "m", null);
  const row = {
    attorney_id: ID(3),
    jurisdiction_id: ID(5),
    context_type: "jurisdiction",
    context_id: null,
    evaluated_at: "2026-11-04T12:00:00.000Z",
    as_of: "2026-11-04T12:00:00.000Z",
    result: "undetermined",
    factor_results: [],
    policy_references: [],
    evidence_references: { evidence_ids: [] },
  };
  await writes.recordEvaluation(row);
  assert.deepEqual(log, [
    [
      [
        "rpc",
        "staff_record_verification_finding",
        {
          p_evidence_id: null,
          p_subject_kind: "license",
          p_subject_id: ID(7),
          p_expected_updated_at: "u",
          ...evidenceArgs,
          p_observed_status: "synthetic-active",
          p_discipline_status: null,
          p_resolved_at: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "staff_record_source_unavailable",
        {
          p_subject_kind: "insurance",
          p_subject_id: ID(8),
          p_note: "synthetic",
        },
      ],
    ],
    [
      [
        "rpc",
        "staff_record_discipline_finding",
        {
          p_discipline_id: null,
          p_evidence_id: null,
          p_attorney_id: ID(3),
          p_jurisdiction_id: ID(5),
          p_external_reference: null,
          p_finding_type: null,
          p_opened_at: null,
          p_resolved_at: null,
          p_status: "synthetic",
          ...evidenceArgs,
        },
      ],
    ],
    [
      [
        "rpc",
        "staff_decide_practice_area",
        {
          p_authorisation_id: ID(9),
          p_expected_updated_at: "u",
          p_decision: "authorised",
          p_effective_from: "f",
          p_effective_until: null,
          p_note: "basis",
        },
      ],
    ],
    [
      [
        "rpc",
        "staff_change_profile_stage",
        {
          p_attorney_id: ID(3),
          p_intent: "request_information",
          p_message: "m",
          p_note: null,
        },
      ],
    ],
    [
      [
        "rpc",
        "staff_record_eligibility_evaluation",
        {
          p_evaluation_id: null,
          p_attorney_id: ID(3),
          p_jurisdiction_id: ID(5),
          p_context_type: "jurisdiction",
          p_context_id: null,
          p_as_of: "2026-11-04T12:00:00.000Z",
          p_result: "undetermined",
          p_factor_results: [],
          p_policy_references: [],
          p_evidence_references: { evidence_ids: [] },
        },
      ],
    ],
  ]);
  log.length = 0;
  for (const malformed of [
    { ...row, extra: 1 },
    // A caller-chosen key is refused before sending (SCH-1).
    { ...row, id: ID(13) },
    { attorney_id: ID(3), result: "eligible" },
  ]) {
    assert.deepEqual(await writes.recordEvaluation(malformed), {
      kind: "rejected",
    });
  }
  assert.deepEqual(log, []);
  // The privileged staff read port still refuses other policy types.
  const port = await createStaffVerificationProvisioning(
    ENVIRONMENT,
    factoryOf(client).create,
  );
  assert.deepEqual(
    await port.policyVersionsFor("synthetic_fee_policy", ID(5)),
    { kind: "unreadable" },
  );
  assert.deepEqual(log, []);
  // Answers: only a fixed outcome counts; a database error code with an HTTP
  // error status means the call rolled back; anything else is unknown.
  const cases = [
    [
      { data: "applied", error: null, status: 200 },
      { kind: "outcome", outcome: "applied" },
    ],
    [
      { data: "conflict", error: null, status: 200 },
      { kind: "outcome", outcome: "conflict" },
    ],
    [{ data: "approved", error: null, status: 200 }, { kind: "unreadable" }],
    [{ data: ["applied"], error: null, status: 200 }, { kind: "unreadable" }],
    [
      { data: null, error: { code: "42501" }, status: 403 },
      { kind: "rejected" },
    ],
    [
      { data: null, error: { code: "40P01" }, status: 500 },
      { kind: "rejected" },
    ],
    [
      { data: null, error: { code: "08006" }, status: 503 },
      { kind: "unreadable" },
    ],
    [
      { data: null, error: { code: "57P01" }, status: 503 },
      { kind: "unreadable" },
    ],
    [
      { data: null, error: { code: "PGRST202" }, status: 404 },
      { kind: "unreadable" },
    ],
    [
      { data: null, error: { code: "EPIPE" }, status: 0 },
      { kind: "unreadable" },
    ],
    [{ data: null, error: { code: "" }, status: 504 }, { kind: "unreadable" }],
    [{ data: null, error: { message: "x" } }, { kind: "unreadable" }],
    [null, { kind: "unreadable" }],
  ];
  for (const [answer, expected] of cases) {
    assert.deepEqual(writeAnswerOf(answer), expected, JSON.stringify(answer));
  }
  void [
    DISCIPLINE_COLUMNS,
    EVALUATION_COLUMNS,
    EVIDENCE_COLUMNS,
    EVIDENCE_SUBJECT_COLUMNS,
    INSURANCE_COLUMNS,
    JURISDICTION_COLUMNS,
    LICENSE_COLUMNS,
    PRACTICE_AUTHORISATION_COLUMNS,
    PROFILE_COLUMNS,
    POLICY_VERSION_COLUMNS,
  ];
});

test("M4-I4. the staff adapter asks the scope predicate through the request's own session, with exact arguments, and counts only a boolean answer", async () => {
  const answers = [];
  const { client, log } = recordingClient(
    (chain) => answers.shift() ?? { data: [], error: null },
  );
  const reads = await createStaffReads(async () => client, 50)();
  answers.push({ data: true, error: null });
  assert.deepEqual(await reads.holdsVerificationScope(ID(5)), {
    kind: "answer",
    granted: true,
  });
  answers.push({ data: false, error: null });
  assert.deepEqual(await reads.holdsVerificationScope(null), {
    kind: "answer",
    granted: false,
  });
  answers.push({ data: "true", error: null });
  assert.deepEqual(await reads.holdsVerificationScope(ID(5)), {
    kind: "unreadable",
  });
  answers.push({ data: true, error: { message: "synthetic" } });
  assert.deepEqual(await reads.holdsVerificationScope(ID(5)), {
    kind: "unreadable",
  });
  assert.deepEqual(await reads.holdsVerificationScope("not-an-id"), {
    kind: "unreadable",
  });
  assert.deepEqual(
    log.slice(0, 4).map((chain) => chain[0]),
    [
      [
        "rpc",
        "has_manage_attorney_verification_scope",
        { required_jurisdiction: ID(5), allow_any_jurisdiction: false },
      ],
      [
        "rpc",
        "has_manage_attorney_verification_scope",
        { required_jurisdiction: null, allow_any_jurisdiction: false },
      ],
      [
        "rpc",
        "has_manage_attorney_verification_scope",
        { required_jurisdiction: ID(5), allow_any_jurisdiction: false },
      ],
      [
        "rpc",
        "has_manage_attorney_verification_scope",
        { required_jurisdiction: ID(5), allow_any_jurisdiction: false },
      ],
    ],
  );
  assert.equal(log.length, 4);
  // A slow call answers unreadable at the deadline; a missing client is null.
  const slow = await createStaffReads(
    async () => ({ ...client, rpc: () => new Promise(() => {}) }),
    20,
  )();
  assert.deepEqual(await slow.holdsVerificationScope(ID(5)), {
    kind: "unreadable",
  });
  assert.equal(await createStaffReads(async () => null, 20)(), null);
  assert.equal(
    await createAttorneyProfessionalReads(async () => null, 20)(),
    null,
  );
  // Attorney reads are keyed by the given ids only.
  const attorneyClient = recordingClient();
  const attorneyReads = await createAttorneyProfessionalReads(
    async () => attorneyClient.client,
    50,
  )();
  await attorneyReads.licensesOf(ID(3));
  assert.deepEqual(attorneyClient.log[0], [
    ["from", "licenses"],
    ["select", LICENSE_COLUMNS],
    ["eq", "attorney_id", ID(3)],
    ["order", "created_at"],
    ["limit", 200],
  ]);
  // The bounded privileged source times out and never throws.
  const never = createBoundedProfessionalProvisioning(
    () => new Promise(() => {}),
    20,
  );
  assert.equal(await never(), null);
  const account = createRequestAccountSource(async () => client, 50);
  assert.deepEqual(await account.currentAccount(), {
    kind: "user",
    id: ID(1),
    emailConfirmedAt: "2026-10-01T00:00:00Z",
  });
  assert.deepEqual(
    await createRequestAccountSource(async () => null, 50).currentAccount(),
    { kind: "unreadable" },
  );
});

// ---------------------------------------------------------------------------
// Source contracts.
// ---------------------------------------------------------------------------

const P3003_APP = [
  "app/attorney/professional/actions.ts",
  // DEV-001 release 6 (pass 17c1): the application's compact credential
  // fields (a client module of input only).
  "app/attorney/professional/credential-fields.tsx",
  "app/attorney/professional/forms.tsx",
  "app/attorney/professional/page.tsx",
  // DEV-001 release 6 (pass 18a): the profile studio (a client module that
  // reads no request input of its own).
  "app/attorney/professional/profile-studio.tsx",
  // Release 6 staging fixes: the studio's tabs, a plain module (no
  // directive) shared by the page and the studio.
  "app/attorney/professional/studio-tabs.ts",
  "app/staff/verification/[attorney]/page.tsx",
  "app/staff/verification/actions.ts",
  "app/staff/verification/forms.tsx",
  "app/staff/verification/page.tsx",
  // DEV-001 release 4 (pass 15a): the application record, drawn as the
  // queue's record panel and on the record's own page (a server module that
  // reads no request input of its own).
  "app/staff/verification/record.tsx",
];
const P3003_APPLICATION = [
  "src/application/attorney-professional.ts",
  "src/application/eligibility-assessment.ts",
  "src/application/policy-selection.ts",
  "src/application/professional-audit.ts",
  "src/application/professional-identity.ts",
  "src/application/professional-records.ts",
  "src/application/staff-verification.ts",
];
const P3003_INFRASTRUCTURE = [
  "src/infrastructure/professional/attorney-professional-adapter.ts",
  "src/infrastructure/professional/professional-request-client.ts",
  "src/infrastructure/staff/staff-verification-adapter.ts",
];

// MVP-001 S1: the staff configuration surfaces beside the verification
// routes, exactly these files (their own contract is in
// staff-configuration-routes.test.mjs).
const MVP001_STAFF_APP = [
  "app/staff/actions.ts",
  // MVP-001 S11 pass 2: the attorney lifecycle page, the audit workspace (list
  // and one event), client administration (list and one account), the
  // financial activity summary, the operations dashboard, referral
  // operations and system health, each with its forms and its one server
  // action module where it has any.
  "app/staff/attorneys/[attorney]/page.tsx",
  // DEV-001 release 6 (pass 18c; owner decision #40): one attorney's
  // staff-assisted authenticator reset; its own contract is SR-1 in
  // staff-configuration-routes.test.mjs and the pass 18c test // DEV-001
  "app/staff/attorneys/[attorney]/authenticator/page.tsx",
  "app/staff/attorneys/actions.ts",
  "app/staff/attorneys/forms.tsx",
  // DEV-001: the owner's UI/UX design's Attorneys list.
  "app/staff/attorneys/page.tsx",
  "app/staff/audit/[event]/page.tsx",
  "app/staff/audit/page.tsx",
  "app/staff/clients/[client]/page.tsx",
  "app/staff/clients/actions.ts",
  "app/staff/clients/forms.tsx",
  "app/staff/clients/page.tsx",
  "app/staff/finance/summary/page.tsx",
  "app/staff/operations/page.tsx",
  "app/staff/referrals/page.tsx",
  "app/staff/system-health/page.tsx",
  "app/staff/analytics/business-section.tsx",
  "app/staff/analytics/page.tsx",
  "app/staff/analytics/trend-chart.tsx",
  "app/staff/capabilities/[member]/page.tsx",
  "app/staff/capabilities/forms.tsx",
  "app/staff/capabilities/page.tsx",
  "app/staff/catalog/forms.tsx",
  "app/staff/catalog/page.tsx",
  // DEV-001 release 6 (pass 18c): one practice area's page, the reference
  // catalogs' server action module, their forms (a client module) and their
  // pages' shared parts (a server module); their own contract is SR-1 in
  // staff-configuration-routes.test.mjs and the pass 18c test // DEV-001
  "app/staff/catalog/[area]/page.tsx",
  "app/staff/catalog-actions.ts",
  "app/staff/catalog-forms.tsx",
  "app/staff/catalogs.tsx",
  // MVP-001 S11: the reported problems queue and case, the compliance review
  // items, the consultation operations (queue and one Consultation), each with
  // its forms where it has any and its one server action module.
  "app/staff/complaints/[case]/page.tsx",
  "app/staff/complaints/actions.ts",
  "app/staff/complaints/forms.tsx",
  "app/staff/complaints/page.tsx",
  "app/staff/compliance/actions.ts",
  "app/staff/compliance/page.tsx",
  "app/staff/consultations/[consultation]/page.tsx",
  "app/staff/consultations/actions.ts",
  "app/staff/consultations/forms.tsx",
  "app/staff/consultations/page.tsx",
  // MVP-001 S7: the finance workspace (payments, one payment, exceptions),
  // its forms and its one server action module.
  "app/staff/finance/[payment]/page.tsx",
  "app/staff/finance/actions.ts",
  "app/staff/finance/exceptions/page.tsx",
  "app/staff/finance/forms.tsx",
  "app/staff/finance/page.tsx",
  "app/staff/frame.tsx",
  "app/staff/intake-configuration/forms.tsx",
  "app/staff/intake-configuration/page.tsx",
  // MVP-001 S2: the operational job view and its forms.
  "app/staff/jobs/forms.tsx",
  "app/staff/jobs/page.tsx",
  // MVP-001 S3 part 2: the jurisdiction assessment review and its forms.
  "app/staff/jurisdiction-review/forms.tsx",
  "app/staff/jurisdiction-review/page.tsx",
  "app/staff/jurisdictions/[jurisdiction]/page.tsx",
  // DEV-001 release 6 (pass 17c1): the credential option lists' forms.
  "app/staff/jurisdictions/credential-options.tsx",
  "app/staff/jurisdictions/forms.tsx",
  "app/staff/jurisdictions/page.tsx",
  "app/staff/launch/[jurisdiction]/page.tsx",
  "app/staff/launch/forms.tsx",
  "app/staff/launch/page.tsx",
  // DEV-001: the owner's UI/UX design's staff workspace frame (a server
  // layout) and its navigation (a client module); their own contract is
  // SR-1 and SR-13 in staff-configuration-routes.test.mjs.
  "app/staff/layout.tsx",
  // DEV-001 release 4 (pass 15a): the Marketplace's tables and record
  // panels; their own contract is SR-1.
  "app/staff/marketplace.tsx",
  "app/staff/navigation.tsx",
  // MVP-001 S11: the Legal Holds page, its forms and its server action module.
  "app/staff/legal-holds/actions.ts",
  "app/staff/legal-holds/forms.tsx",
  "app/staff/legal-holds/page.tsx",
  "app/staff/outcome.tsx",
  "app/staff/page.tsx",
  "app/staff/policies/[version]/page.tsx",
  // DEV-001: the booking materials disclosure switch.
  "app/staff/policies/disclosure-actions.ts",
  "app/staff/policies/disclosure-form.tsx",
  "app/staff/policies/forms.tsx",
  "app/staff/policies/page.tsx",
  // DEV-001 release 4 (pass 15b): the settings editor (a client module) and
  // the policy pages' shared parts (a server module); their own contract is
  // SR-1 in staff-configuration-routes.test.mjs.
  "app/staff/policies/parameter-editor.tsx",
  "app/staff/policies/platform-defaults-panel.tsx",
  "app/staff/policies/policy-parts.tsx",
  "app/staff/policies/setting-row.tsx",
  // MVP-001 S11: the shared review item list (a server module) and its
  // controls (a client module), and the review moderation page, its forms and
  // its server action module.
  "app/staff/review-item-list.tsx",
  "app/staff/review-items.tsx",
  "app/staff/reviews/actions.ts",
  "app/staff/reviews/forms.tsx",
  "app/staff/reviews/page.tsx",
  "app/staff/reviews/reported/page.tsx",
  // MVP-001 S11 PS-A6: break-glass access (the request, grants and queue
  // page and the read-only view) and data requests (the queue and one
  // request), each with its forms and its one server action module.
  "app/staff/break-glass/[grant]/page.tsx",
  "app/staff/break-glass/actions.ts",
  "app/staff/break-glass/forms.tsx",
  "app/staff/break-glass/page.tsx",
  "app/staff/data-requests/[request]/page.tsx",
  "app/staff/data-requests/actions.ts",
  "app/staff/data-requests/forms.tsx",
  "app/staff/data-requests/page.tsx",
  // DEV-001: website & appearance studio: its server page, its one server
  // action module and its client modules; their own contract is the studio
  // test (site-appearance-studio.test.mjs) and SR-1 in
  // staff-configuration-routes.test.mjs.
  "app/staff/appearance/actions.ts",
  "app/staff/appearance/assets.tsx",
  "app/staff/appearance/inspector.tsx",
  "app/staff/appearance/layers.tsx",
  "app/staff/appearance/page.tsx",
  "app/staff/appearance/preview-frame.tsx",
  "app/staff/appearance/publish-dialog.tsx",
  "app/staff/appearance/studio.tsx",
  "app/staff/appearance/versions.tsx",
  // DEV-001 pass 5: the practice-area review (queue, one membership's review,
  // its one server action module and its forms); their own contract is
  // staff-practice-areas.test.mjs.
  // DEV-001 (application identity): the staff identity setting and decision
  // (one server action module and its forms); the contract is in
  // step-up-routes.test.mjs and the identity test.
  "app/staff/verification/identity-actions.ts",
  "app/staff/verification/identity-forms.tsx",
  "app/staff/verification/practice-areas/[authorisation]/page.tsx",
  "app/staff/verification/practice-areas/actions.ts",
  "app/staff/verification/practice-areas/forms.tsx",
  "app/staff/verification/practice-areas/page.tsx",
  // DEV-001 release 5, pass 16c: a supporting document previewed inline for
  // staff (one route handler; its own contract is
  // dev-001-release5-pass16c.test.mjs and security-headers.test.mjs).
  "app/staff/verification/documents/[resource]/preview/route.ts",
  // DEV-001 release 6 (pass 18d): the approvals center, the payments & fees
  // page, the refunds list and the staff notifications page (server pages;
  // their own contract is dev-001-release6-pass18d.test.mjs, S2-R3 in
  // step-up-routes.test.mjs and SR-1 in staff-configuration-routes.test.mjs)
  // // DEV-001
  "app/staff/approvals/page.tsx",
  "app/staff/finance/fees/page.tsx",
  "app/staff/finance/refunds/page.tsx",
  "app/staff/notifications/page.tsx",
];

// MVP-001 D-4: the verification queue page reads exactly one query value,
// page, in exactly these three places, and hands it unread to the use case,
// which checks it. Removing exactly those occurrences leaves the page's code
// to every other check below, unchanged.
// DEV-001 (journey fixes, S-APP-1): and the design's stage tab and name
// search, handed unread to the queue use case, which checks them.
// DEV-001 release 4 (pass 15a): and the open record, handed unread to the
// review's own use case (resolveStaffReview checks it and decides access
// exactly as the record's own page does).
const QUEUE_PAGE_QUERY = [
  // DEV-001 release 6 staging fixes (L5) re-pin: the step-up gate also
  // receives the page's query values (checked by stepUpQueryOf) // DEV-001
  '  await requireSteppedUp("staff", "/staff/verification", null, searchParams);\n',
  "export default async function StaffVerificationQueuePage({\n  searchParams,\n}: {",
  "  readonly searchParams: Promise<{\n    readonly page?: string | string[];\n    readonly stage?: string | string[];\n    readonly q?: string | string[];\n    readonly record?: string | string[];\n  }>;\n",
  "  const { page, stage, q, record } = await searchParams;\n  const view = await resolveStaffQueue(\n    STAFF_VERIFICATION_SOURCES,\n    page,\n    stage,\n    q,\n  );",
  '  const open = typeof record === "string" && record !== "" ? record : null;\n  const review =\n    open === null\n      ? null\n      : await resolveStaffReview(STAFF_VERIFICATION_SOURCES, open);',
];

function withoutQueuePageQuery(code) {
  // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
  // page hands its query values to the step-up gate // DEV-001
  assert.equal(code.match(/\bsearchParams\b/g)?.length, 4);
  let rest = code;
  for (const exact of QUEUE_PAGE_QUERY) {
    assert.equal(rest.split(exact).length, 2, exact);
    rest = rest.replace(exact, "");
  }
  return rest;
}

// DEV-001 release 4: the professional page's one query value, step, which
// only chooses which step of the guided application is shown (read
// strictly against its fixed list by wizardStepOf, pinned in
// tests/m4-routes.test.mjs); it is the page's one request input.
// DEV-001 release 5 (pass 16b) re-pin: the one section query value (and the
// earlier step value, which opens the section that holds it), read strictly
// by the sections' own reader against their fixed lists.
const PROFESSIONAL_STEP_QUERY = Object.freeze([
  // DEV-001 release 6 (pass 18a) re-pin: and the studio tab, read strictly
  // against STUDIO_TABS.
  "export default async function ProfessionalSetupPage({\n  searchParams,\n}: {\n  readonly searchParams: Promise<{\n    readonly section?: string | string[];\n    readonly step?: string | string[];\n    readonly tab?: string | string[];\n  }>;\n}) {",
  "const { section, step, tab: tabValue } = await searchParams;",
  // DEV-001 release 6 staging fixes (L5) re-pin: the step-up gate also
  // receives the page's query values (checked by stepUpQueryOf) // DEV-001
  'await requireSteppedUp(\n    "attorney",\n    "/attorney/professional",\n    null,\n    searchParams,\n  );',
]);

function withoutProfessionalStepQuery(code) {
  // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
  // page hands its query values to the step-up gate // DEV-001
  assert.equal(code.match(/\bsearchParams\b/g)?.length, 4);
  let rest = code;
  for (const exact of PROFESSIONAL_STEP_QUERY) {
    assert.equal(rest.split(exact).length, 2, exact);
    rest = rest.replace(exact, "");
  }
  assert.equal(code.split("requested={sectionOf(section, step)}").length, 2);
  const sections = codeOf(read("src/application/application-sections.ts"));
  assert.ok(
    sections.includes(
      // DEV-001 release 6 (pass 18a) re-pin: and the retired section value,
      // read against its own fixed table.
      'if (\n    typeof section === "string" &&\n    (APPLICATION_SECTIONS as readonly string[]).includes(section)\n  ) {\n    return section as ApplicationSection;\n  }\n  if (typeof section === "string" && Object.hasOwn(LEGACY_SECTIONS, section)) {\n    return LEGACY_SECTIONS[section];\n  }\n  if (section !== undefined) {\n    return null;\n  }\n  return typeof legacyStep === "string" &&\n    Object.hasOwn(LEGACY_STEPS, legacyStep)\n    ? LEGACY_STEPS[legacyStep]\n    : null;',
    ),
  );
  return rest;
}

test("M4-I5. the new routes are exactly these files, server-rendered per request, unindexed, and read no request input of their own", () => {
  assert.deepEqual(
    filesIn("app/attorney/professional/"),
    P3003_APP.slice(0, 6),
  );
  assert.deepEqual(
    filesIn("app/staff/"),
    [...P3003_APP.slice(6), ...MVP001_STAFF_APP].sort(),
  );
  // Release 6 staging fixes: the shared tabs module is plain data, neither
  // a client nor a server-action module, and reads no request input.
  {
    const tabs = read("app/attorney/professional/studio-tabs.ts");
    assert.doesNotMatch(tabs, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      codeOf(tabs),
      /\bimport\b|searchParams|headers\(|cookies\(|process\.env|\bconsole\b/,
    );
  }
  for (const file of P3003_APP.filter((f) => f.endsWith("page.tsx"))) {
    const code =
      file === "app/staff/verification/page.tsx"
        ? withoutQueuePageQuery(codeOf(read(file)))
        : file === "app/attorney/professional/page.tsx"
          ? withoutProfessionalStepQuery(codeOf(read(file)))
          : codeOf(read(file));
    assert.doesNotMatch(read(file), /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(
      code,
      /searchParams|headers\(|cookies\(|process\.env|\bconsole\b|dangerouslySetInnerHTML|\.from\(|getUser|\.insert\(|\.update\(/,
      file,
    );
  }
  // DEV-001 release 4 (pass 15a): the record module is a server module
  // that reads no request input and nothing this list forbids.
  {
    const record = read("app/staff/verification/record.tsx");
    assert.doesNotMatch(record, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      codeOf(record),
      /searchParams|\bparams\b|headers\(|cookies\(|process\.env|\bconsole\b|dangerouslySetInnerHTML|\.from\(|getUser|\.insert\(|\.update\(|\bstyle=\{/,
    );
  }
  for (const file of [
    "app/attorney/professional/actions.ts",
    "app/staff/verification/actions.ts",
  ]) {
    const source = read(file);
    assert.match(source, /^"use server";\n/, file);
    assert.doesNotMatch(
      codeOf(source),
      /_previous\.|process\.env|\bconsole\b|headers\(|cookies\(|redirect\(/,
      file,
    );
  }
  for (const file of [
    "app/attorney/professional/forms.tsx",
    "app/staff/verification/forms.tsx",
  ]) {
    const source = read(file);
    assert.match(source, /^"use client";\n/, file);
    assert.ok(
      importsOf(source).every(
        (specifier) =>
          !/infrastructure|registration-provisioning/.test(specifier),
      ),
      file,
    );
  }
  // Only the review detail page reads a route segment, and only to name the
  // attorney the application boundary then authorizes.
  assert.match(
    codeOf(read("app/staff/verification/[attorney]/page.tsx")),
    /const \{ attorney \} = await params;\n {2}const view = await resolveStaffReview\(STAFF_VERIFICATION_SOURCES, attorney\);/,
  );
});

test("M4-I6. application modules stay provider-neutral and hard-code no jurisdiction, regulator answer, or fee value; privileged names stay in the one privileged module", () => {
  for (const file of P3003_APPLICATION) {
    const source = read(file);
    const code = codeOf(source);
    for (const specifier of importsOf(source)) {
      assert.match(
        specifier,
        /^\.\/[a-z-]+\.ts$/,
        `${file} imports ${specifier}`,
      );
    }
    assert.doesNotMatch(
      code,
      /\bprocess\b|\bfetch\s*\(|\bconsole\b|Date\.now\(\)|new Date\(\)|Math\.random/,
      file,
    );
  }
  for (const file of [
    ...P3003_APP,
    ...P3003_APPLICATION,
    ...P3003_INFRASTRUCTURE,
    "src/presentation/professional-labels.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /california|arizona|\bCA\b|\bAZ\b|state bar of/i,
      file,
    );
    assert.doesNotMatch(code, /\bfee\b|stripe|payment|price/i, file);
    assert.doesNotMatch(
      code,
      /ROSUNO_SUPABASE|service_role|sb_secret_|createClient\b|adminKey/,
      file,
    );
    assert.doesNotMatch(
      code,
      /\.signUp\(|createUser|inviteUserByEmail|generateLink|signInWithOtp|\.upsert\(|\.delete\(|auth\.admin/,
      file,
    );
  }
  // The P3-003 privileged section offers no generic executor or deletion.
  const provisioning = codeOf(
    read("src/infrastructure/identity/registration-provisioning.ts"),
  );
  const start = provisioning.indexOf("const MAX_IDS = 500;");
  const end = provisioning.indexOf(
    'const ATTORNEY_PROFILE_COLUMNS = "id, user_id, profile_state";',
  );
  const section = provisioning.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(
    section,
    /\.upsert\(|\.delete\(|\brpc\b|auth\.admin|return admin\b|admin[,;)]|process\.env|\.from\((?!")/,
  );
  assert.equal(
    section.match(
      /\bcreate\(binding\.url, binding\.adminKey, clientOptions\(\)\)/g,
    ).length,
    2,
  );
  // Every table it names is an existing M4, policy, identity, or audit table.
  assert.deepEqual(
    [
      ...new Set(
        [...section.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]),
      ),
    ].sort(),
    [
      "attorney_profiles",
      "audit_events",
      "discipline_records",
      "eligibility_evaluations",
      "insurance_records",
      "jurisdictions",
      "licenses",
      "policy_authority_references",
      "policy_versions",
      "practice_area_authorisations",
      "users",
      "verification_evidence",
      "verification_evidence_subjects",
    ],
  );
  // No new migration, schema, or configuration path is part of the app tree.
  assert.ok(filesIn("src/").every((file) => !/\.sql$/.test(file)));
});
