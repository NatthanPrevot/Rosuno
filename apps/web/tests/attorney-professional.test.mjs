// P3-003 attorney professional setup tests (fixture-only).
//
// The attorney professional setup boundary runs against the synthetic M4
// world in m4-fixtures.mjs, whose read port applies the committed own-row
// read policies, whose privileged port only reads, and whose write port
// answers as the P3-904 attorney write functions do (one change and one
// audit row together, or nothing). The database's own enforcement is proven
// against real PostgreSQL in p3-904-db-proof.mjs. No provider, network, or
// database is contacted here, and every account, id, and value is synthetic
// test data.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  changePracticeAreaRequest,
  requestPracticeArea,
  resolveProfessionalSetup,
  saveInsuranceClaim,
  saveLicenseClaim,
  saveProfileDetails,
  submitApplicationForReview,
  SUBMIT_APPLICATION_INTENT,
} from "../src/application/attorney-professional.ts";
import {
  addAccount,
  addAttorney,
  addAuthorisation,
  addEvidence,
  addJurisdiction,
  addLicense,
  addPracticeArea,
  attorneySources,
  auditsOf,
  createWorld,
  form,
  idOf,
  UNREADABLE,
} from "./m4-fixtures.mjs";

function setup(state = "applicant") {
  const world = createWorld();
  const a = addJurisdiction(world, 1, "SYN_A");
  const b = addJurisdiction(world, 2, "SYN_B");
  const area = addPracticeArea(world, 1);
  const inactiveArea = addPracticeArea(world, 2, false);
  const me = addAttorney(world, 10, state);
  const other = addAttorney(world, 11, "applicant");
  return { world, a, b, area, inactiveArea, me, other };
}

const LICENSE = (jurisdiction, extra = {}) =>
  form({
    record: "",
    jurisdiction_id: jurisdiction,
    license_number: "SYN-100",
    license_type: "",
    effective_from: "2020-01-01",
    effective_until: "",
    ...extra,
  });

test("M4-A1. identity: anonymous, unconfirmed, mismatched, missing, inactive, and suspended or removed principals are refused before anything is read or written", async () => {
  const s = setup();
  const cases = [];
  cases.push(["anonymous", attorneySources(s.world, null), "sign-in-required"]);
  const unconfirmed = addAccount(s.world, 20, { confirmed: false });
  cases.push([
    "unconfirmed",
    attorneySources(s.world, unconfirmed.authId),
    "denied",
  ]);
  cases.push([
    "Auth read names another account",
    {
      ...attorneySources(s.world, s.me.authId),
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: s.other.authId,
          emailConfirmedAt: "2026-10-01T00:00:00Z",
        }),
      },
    },
    "denied",
  ]);
  cases.push([
    "Auth read unreadable",
    {
      ...attorneySources(s.world, s.me.authId),
      account: { currentAccount: async () => ({ kind: "unreadable" }) },
    },
    "unavailable",
  ]);
  const noUser = addAccount(s.world, 21);
  s.world.users = s.world.users.filter((u) => u.id !== noUser.userId);
  cases.push([
    "no Rosuno User",
    attorneySources(s.world, noUser.authId),
    "denied",
  ]);
  const suspendedUser = addAttorney(s.world, 22, "applicant");
  s.world.users.find((u) => u.id === suspendedUser.userId).account_state =
    "suspended";
  cases.push([
    "suspended User",
    attorneySources(s.world, suspendedUser.authId),
    "denied",
  ]);
  const clientOnly = addAccount(s.world, 23);
  cases.push([
    "User without attorney profile",
    attorneySources(s.world, clientOnly.authId),
    "no-application",
  ]);
  for (const state of ["suspended", "removed"]) {
    const profile = addAttorney(
      s.world,
      state === "suspended" ? 24 : 25,
      state,
    );
    cases.push([
      `${state} profile`,
      attorneySources(s.world, profile.authId),
      "denied",
    ]);
  }
  for (const [name, sources, expected] of cases) {
    const before = JSON.stringify([
      s.world.licenses,
      s.world.audit_events,
      s.world.attorney_profiles,
    ]);
    assert.equal(
      (await resolveProfessionalSetup(sources)).status,
      expected,
      name,
    );
    const outcome = await saveLicenseClaim(sources, LICENSE(s.a));
    assert.equal(
      outcome.status,
      expected === "no-application" ? "denied" : expected,
      name,
    );
    assert.equal(
      JSON.stringify([
        s.world.licenses,
        s.world.audit_events,
        s.world.attorney_profiles,
      ]),
      before,
      name,
    );
  }
});

test("M4-A2. the setup view keeps account, stage, evidence status, recorded eligibility, and marketplace readiness apart, and offers no form without the trusted write boundary", async () => {
  const s = setup("under_review");
  const license = addLicense(s.world, s.me.attorneyId, s.a, {
    reported_status: "synthetic-active",
  });
  addEvidence(s.world, "license", license);
  const pending = addLicense(s.world, s.me.attorneyId, s.b);
  addLicense(s.world, s.other.attorneyId, s.a);
  s.world.eligibility_evaluations.push({
    id: s.world.nextId(),
    attorney_id: s.me.attorneyId,
    jurisdiction_id: s.a,
    context_type: "jurisdiction",
    context_id: null,
    evaluated_at: "2026-11-03T10:00:00.000000+00:00",
    result: "undetermined",
  });
  const view = await resolveProfessionalSetup(
    attorneySources(s.world, s.me.authId),
  );
  assert.equal(view.status, "ready");
  assert.equal(view.stage, "under_review");
  assert.equal(view.editable, false);
  assert.equal(view.canSubmit, false);
  // Only this attorney's own claims, each with its own evidence status.
  assert.deepEqual(
    view.licenses.map((l) => [
      l.id,
      l.verification,
      l.observedStatus,
      l.editable,
    ]),
    [
      [license.id, "source_checked", "synthetic-active", false],
      [pending.id, "awaiting_review", null, false],
    ],
  );
  assert.deepEqual(view.eligibility, [
    {
      // DEV-001 pass 15c: the jurisdiction by its name (codes are technical).
      jurisdiction: "Synthetic SYN_A",
      context: "Jurisdiction",
      result: "undetermined",
      evaluatedAt: "2026-11-03T10:00:00.000000+00:00",
    },
  ]);
  // Inactive practice areas are not offered.
  assert.deepEqual(
    view.practiceAreas.map((o) => o.value),
    [s.area],
  );
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.licenses[0]));
  // Viewing persists nothing.
  assert.equal(s.world.audit_events.length, 0);
  // Without the trusted write boundary, nothing is offered at all.
  const noPort = await resolveProfessionalSetup(
    attorneySources(s.world, s.me.authId, { provisioning: async () => null }),
  );
  assert.equal(noPort.status, "unavailable");
  const throwing = await resolveProfessionalSetup(
    attorneySources(s.world, s.me.authId, {
      provisioning: async () => {
        throw new Error("synthetic");
      },
    }),
  );
  assert.equal(throwing.status, "unavailable");
  const noWrites = await resolveProfessionalSetup(
    attorneySources(s.world, s.me.authId, { writes: async () => null }),
  );
  assert.equal(noWrites.status, "unavailable");
});

test("M4-A3. license claims: added and revised only as claims, never with an observed status, and audited with the verified attorney as actor", async () => {
  const s = setup();
  const sources = attorneySources(s.world, s.me.authId);
  // Spoofed fields (observed status, attorney, stage) are never read.
  const added = await saveLicenseClaim(
    sources,
    LICENSE(s.a, {
      reported_status: "verified",
      attorney_id: s.other.attorneyId,
      profile_state: "approved",
    }),
  );
  assert.deepEqual(added, { status: "saved" });
  const row = s.world.licenses.at(-1);
  assert.equal(row.attorney_id, s.me.attorneyId);
  assert.equal(row.reported_status, null);
  assert.equal(
    s.world.attorney_profiles.find((p) => p.id === s.me.attorneyId)
      .profile_state,
    "applicant",
  );
  // Exactly one audit row, written with the insert, names the exact record
  // and the verified attorney as actor.
  assert.equal(s.world.audit_events.length, 1);
  const [audit] = auditsOf(s.world, "attorney_claim_recorded");
  assert.deepEqual(
    [
      audit.actor_user_id,
      audit.actor_type,
      audit.action_code,
      audit.resource_type,
      audit.resource_id,
      audit.jurisdiction_id,
    ],
    [
      s.me.userId,
      "attorney",
      "attorney_claim_recorded",
      "license",
      row.id,
      s.a,
    ],
  );
  // Revision of the attorney's own unreviewed claim.
  const revised = await saveLicenseClaim(
    sources,
    LICENSE(s.b, { record: row.id, license_number: "SYN-101" }),
  );
  assert.deepEqual(revised, { status: "saved" });
  assert.deepEqual([row.jurisdiction_id, row.license_number], [s.b, "SYN-101"]);
  const [revision] = auditsOf(s.world, "attorney_claim_revised");
  assert.equal(revision.before_snapshot.license_number, "SYN-100");
  assert.equal(revision.after_snapshot.license_number, "SYN-101");
  assert.equal(revision.actor_user_id, s.me.userId);
  assert.equal(s.world.audit_events.length, 2);
  // Validation: bad jurisdiction, empty number, impossible or inverted dates.
  const invalid = await saveLicenseClaim(
    sources,
    LICENSE(idOf(5, 99), {
      license_number: " ",
      effective_from: "2026-02-30",
      effective_until: "",
    }),
  );
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(Object.keys(invalid.fieldErrors).sort(), [
    "effective_from",
    "jurisdiction_id",
    "license_number",
  ]);
  const inverted = await saveLicenseClaim(
    sources,
    LICENSE(s.a, {
      license_number: "SYN-102",
      effective_from: "2026-01-02",
      effective_until: "2026-01-01",
    }),
  );
  assert.deepEqual(Object.keys(inverted.fieldErrors), ["effective_until"]);
  // A duplicate number in the same jurisdiction changes nothing.
  addLicense(s.world, s.other.attorneyId, s.a, { license_number: "SYN-DUP" });
  const count = s.world.licenses.length;
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.a, { license_number: "SYN-DUP" }),
    ),
    { status: "not-saved" },
  );
  assert.equal(s.world.licenses.length, count);
});

test("M4-A4. IDOR and locks: another attorney's record, a record with evidence or an observed status, and a non-applicant stage cannot be changed", async () => {
  const s = setup();
  const sources = attorneySources(s.world, s.me.authId);
  const theirs = addLicense(s.world, s.other.attorneyId, s.a);
  const before = JSON.stringify(theirs);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.a, { record: theirs.id, license_number: "SYN-STOLEN" }),
    ),
    { status: "denied" },
  );
  assert.equal(JSON.stringify(theirs), before);
  const reviewed = addLicense(s.world, s.me.attorneyId, s.a);
  addEvidence(s.world, "license", reviewed);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.a, { record: reviewed.id, license_number: "SYN-X" }),
    ),
    { status: "locked" },
  );
  const observed = addLicense(s.world, s.me.attorneyId, s.b, {
    reported_status: "synthetic-suspended",
  });
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.b, { record: observed.id, license_number: "SYN-Y" }),
    ),
    { status: "locked" },
  );
  assert.equal(observed.reported_status, "synthetic-suspended");
  // A malformed record id is refused before any read.
  assert.deepEqual(
    await saveLicenseClaim(sources, LICENSE(s.a, { record: "not-an-id" })),
    { status: "unavailable" },
  );
  // Once submitted, nothing can be changed here.
  s.world.attorney_profiles.find(
    (p) => p.id === s.me.attorneyId,
  ).profile_state = "under_review";
  for (const [name, call] of [
    [
      "license",
      () =>
        saveLicenseClaim(sources, LICENSE(s.a, { license_number: "SYN-Z" })),
    ],
    [
      "area",
      () =>
        requestPracticeArea(
          sources,
          form({ jurisdiction_id: s.a, practice_area_id: s.area }),
        ),
    ],
  ]) {
    assert.deepEqual(await call(), { status: "locked" }, name);
  }
  // DEV-001 release 5 (owner decision register row 31): under review only
  // the headline and biography change; a changed name is refused before any
  // write, and nothing changes.
  const writesBefore = s.world.audit_events.length;
  assert.deepEqual(
    await saveProfileDetails(sources, form({ display_name: "Synthetic" })),
    {
      status: "invalid",
      fieldErrors: {
        display_name: [
          "Your name can't be changed while Rosuno reviews your application.",
        ],
      },
    },
  );
  assert.equal(s.world.audit_events.length, writesBefore);
});

test("M4-A5. insurance claims and profile details: own fields only, validated, and saved only on the database's applied answer", async () => {
  const s = setup();
  const sources = attorneySources(s.world, s.me.authId);
  const saved = await saveInsuranceClaim(
    sources,
    form({
      record: "",
      jurisdiction_id: s.a,
      carrier_name: "Synthetic carrier",
      policy_reference: "",
      coverage_type: "",
      // DEV-001 release 4: the limits are typed as ordinary amounts in the
      // chosen currency and converted to its minor units exactly.
      per_occurrence_limit: "2,500.00",
      aggregate_limit: "",
      currency_code: "xts",
      coverage_from: "2026-01-01",
      coverage_until: "2026-12-31",
    }),
  );
  assert.deepEqual(saved, { status: "saved" });
  const record = s.world.insurance_records.at(-1);
  assert.deepEqual(
    [
      record.attorney_id,
      record.currency_code,
      record.per_occurrence_limit_minor,
      record.aggregate_limit_minor,
    ],
    [s.me.attorneyId, "XTS", 250000, null],
  );
  const missingCurrency = await saveInsuranceClaim(
    sources,
    form({
      record: "",
      jurisdiction_id: s.a,
      carrier_name: "Synthetic",
      per_occurrence_limit: "1",
      currency_code: "",
    }),
  );
  assert.deepEqual(Object.keys(missingCurrency.fieldErrors), ["currency_code"]);
  // DEV-001 release 4: the amount is converted with the currency's own
  // decimal places, exactly, within the same bound as before; anything
  // else is a field error and nothing is saved.
  const before = s.world.insurance_records.length;
  for (const [currency, typed, minor] of [
    ["XTS", "2500.5", 250050],
    ["XTS", "1 000 000", 100000000],
    ["XTS", "0.01", 1],
    ["JPY", "1,000", 1000],
    ["BHD", "1.234", 1234],
    ["XTS", "89999999999.99", 8999999999999],
  ]) {
    assert.deepEqual(
      await saveInsuranceClaim(
        sources,
        form({
          record: "",
          jurisdiction_id: s.a,
          carrier_name: `Synthetic ${typed}`,
          aggregate_limit: typed,
          currency_code: currency,
        }),
      ),
      { status: "saved" },
      typed,
    );
    assert.equal(
      s.world.insurance_records.at(-1).aggregate_limit_minor,
      minor,
      typed,
    );
  }
  const saves = s.world.insurance_records.length;
  assert.equal(saves, before + 6);
  for (const [currency, typed] of [
    ["XTS", "2500.505"],
    ["JPY", "1000.5"],
    ["XTS", "-5"],
    ["XTS", "1e6"],
    ["XTS", "abc"],
    ["XTS", "$100"],
    ["XTS", "90000000000.01"],
    ["XTS", "12345678901234"],
  ]) {
    const refused = await saveInsuranceClaim(
      sources,
      form({
        record: "",
        jurisdiction_id: s.a,
        carrier_name: "Synthetic refused",
        per_occurrence_limit: typed,
        currency_code: currency,
      }),
    );
    assert.equal(refused.status, "invalid", typed);
    assert.deepEqual(
      Object.keys(refused.fieldErrors),
      ["per_occurrence_limit"],
      typed,
    );
  }
  // The old minor-unit field is no longer read.
  await saveInsuranceClaim(
    sources,
    form({
      record: "",
      jurisdiction_id: s.a,
      carrier_name: "Synthetic old field",
      per_occurrence_limit_minor: "250000",
      currency_code: "XTS",
    }),
  );
  assert.equal(
    s.world.insurance_records.at(-1).per_occurrence_limit_minor,
    null,
  );
  assert.equal(s.world.insurance_records.length, saves + 1);
  // The view shows each limit back as the ordinary amount.
  const shown = await resolveProfessionalSetup(sources);
  const first = shown.insurance.find(
    (r) => r.carrierName === "Synthetic carrier",
  );
  assert.deepEqual(
    [
      first.perOccurrenceLimitMinor,
      first.perOccurrenceLimit,
      first.aggregateLimit,
    ],
    ["250000", "2500", ""],
  );
  addEvidence(s.world, "insurance", record);
  assert.deepEqual(
    await saveInsuranceClaim(
      sources,
      form({
        record: record.id,
        jurisdiction_id: s.a,
        carrier_name: "Changed",
      }),
    ),
    { status: "locked" },
  );
  const details = await saveProfileDetails(
    sources,
    form({
      display_name: " Synthetic Name ",
      headline: "",
      bio: "Synthetic bio",
      years_experience: "7",
      profile_state: "approved",
    }),
  );
  assert.deepEqual(details, { status: "saved" });
  const profile = s.world.attorney_profiles.find(
    (p) => p.id === s.me.attorneyId,
  );
  assert.deepEqual(
    [
      profile.display_name,
      profile.headline,
      profile.years_experience,
      profile.profile_state,
    ],
    ["Synthetic Name", null, 7, "applicant"],
  );
  const tooMany = await saveProfileDetails(
    sources,
    form({ years_experience: "81" }),
  );
  assert.deepEqual(Object.keys(tooMany.fieldErrors), ["years_experience"]);
  const repeated = await saveProfileDetails(
    sources,
    form({ display_name: ["one", "two"] }),
  );
  assert.equal(repeated.status, "invalid");
});

test("M4-A6. practice-area requests: request, duplicate, inactive area, withdraw, renew, and no change to a staff decision", async () => {
  const s = setup();
  const sources = attorneySources(s.world, s.me.authId);
  assert.deepEqual(
    await requestPracticeArea(
      sources,
      form({ jurisdiction_id: s.a, practice_area_id: s.area }),
    ),
    { status: "saved" },
  );
  const entry = s.world.practice_area_authorisations.at(-1);
  assert.deepEqual(
    [entry.attorney_id, entry.status, entry.decided_at],
    [s.me.attorneyId, "requested", null],
  );
  const duplicate = await requestPracticeArea(
    sources,
    form({ jurisdiction_id: s.a, practice_area_id: s.area }),
  );
  assert.deepEqual(Object.keys(duplicate.fieldErrors), ["practice_area_id"]);
  const inactive = await requestPracticeArea(
    sources,
    form({ jurisdiction_id: s.a, practice_area_id: s.inactiveArea }),
  );
  assert.deepEqual(Object.keys(inactive.fieldErrors), ["practice_area_id"]);
  assert.deepEqual(
    await changePracticeAreaRequest(
      sources,
      form({ record: entry.id, intent: "withdraw" }),
    ),
    { status: "saved" },
  );
  assert.equal(entry.status, "withdrawn");
  assert.deepEqual(
    await changePracticeAreaRequest(
      sources,
      form({ record: entry.id, intent: "renew" }),
    ),
    { status: "saved" },
  );
  assert.equal(entry.status, "requested");
  // Unknown intents and other attorneys' requests are refused.
  assert.deepEqual(
    await changePracticeAreaRequest(
      sources,
      form({ record: entry.id, intent: "authorise" }),
    ),
    { status: "unavailable" },
  );
  const theirs = addAuthorisation(s.world, s.other.attorneyId, s.a, s.area);
  assert.deepEqual(
    await changePracticeAreaRequest(
      sources,
      form({ record: theirs.id, intent: "withdraw" }),
    ),
    { status: "denied" },
  );
  // A staff decision is never withdrawn or renewed by the attorney.
  const decided = addAuthorisation(s.world, s.me.attorneyId, s.b, s.area, {
    status: "authorised",
    decided_at: "2026-11-01T00:00:00.000000+00:00",
  });
  assert.deepEqual(
    await changePracticeAreaRequest(
      sources,
      form({ record: decided.id, intent: "withdraw" }),
    ),
    { status: "locked" },
  );
  assert.equal(decided.status, "authorised");
});

test("M4-A7. submission asks for review only: it needs the exact intent, imposes no completeness rule, and approves nothing", async () => {
  const s = setup();
  const sources = attorneySources(s.world, s.me.authId);
  const intent = {
    [SUBMIT_APPLICATION_INTENT.field]: SUBMIT_APPLICATION_INTENT.value,
  };
  // An application without any license claim may still be submitted; review
  // staff can return it for more information. (Another attorney is used so
  // the main flow below still starts from the applicant stage.)
  const bare = addAttorney(s.world, 12, "applicant");
  assert.deepEqual(
    await submitApplicationForReview(
      attorneySources(s.world, bare.authId),
      form(intent),
    ),
    { status: "saved" },
  );
  assert.equal(
    s.world.attorney_profiles.find((p) => p.id === bare.attorneyId)
      .profile_state,
    "under_review",
  );
  addLicense(s.world, s.me.attorneyId, s.a);
  assert.deepEqual(
    await submitApplicationForReview(sources, form({ intent: "approve" })),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await submitApplicationForReview(
      sources,
      form({ ...intent, profile_state: "approved" }),
    ),
    { status: "saved" },
  );
  assert.equal(
    s.world.attorney_profiles.find((p) => p.id === s.me.attorneyId)
      .profile_state,
    "under_review",
  );
  const submitted = auditsOf(s.world, "attorney_application_submitted");
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1].after_snapshot, {
    profile_state: "under_review",
  });
  assert.equal(submitted[1].actor_user_id, s.me.userId);
  // A second submission changes nothing.
  assert.deepEqual(await submitApplicationForReview(sources, form(intent)), {
    status: "locked",
  });
  // The other attorney is untouched.
  assert.equal(
    s.world.attorney_profiles.find((p) => p.id === s.other.attorneyId)
      .profile_state,
    "applicant",
  );
});

test("M4-A8. failure semantics: unreadable reads, a refused or failed audit, and unknown or lost answers never report success", async () => {
  const s = setup();
  addLicense(s.world, s.me.attorneyId, s.a);
  const sources = attorneySources(s.world, s.me.authId);
  // The change and its audit row are one transaction: when the audit row
  // cannot be written the database refuses the whole call and nothing is
  // written.
  const licensesBefore = s.world.licenses.length;
  s.world.failures.add("writes.audit");
  assert.deepEqual(
    await saveLicenseClaim(sources, LICENSE(s.b, { license_number: "SYN-A8" })),
    { status: "not-saved" },
  );
  assert.equal(s.world.licenses.length, licensesBefore);
  assert.equal(s.world.audit_events.length, 0);
  s.world.failures.clear();
  // An answer that never arrives is unknown: nothing is claimed.
  s.world.failures.add("writes.saveLicense");
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.b, { license_number: "SYN-A8B" }),
    ),
    { status: "unconfirmed" },
  );
  assert.equal(s.world.licenses.length, licensesBefore);
  s.world.failures.clear();
  // An answer lost after the change committed is unconfirmed too; the
  // change and its one audit row exist together.
  s.world.lost.add("writes.saveLicense");
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.b, { license_number: "SYN-A8L" }),
    ),
    { status: "unconfirmed" },
  );
  s.world.lost.clear();
  const lost = s.world.licenses.find((l) => l.license_number === "SYN-A8L");
  assert.equal(
    s.world.audit_events.filter((e) => e.resource_id === lost.id).length,
    1,
  );
  // A malformed or thrown write answer is never success.
  for (const answer of [
    async () => ({ kind: "outcome", outcome: "saved" }),
    async () => ({ kind: "outcome", outcome: "applied", extra: true }),
    async () => {
      throw new Error("synthetic");
    },
  ]) {
    const odd = attorneySources(s.world, s.me.authId, {
      writes: async () => ({
        ...(await attorneySources(s.world, s.me.authId).writes()),
        saveLicense: answer,
      }),
    });
    assert.deepEqual(
      await saveLicenseClaim(odd, LICENSE(s.b, { license_number: "SYN-ODD" })),
      { status: "unconfirmed" },
    );
  }
  // Without the write boundary nothing is attempted.
  assert.deepEqual(
    await saveLicenseClaim(
      attorneySources(s.world, s.me.authId, { writes: async () => null }),
      LICENSE(s.b, { license_number: "SYN-A8W" }),
    ),
    { status: "unavailable" },
  );
  s.world.failures.add("prov.jurisdictions");
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.b, { license_number: "SYN-A8C" }),
    ),
    { status: "unavailable" },
  );
  assert.equal((await resolveProfessionalSetup(sources)).status, "unavailable");
  s.world.failures.clear();
  s.world.failures.add("reads.licenses");
  assert.equal((await resolveProfessionalSetup(sources)).status, "unavailable");
  s.world.failures.clear();
  // A port that throws or answers malformed data is unreadable.
  const malformed = attorneySources(s.world, s.me.authId, {
    reads: async () => ({
      ...(await attorneySources(s.world, s.me.authId).reads()),
      licensesOf: async () => ({ kind: "rows", rows: [{ id: "x" }] }),
    }),
  });
  assert.equal(
    (await resolveProfessionalSetup(malformed)).status,
    "unavailable",
  );
  assert.equal(
    (await saveLicenseClaim(sources, "not form data")).status,
    "unavailable",
  );
  assert.equal(UNREADABLE.kind, "unreadable");
});

test("M4-A9. an approved attorney may revise presentation fields only; years of experience stays as reviewed, and nothing changes under review", async () => {
  const s = setup("approved");
  const profile = s.world.attorney_profiles.find(
    (p) => p.id === s.me.attorneyId,
  );
  profile.years_experience = 7;
  const sources = attorneySources(s.world, s.me.authId);
  const view = await resolveProfessionalSetup(sources);
  assert.deepEqual(
    [view.editable, view.detailsEditable, view.yearsEditable, view.canSubmit],
    [false, true, false, false],
  );
  assert.deepEqual(
    await saveProfileDetails(
      sources,
      form({
        display_name: "Synthetic Approved",
        headline: "Synthetic headline",
        bio: "Synthetic bio",
      }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(
    [
      profile.display_name,
      profile.headline,
      profile.bio,
      profile.years_experience,
      profile.profile_state,
    ],
    [
      "Synthetic Approved",
      "Synthetic headline",
      "Synthetic bio",
      7,
      "approved",
    ],
  );
  const [revised] = auditsOf(s.world, "attorney_profile_details_revised");
  assert.deepEqual(
    [revised.reason_code, revised.actor_user_id, s.world.audit_events.length],
    ["presentation_only", s.me.userId, 1],
  );
  // A changed years value is refused; the same value is accepted.
  const refused = await saveProfileDetails(
    sources,
    form({ display_name: "X", years_experience: "9" }),
  );
  assert.deepEqual(Object.keys(refused.fieldErrors), ["years_experience"]);
  assert.equal(profile.years_experience, 7);
  assert.deepEqual(
    await saveProfileDetails(
      sources,
      form({ display_name: "Y", years_experience: "7" }),
    ),
    { status: "saved" },
  );
  // DEV-001 release 5 (the owner's directive: approved attorneys declare
  // further licensed jurisdictions): a new licence is a claim for review.
  // DEV-001 (pass 16a corrections, M1): it can be revised while review
  // staff haven't checked it, and stays as recorded once they have.
  assert.deepEqual(await saveLicenseClaim(sources, LICENSE(s.a)), {
    status: "saved",
  });
  const added = s.world.licenses.at(-1);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.a, { record: added.id, license_number: "SYN-REVISED" }),
    ),
    { status: "saved" },
  );
  assert.equal(added.license_number, "SYN-REVISED");
  addEvidence(s.world, "license", added);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      LICENSE(s.a, { record: added.id, license_number: "SYN-REVISED-2" }),
    ),
    { status: "locked" },
  );
  assert.equal(added.license_number, "SYN-REVISED");
  // DEV-001 release 5: under review a changed name is refused and nothing
  // changes; suspended profiles change nothing.
  profile.profile_state = "under_review";
  assert.equal(
    (await saveProfileDetails(sources, form({ display_name: "Z" }))).status,
    "invalid",
  );
  profile.profile_state = "suspended";
  assert.deepEqual(
    await saveProfileDetails(sources, form({ display_name: "Z" })),
    { status: "denied" },
  );
  assert.equal(profile.display_name, "Y");
  // A suspension landing between the application's check and the write is
  // decided by the write function itself, which refuses the change.
  profile.profile_state = "approved";
  s.world.hooks.set("writes.saveProfileDetails", () => {
    profile.profile_state = "suspended";
  });
  const audits = s.world.audit_events.length;
  assert.deepEqual(
    await saveProfileDetails(sources, form({ display_name: "Raced" })),
    { status: "denied" },
  );
  assert.equal(profile.display_name, "Y");
  assert.equal(s.world.audit_events.length, audits);
});
