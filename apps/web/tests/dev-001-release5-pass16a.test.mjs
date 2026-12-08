// DEV-001 release 5, pass 16a (the owner's directive of 2026-11-30):
// "Decline application", corrections after "Request changes", a licence
// added after approval, preparing the profile and fees before approval, the
// applicant's account for review staff, first and last names kept apart,
// the jurisdiction's lifecycle state in listing, booking and Talk Now, and
// insurance entered once for several states. The database side is proven
// by apps/web/tests/dev-001-release5-db-proof.mjs; these are the
// application's own rules, read strictly, and the pages' structure.
// Synthetic data only.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  correctFlaggedClaim,
  resolveProfessionalSetup,
  saveInsuranceClaim,
  saveLicenseClaim,
  saveProfileDetails,
} from "../src/application/attorney-professional.ts";
import { validateRegistrationDetails } from "../src/application/client-registration.ts";
import {
  listingGapsOf,
  READINESS_COLUMNS,
} from "../src/application/listing-readiness.ts";
import { readClaimWithdrawal } from "../src/application/professional-records.ts";
import {
  accountIdentityOf,
  changeProfileStage,
  resolveStaffReview,
} from "../src/application/staff-verification.ts";
import {
  declineOf,
  resolveAccountStanding,
} from "../src/application/workspace-routing.ts";
import { gapText } from "../src/presentation/listing-labels.ts";
import {
  claimStateOf,
  decisionsOf,
  DECISION_LABELS,
  informationAsksOf,
} from "../src/presentation/staff-review-labels.ts";
import {
  addAttorney,
  addEvidence,
  addGrant,
  addInsurance,
  addJurisdiction,
  addLicense,
  addStaff,
  attorneyReadsFor,
  attorneySources,
  attorneyWritesFor,
  auditsOf,
  createWorld,
  form,
  staffReadsFor,
  staffSources,
} from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const repoRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const ID = "00000000-0000-4000-8000-0000000000a1";

// ---------------------------------------------------------------------------
// Decline application
// ---------------------------------------------------------------------------

test("R5-1. the decision bar offers Decline application exactly when the use case offers the decline (under review), with the owner's wording; the staff use case needs the applicant's message and records the decline through the existing stage change", async () => {
  assert.equal(DECISION_LABELS.decline, "Decline application");
  assert.equal("not_approved" in DECISION_LABELS, false);
  const review = decisionsOf({
    stage: "under_review",
    transitions: ["approve", "request_information", "decline"],
    assessments: 0,
    recordable: true,
  });
  assert.deepEqual(
    review.map((d) => [d.key, d.available]),
    [
      ["approve", true],
      ["request_information", true],
      ["decline", true],
      ["determine", false],
    ],
  );
  const approved = decisionsOf({
    stage: "approved",
    transitions: ["suspend"],
    assessments: 0,
    recordable: true,
  });
  const decline = approved.find((d) => d.key === "decline");
  assert.equal(decline.available, false);
  assert.match(decline.reason, /already approved/);
  // Through the use case and the database's own stage rule (the fixture).
  const w = createWorld();
  addJurisdiction(w, 1, "SYN_A");
  const applicant = addAttorney(w, 10, "under_review");
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const sources = staffSources(w, reviewer.authId);
  const missing = await changeProfileStage(
    sources,
    form({ attorney: applicant.attorneyId, intent: "decline", message: "" }),
  );
  assert.equal(missing.status, "invalid");
  assert.deepEqual(Object.keys(missing.fieldErrors), ["message"]);
  const tooLong = await changeProfileStage(
    sources,
    form({
      attorney: applicant.attorneyId,
      intent: "decline",
      message: "x".repeat(1001),
    }),
  );
  assert.equal(tooLong.status, "invalid");
  assert.equal(w.audit_events.length, 0);
  const recorded = await changeProfileStage(
    sources,
    form({
      attorney: applicant.attorneyId,
      intent: "decline",
      message: "Synthetic: the licence could not be matched.",
      note: "Synthetic staff note.",
    }),
  );
  assert.deepEqual(recorded, { status: "recorded" });
  assert.equal(w.attorney_profiles[0].profile_state, "removed");
  const [audit] = auditsOf(w, "attorney_profile_state_changed");
  assert.equal(audit.reason_code, "staff_review_decline");
  assert.deepEqual(audit.after_snapshot, {
    profile_state: "removed",
    message_to_applicant: "Synthetic: the licence could not be matched.",
    staff_note: "Synthetic staff note.",
  });
  // A decision of another stage is locked before anything is sent.
  const again = await changeProfileStage(
    sources,
    form({
      attorney: applicant.attorneyId,
      intent: "decline",
      message: "Again.",
    }),
  );
  assert.deepEqual(again, { status: "locked" });
});

test("R5-2. the record's decision bar draws Decline application as its own confirmed form (a required message the applicant reads, an optional staff note, the decline intent posted to the existing stage change) and the history names the decline", () => {
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(
    record.includes(
      ') : decision.key === "decline" ? (\n      <DeclineDecision attorney={view.attorneyId} />',
    ),
  );
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  const decline = forms.slice(
    forms.indexOf("export function DeclineDecision"),
    forms.indexOf("function StageOutcome"),
  );
  assert.ok(
    decline.includes('<input type="hidden" name="intent" value="decline" />'),
  );
  assert.ok(decline.includes("useForm(changeStage)"));
  assert.ok(decline.includes('name="message"'));
  assert.ok(decline.includes('label="Message to the applicant (required)"'));
  assert.ok(decline.includes("maxLength={1000}"));
  assert.ok(decline.includes("required"));
  assert.ok(decline.includes('name="note"'));
  assert.ok(decline.includes("maxLength={500}"));
  assert.ok(decline.includes("destructive"));
  assert.match(
    forms,
    /decline:\n\s+"The application is declined and the attorney profile is removed\. This is final/,
  );
  const use = codeOf(read("src/application/staff-verification.ts"));
  assert.ok(
    use.includes(
      'decline: Object.freeze({ from: "under_review", to: "removed" }),',
    ),
  );
  assert.ok(use.includes('"Application declined by review staff"'));
});

test("R5-3. a declined application: the standing reads the decline's audit event only for a removed profile on the pages that show it (strictly: one kind, its reason and the message), and the status page says it wasn't approved, when, the staff message, and points to support for questions beside the reapplication placeholder", async () => {
  const row = (at, message, extra = {}) => ({
    id: ID,
    occurred_at: at,
    action_code: "attorney_profile_state_changed",
    reason_code: "staff_review_decline",
    after_snapshot: { profile_state: "removed", message_to_applicant: message },
    ...extra,
  });
  const rows = (list) => ({ kind: "rows", rows: list });
  assert.deepEqual(declineOf(rows([])), { decline: null });
  assert.deepEqual(
    declineOf(
      rows([
        row("2026-11-20T10:00:00Z", "Older."),
        row("2026-11-30T10:00:00Z", "Newest."),
      ]),
    ),
    { decline: { decidedAt: "2026-11-30T10:00:00Z", message: "Newest." } },
  );
  for (const broken of [
    row("2026-11-30T10:00:00Z", "x", { reason_code: "staff_review_remove" }),
    row("2026-11-30T10:00:00Z", "x", {
      action_code: "attorney_information_requested",
    }),
    row("2026-11-30T10:00:00Z", ""),
    row("not a time", "x"),
    { ...row("2026-11-30T10:00:00Z", "x"), extra: true },
  ]) {
    assert.equal(declineOf(rows([broken])), null, JSON.stringify(broken));
  }
  assert.equal(declineOf({ kind: "unreadable" }), null);
  const page = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(page.includes('<Gate title="Application not approved">'));
  assert.ok(page.includes('title="Your application wasn\'t approved"'));
  assert.ok(page.includes("{standing.decline.message}"));
  assert.ok(
    page.includes('<LocalTime at={standing.decline.decidedAt} style="date" />'),
  );
  assert.ok(page.includes("[reapplication — per review policy]"));
  assert.ok(page.includes('href="/contact"'));
  const css = read("app/styles/product-attorney.css");
  assert.match(
    css,
    /\.aw \.aw-gate__body \.rz-ap-decline \{[^}]*white-space: pre-wrap;/,
  );
  const provisioning = read(
    "src/infrastructure/identity/registration-provisioning.ts",
  );
  assert.ok(
    provisioning.includes('.eq("reason_code", "staff_review_decline")'),
  );
});

// ---------------------------------------------------------------------------
// The account for review staff
// ---------------------------------------------------------------------------

test("R5-4. the application's account is read strictly (its own profile, a User id, an email, the names): the registered first and last name, else the display name; anything else is unavailable, and only a global verifier's review asks for it", async () => {
  const good = {
    attorney_id: ID,
    user_id: "00000000-0000-4000-8000-0000000000b2",
    display_name: "Ana Synthetic",
    first_name: "Ana",
    last_name: "Synthetic-Ng",
    email: "ana@synthetic.invalid",
  };
  const rows = (list) => ({ kind: "rows", rows: list });
  assert.deepEqual(accountIdentityOf(rows([good]), ID), {
    status: "ready",
    name: "Ana Synthetic-Ng",
    email: "ana@synthetic.invalid",
  });
  assert.deepEqual(
    accountIdentityOf(
      rows([{ ...good, first_name: null, last_name: null }]),
      ID,
    ),
    { status: "ready", name: "Ana Synthetic", email: "ana@synthetic.invalid" },
  );
  for (const broken of [
    [],
    [good, good],
    [{ ...good, attorney_id: "00000000-0000-4000-8000-0000000000c3" }],
    [{ ...good, email: "" }],
    [{ ...good, extra: 1 }],
    [{ ...good, first_name: 7 }],
  ]) {
    assert.deepEqual(accountIdentityOf(rows(broken), ID), {
      status: "unavailable",
    });
  }
  // Through the review: a global verifier gets the account line's data; a
  // jurisdiction-scoped one never asks.
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const applicant = addAttorney(w, 10, "under_review");
  addLicense(w, applicant.attorneyId, a);
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const asked = [];
  const withAccount = (authId) =>
    staffSources(w, authId, {
      reads: async () => ({
        ...staffReadsFor(w, authId),
        accountIdentityOf: async (attorneyId) => {
          asked.push(attorneyId);
          return rows([{ ...good, attorney_id: attorneyId }]);
        },
      }),
    });
  const review = await resolveStaffReview(
    withAccount(reviewer.authId),
    applicant.attorneyId,
  );
  assert.equal(review.status, "ready");
  assert.deepEqual(review.account, {
    status: "ready",
    name: "Ana Synthetic-Ng",
    email: "ana@synthetic.invalid",
  });
  const scoped = addStaff(w, 31);
  addGrant(w, scoped.userId, { jurisdiction_id: a });
  asked.length = 0;
  const limited = await resolveStaffReview(
    withAccount(scoped.authId),
    applicant.attorneyId,
  );
  assert.equal(limited.status, "ready");
  assert.equal(limited.account, null);
  assert.deepEqual(asked, []);
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(record.includes('"Account",'));
  assert.ok(record.includes("`${account.name} · ${account.email}`"));
  const adapter = read(
    "src/infrastructure/staff/staff-verification-adapter.ts",
  );
  assert.ok(
    adapter.includes(
      'await client.rpc("staff_attorney_account_identity", {\n              p_attorney_id: attorneyId,\n            }),',
    ),
  );
});

// ---------------------------------------------------------------------------
// Corrections after Request changes
// ---------------------------------------------------------------------------

function correctionWorld(state = "applicant") {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const b = addJurisdiction(w, 2, "SYN_B");
  const me = addAttorney(w, 10, state);
  const flagged = addLicense(w, me.attorneyId, a, { license_number: "SYN-F" });
  addEvidence(w, "license", flagged, { discrepancy_flag: true });
  const matching = addLicense(w, me.attorneyId, a, { license_number: "SYN-M" });
  addEvidence(w, "license", matching);
  const policy = addInsurance(w, me.attorneyId, a);
  addEvidence(w, "insurance", policy, { discrepancy_flag: true });
  w.attorney_claim_withdrawals = [];
  const calls = [];
  const sources = attorneySources(w, me.authId, {
    reads: async () => ({
      ...attorneyReadsFor(w, me.authId),
      claimWithdrawalsOf: async (attorneyId) => ({
        kind: "rows",
        rows: w.attorney_claim_withdrawals.filter(
          (row) => row.attorney_id === attorneyId,
        ),
      }),
    }),
    writes: async () => ({
      ...attorneyWritesFor(w, me.authId),
      withdrawFlaggedClaim: async (...args) => {
        calls.push(["withdraw", ...args]);
        return { kind: "outcome", outcome: "applied" };
      },
      replaceFlaggedLicense: async (...args) => {
        calls.push(["replaceLicense", ...args]);
        return { kind: "outcome", outcome: "applied" };
      },
      replaceFlaggedInsurance: async (...args) => {
        calls.push(["replaceInsurance", ...args]);
        return { kind: "outcome", outcome: "applied" };
      },
    }),
  });
  return { w, a, b, me, flagged, matching, policy, calls, sources };
}

test("R5-5. a flagged claim (its latest evidence records a discrepancy) is corrected or withdrawn by the applicant through one fixed write naming the claim and the version read, a corrected licence keeping the same jurisdiction and number included (pass 16d); a claim that matches, is already withdrawn, belongs to someone else, or a profile under review sends nothing", async () => {
  const s = correctionWorld();
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({ kind: "license", record: s.flagged.id, intent: "withdraw" }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(s.calls.at(-1), [
    "withdraw",
    "license",
    s.flagged.id,
    s.flagged.updated_at,
  ]);
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({
        kind: "license",
        record: s.flagged.id,
        intent: "replace",
        jurisdiction_id: s.b,
        license_number: "SYN-CORRECTED",
        license_type: "",
        effective_from: "2019-05-01",
        effective_until: "",
      }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(s.calls.at(-1), [
    "replaceLicense",
    s.flagged.id,
    s.flagged.updated_at,
    {
      jurisdiction_id: s.b,
      license_number: "SYN-CORRECTED",
      license_type: null,
      effective_from: "2019-05-01",
      effective_until: null,
    },
  ]);
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({
        kind: "insurance",
        record: s.policy.id,
        intent: "replace",
        jurisdiction_id: s.a,
        carrier_name: "Synthetic Corrected",
        policy_reference: "",
        coverage_type: "",
        per_occurrence_limit: "",
        aggregate_limit: "",
        currency_code: "",
        coverage_from: "",
        coverage_until: "",
      }),
    ),
    { status: "saved" },
  );
  assert.equal(s.calls.at(-1)[0], "replaceInsurance");
  // DEV-001 (pass 16d; the owner's decision of 2026-12-01): a correction
  // that keeps the same jurisdiction and number is no longer refused before
  // the write: it is sent as the same one fixed write naming the claim and
  // the version read (the database withdraws the flagged claim first and
  // records the corrected one as a new claim for staff to verify).
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({
        kind: "license",
        record: s.flagged.id,
        intent: "replace",
        jurisdiction_id: s.flagged.jurisdiction_id,
        license_number: s.flagged.license_number,
        license_type: "Synthetic corrected type",
        effective_from: "",
        effective_until: "",
      }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(s.calls.at(-1), [
    "replaceLicense",
    s.flagged.id,
    s.flagged.updated_at,
    {
      jurisdiction_id: s.flagged.jurisdiction_id,
      license_number: s.flagged.license_number,
      license_type: "Synthetic corrected type",
      effective_from: null,
      effective_until: null,
    },
  ]);
  const sent = s.calls.length;
  // Not flagged; already withdrawn; malformed; someone else's.
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({ kind: "license", record: s.matching.id, intent: "withdraw" }),
    ),
    { status: "locked" },
  );
  s.w.attorney_claim_withdrawals.push({
    id: "00000000-0000-4000-8000-0000000000d4",
    attorney_id: s.me.attorneyId,
    license_id: s.flagged.id,
    insurance_record_id: null,
    replacement_license_id: null,
    replacement_insurance_record_id: null,
    withdrawn_at: "2026-11-30T10:00:00Z",
  });
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({ kind: "license", record: s.flagged.id, intent: "withdraw" }),
    ),
    { status: "locked" },
  );
  for (const bad of [
    { kind: "discipline", record: s.flagged.id, intent: "withdraw" },
    { kind: "license", record: "not-an-id", intent: "withdraw" },
    { kind: "license", record: s.flagged.id, intent: "delete" },
  ]) {
    assert.deepEqual(await correctFlaggedClaim(s.sources, form(bad)), {
      status: "unavailable",
    });
  }
  const other = addAttorney(s.w, 11, "applicant");
  const theirs = addLicense(s.w, other.attorneyId, s.a);
  addEvidence(s.w, "license", theirs, { discrepancy_flag: true });
  assert.deepEqual(
    await correctFlaggedClaim(
      s.sources,
      form({ kind: "license", record: theirs.id, intent: "withdraw" }),
    ),
    { status: "denied" },
  );
  const review = correctionWorld("under_review");
  assert.deepEqual(
    await correctFlaggedClaim(
      review.sources,
      form({ kind: "license", record: review.flagged.id, intent: "withdraw" }),
    ),
    { status: "locked" },
  );
  assert.equal(s.calls.length, sent);
  assert.equal(review.calls.length, 0);
});

test("R5-6. the professional setup marks what the applicant may correct, keeps a withdrawn claim listed as withdrawn (no longer counted as on file), shows the replacement as corrected, and the steps render the correction with only what is safe to say", async () => {
  const s = correctionWorld();
  const replacement = addLicense(s.w, s.me.attorneyId, s.b, {
    license_number: "SYN-NEW",
  });
  s.w.attorney_claim_withdrawals.push({
    id: "00000000-0000-4000-8000-0000000000d5",
    attorney_id: s.me.attorneyId,
    license_id: s.matching.id,
    insurance_record_id: null,
    replacement_license_id: replacement.id,
    replacement_insurance_record_id: null,
    withdrawn_at: "2026-11-30T10:00:00Z",
  });
  const view = await resolveProfessionalSetup(s.sources);
  assert.equal(view.status, "ready");
  const byNumber = (n) => view.licenses.find((l) => l.licenseNumber === n);
  assert.equal(byNumber("SYN-F").correctable, true);
  assert.equal(byNumber("SYN-F").updatedAt, s.flagged.updated_at);
  assert.equal(byNumber("SYN-M").correctable, false);
  assert.deepEqual(byNumber("SYN-M").withdrawal, {
    withdrawnAt: "2026-11-30T10:00:00Z",
    replacementId: replacement.id,
  });
  assert.equal(byNumber("SYN-NEW").replacesId, s.matching.id);
  assert.equal(view.insurance[0].correctable, true);
  assert.equal(view.nameEditable, true);
  assert.equal(view.canAddClaims, true);
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  // DEV-001 release 6 (pass 17c1) re-pin: each licence's own card holds its
  // correction (a flagged licence) or its edit form.
  assert.ok(page.includes("{license.correctable === true ? (\n"));
  assert.ok(page.includes(".filter((record) => record.correctable === true)"));
  assert.ok(page.includes("[correction wording — per review policy]"));
  assert.ok(page.includes("doesn't match the licensing authority's record."));
  // Never the staff's own evidence summary or reviewer.
  assert.doesNotMatch(page, /evidence_summary|evidenceSummary|retrieved_by/);
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  assert.ok(
    forms.includes('<input type="hidden" name="intent" value="withdraw" />'),
  );
  assert.ok(
    forms.includes('<input type="hidden" name="intent" value="replace" />'),
  );
  assert.ok(
    forms.includes("replacing === undefined ? saveLicense : correctClaim"),
  );
  assert.ok(
    forms.includes("replacing === undefined ? saveInsurance : correctClaim"),
  );
  // The strict withdrawal reader.
  const ok = {
    id: ID,
    attorney_id: ID,
    license_id: ID,
    insurance_record_id: null,
    replacement_license_id: null,
    replacement_insurance_record_id: null,
    withdrawn_at: "2026-11-30T10:00:00Z",
  };
  assert.equal(readClaimWithdrawal(ok).kind, "license");
  for (const broken of [
    { ...ok, insurance_record_id: ID },
    { ...ok, license_id: null },
    { ...ok, replacement_insurance_record_id: ID },
    { ...ok, extra: true },
  ]) {
    assert.equal(readClaimWithdrawal(broken), null, JSON.stringify(broken));
  }
  // The staff side: withdrawn claims say so, take no evidence, and the
  // request for more information offers the correction.
  assert.equal(
    claimStateOf({
      kind: "license",
      evidence: [{ discrepancy: true }],
      withdrawal: { withdrawnAt: "x", replacementId: null },
    }).label,
    "Withdrawn by the applicant",
  );
  assert.equal(
    claimStateOf({
      kind: "insurance",
      evidence: [],
      withdrawal: { withdrawnAt: "x", replacementId: ID },
    }).label,
    "Replaced by the applicant",
  );
  assert.ok(
    informationAsksOf([
      {
        kind: "insurance",
        jurisdiction: "State A",
        evidence: [{ discrepancy: true }],
      },
    ]).includes("Correct or withdraw your insurance · State A"),
  );
  const record = codeOf(read("app/staff/verification/record.tsx"));
  // DEV-001 (pass 18f): the evidence form sits beside each claim still on
  // file (a withdrawn claim takes none), naming only that claim.
  assert.ok(record.includes("{findingsOpen && !withdrawn(record) ? ("));
  assert.equal(
    record.match(/claims=\{\[evidenceClaimOf\(record\)\]\}/g).length,
    1,
  );
  assert.equal(record.match(/<EvidenceForm\b/g).length, 1);
});

// ---------------------------------------------------------------------------
// Preparing before approval; a licence after approval; insurance once
// ---------------------------------------------------------------------------

test("R5-7. under review the headline and biography are saved with the recorded name (a changed name is refused before any write); the editor shows the name and sends only the headline and biography", async () => {
  const w = createWorld();
  addJurisdiction(w, 1, "SYN_A");
  const me = addAttorney(w, 10, "under_review");
  const profile = w.attorney_profiles[0];
  profile.display_name = "Synthetic Submitted";
  profile.years_experience = 7;
  const sources = attorneySources(w, me.authId);
  const view = await resolveProfessionalSetup(sources);
  assert.deepEqual(
    [
      view.detailsEditable,
      view.nameEditable,
      view.yearsEditable,
      view.canAddClaims,
    ],
    [true, false, false, false],
  );
  assert.deepEqual(
    await saveProfileDetails(
      sources,
      form({ headline: "Synthetic headline", bio: "Synthetic biography." }),
    ),
    { status: "saved" },
  );
  assert.deepEqual(
    [
      profile.display_name,
      profile.headline,
      profile.bio,
      profile.years_experience,
    ],
    ["Synthetic Submitted", "Synthetic headline", "Synthetic biography.", 7],
  );
  assert.equal(
    auditsOf(w, "attorney_profile_details_revised")[0].reason_code,
    "presentation_only",
  );
  // DEV-001 release 6 (pass 18a) re-pin: the profile studio shows the name
  // (never sends it unless it is the attorney's to change here) and, once
  // sent, says it is kept as submitted.
  const studio = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(studio.includes("{nameEditable ? ("));
  assert.ok(
    studio.includes("Kept as submitted while Rosuno reviews your application."),
  );
  assert.ok(
    codeOf(read("app/attorney/professional/page.tsx")).includes(
      'personalHref={view.editable ? sectionHref("personal") : null}',
    ),
  );
});

// DEV-001 (pass 16a corrections, M1): an approved attorney now revises a
// claim review staff haven't checked yet (a typo in a claim added after
// approval), under the applicant stage's own rule; a checked one stays locked.
test("R5-8. an approved attorney adds a licence or a policy, and revises one only while staff haven't checked it; a new policy names several of the attorney's jurisdictions, one claim each through the same write, each chosen once and every one allowed", async () => {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const b = addJurisdiction(w, 2, "SYN_B");
  const me = addAttorney(w, 10, "approved");
  const sources = attorneySources(w, me.authId);
  const POLICY = (jurisdictions, extra = {}) =>
    form({
      record: "",
      jurisdiction_id: jurisdictions,
      carrier_name: "Synthetic Carrier",
      policy_reference: "SYN-POL",
      coverage_type: "",
      per_occurrence_limit: "",
      aggregate_limit: "",
      currency_code: "",
      coverage_from: "2026-01-01",
      coverage_until: "2026-12-31",
      ...extra,
    });
  assert.deepEqual(await saveInsuranceClaim(sources, POLICY([a, b])), {
    status: "saved",
  });
  assert.deepEqual(
    w.insurance_records.map((r) => [
      r.jurisdiction_id,
      r.carrier_name,
      r.policy_reference,
    ]),
    [
      [a, "Synthetic Carrier", "SYN-POL"],
      [b, "Synthetic Carrier", "SYN-POL"],
    ],
  );
  assert.equal(auditsOf(w, "attorney_claim_recorded").length, 2);
  for (const bad of [[], [a, a], [a, "00000000-0000-4000-8000-0000000000e9"]]) {
    const refused = await saveInsuranceClaim(sources, POLICY(bad));
    assert.equal(refused.status, "invalid", JSON.stringify(bad));
    assert.deepEqual(Object.keys(refused.fieldErrors), ["jurisdiction_id"]);
  }
  assert.equal(w.insurance_records.length, 2);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      form({
        record: "",
        jurisdiction_id: b,
        license_number: "SYN-B-1",
        license_type: "",
        effective_from: "",
        effective_until: "",
      }),
    ),
    { status: "saved" },
  );
  const added = w.licenses.at(-1);
  // DEV-001: unchecked, so revised (one attorney_claim_revised each).
  assert.deepEqual(
    await saveInsuranceClaim(
      sources,
      POLICY(a, {
        record: w.insurance_records[0].id,
        policy_reference: "SYN-POL-FIXED",
      }),
    ),
    { status: "saved" },
  );
  assert.equal(w.insurance_records[0].policy_reference, "SYN-POL-FIXED");
  const REVISE = (number) =>
    form({
      record: added.id,
      jurisdiction_id: b,
      license_number: number,
      license_type: "",
      effective_from: "",
      effective_until: "",
    });
  assert.deepEqual(await saveLicenseClaim(sources, REVISE("SYN-B-2")), {
    status: "saved",
  });
  assert.equal(added.license_number, "SYN-B-2");
  assert.equal(auditsOf(w, "attorney_claim_revised").length, 2);
  // DEV-001: once staff have recorded evidence, both stay as recorded.
  addEvidence(w, "license", added);
  addEvidence(w, "insurance", w.insurance_records[0]);
  assert.deepEqual(await saveLicenseClaim(sources, REVISE("SYN-B-3")), {
    status: "locked",
  });
  assert.deepEqual(
    await saveInsuranceClaim(
      sources,
      POLICY(a, { record: w.insurance_records[0].id }),
    ),
    { status: "locked" },
  );
  assert.equal(added.license_number, "SYN-B-2");
  assert.equal(w.insurance_records[0].policy_reference, "SYN-POL-FIXED");
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(page.includes('<div id="add-claims">'));
  assert.ok(page.includes('<StickyDisclosure summary="Add a licence">'));
  assert.ok(page.includes('<StickyDisclosure summary="Add insurance">'));
  const compliance = codeOf(read("app/attorney/compliance/page.tsx"));
  assert.ok(compliance.includes('href="/attorney/professional#add-claims"'));
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  // DEV-001 release 6 (pass 17c1) re-pin: the states a policy covers drawn
  // as one row of choices (one level deeper).
  assert.ok(
    forms.includes(
      'name="jurisdiction_id"\n                  value={option.value}',
    ),
  );
});

test("R5-9. fees before approval: the offers page and the status hub say they are prepared now and shown to nobody until the profile is approved and listed; Talk Now still waits for approval", () => {
  const offers = codeOf(read("app/attorney/offers/page.tsx"));
  assert.ok(offers.includes('{view.stage === "approved" ? null : ('));
  assert.ok(
    offers.includes('<Alert tone="information" title="Prepare your fees now">'),
  );
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the status hub's
  // checklist offers fees and hours at every stage, says booking needs them,
  // and keeps Talk Now optional until the attorney is live.
  const status = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(status.includes("<ActivationPanel"));
  const checklist = codeOf(read("src/application/activation-checklist.ts"));
  assert.ok(checklist.includes('"Optional: available once you\'re live."'));
  assert.ok(
    checklist.includes(
      '"Fees and weekly hours are set: clients can book you once you\'re live."',
    ),
  );
  assert.ok(
    checklist.includes(
      '"Not shown to clients: your application must be approved first."',
    ),
  );
});

// ---------------------------------------------------------------------------
// Names; jurisdiction states; the migrations' house rules
// ---------------------------------------------------------------------------

test("R5-10. registration keeps the first and last names as typed (outer white space removed) beside the joined display name, and writes them with the pending User only when given", () => {
  const data = new FormData();
  data.set("first_name", "  Ana María ");
  data.set("last_name", "\tO’Neil-Ng ");
  data.set("agreement", "accepted");
  const valid = validateRegistrationDetails(data);
  assert.equal(valid.ok, true);
  assert.deepEqual(
    [valid.value.displayName, valid.value.firstName, valid.value.lastName],
    ["Ana María O’Neil-Ng", "Ana María", "O’Neil-Ng"],
  );
  const provisioning = read(
    "src/infrastructure/identity/registration-provisioning.ts",
  );
  assert.ok(
    provisioning.includes(
      "...(names === undefined\n              ? {}\n              : { first_name: names.firstName, last_name: names.lastName }),",
    ),
  );
});

// DEV-001 (pass 16a corrections, L3): the paused fact is the readiness
// read's own column now (attorney_listing_readiness, 20261210040000), so
// every page that words the gaps says it, not only the one that read the
// lifecycle state.
test("R5-11. a jurisdiction where Rosuno is paused (restricted or suspended) is its own listing gap, never the waitlist's words", () => {
  const row = {
    jurisdictionId: ID,
    waitlist: false,
    paused: false,
    listed: false,
    namePresentable: true,
    assessment: "eligible",
    factors: [],
    practiceAreas: [],
    publicOffers: 0,
    offeredWindow: false,
  };
  assert.deepEqual(listingGapsOf({ ...row, paused: true }), [
    { kind: "paused" },
  ]);
  assert.deepEqual(listingGapsOf(row), [{ kind: "pending" }]);
  assert.deepEqual(listingGapsOf({ ...row, paused: true, listed: true }), []);
  assert.deepEqual(listingGapsOf({ ...row, waitlist: true }), [
    { kind: "waitlist" },
  ]);
  const text = gapText(
    { kind: "paused" },
    { jurisdiction: "State B", approved: true, licenseNumber: () => null },
  );
  assert.equal(text.title, "Rosuno isn’t taking requests in State B right now");
  assert.equal(text.href, null);
});

test("R5-12. the five migrations follow the house rules: a DEV-001 program header, every security definer pinned to pg_catalog, pg_temp, every new function revoked from public, anon, authenticated and service_role before any grant, no actor argument, aal2 through the existing helpers, and no style or inline HTML in the changed pages", () => {
  const dir = new URL("supabase/migrations/", repoRoot);
  const files = readdirSync(dir).filter((f) => f.startsWith("20261210"));
  assert.deepEqual(files.sort(), [
    "20261210010000_dev_001_application_decline.sql",
    "20261210020000_dev_001_claim_corrections.sql",
    "20261210030000_dev_001_prepare_and_add_licence.sql",
    "20261210040000_dev_001_jurisdiction_marketplace_states.sql",
    "20261210050000_dev_001_account_names_and_staff_identity.sql",
  ]);
  for (const file of files) {
    const text = readFileSync(new URL(file, dir), "utf8");
    assert.match(
      text,
      /^-- DEV-001 engineering program \(WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM\)/,
      file,
    );
    for (const definer of text.matchAll(/security definer\n(set [^\n]+)/g)) {
      assert.equal(definer[1], "set search_path = pg_catalog, pg_temp", file);
    }
    for (const created of text.matchAll(
      /^create function public\.([a-z_]+)\(/gm,
    )) {
      assert.match(
        text,
        new RegExp(
          `revoke all on function public\\.${created[1]}\\([^;]*\\)\\s*from public, anon, authenticated, service_role;`,
        ),
        `${file}: ${created[1]}`,
      );
    }
    assert.doesNotMatch(text, /p_actor|p_user_id|p_staff_id|p_reviewer/, file);
  }
  const corrections = readFileSync(
    new URL("20261210020000_dev_001_claim_corrections.sql", dir),
    "utf8",
  );
  assert.ok(
    corrections.includes(
      "v_profile := public.lock_current_attorney_profile(false);",
    ),
  );
  const identity = readFileSync(
    new URL("20261210050000_dev_001_account_names_and_staff_identity.sql", dir),
    "utf8",
  );
  assert.ok(
    identity.includes(
      "and public.has_manage_attorney_verification_scope(null, false)",
    ),
  );
  for (const page of [
    "app/staff/verification/record.tsx",
    "app/staff/verification/forms.tsx",
    "app/attorney/professional/page.tsx",
    "app/attorney/professional/forms.tsx",
    "app/attorney/application/page.tsx",
    "app/attorney/compliance/page.tsx",
    "app/attorney/offers/page.tsx",
  ]) {
    assert.doesNotMatch(read(page), /style=\{|dangerouslySetInnerHTML/, page);
  }
});

// ---------------------------------------------------------------------------
// DEV-001 (pass 16a corrections): claim bounds, typo fixes after approval
// ---------------------------------------------------------------------------

test("R5-13. a new claim beyond the database's fixed bounds is refused as rate limited and says so in the offers' words; nothing is saved, and a policy for several jurisdictions stops at the bound saying how many were saved", async () => {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const b = addJurisdiction(w, 2, "SYN_B");
  const me = addAttorney(w, 10, "approved");
  for (let n = 0; n < 20; n += 1) {
    addLicense(w, me.attorneyId, a);
  }
  const sources = attorneySources(w, me.authId);
  assert.deepEqual(
    await saveLicenseClaim(
      sources,
      form({
        record: "",
        jurisdiction_id: b,
        license_number: "SYN-B-21",
        license_type: "",
        effective_from: "",
        effective_until: "",
      }),
    ),
    { status: "rate-limited" },
  );
  assert.equal(w.licenses.length, 20);
  assert.equal(auditsOf(w, "attorney_claim_recorded").length, 0);
  for (let n = 0; n < 19; n += 1) {
    addInsurance(w, me.attorneyId, a);
  }
  const several = await saveInsuranceClaim(
    sources,
    form({
      record: "",
      jurisdiction_id: [a, b],
      carrier_name: "Synthetic Carrier",
      policy_reference: "",
      coverage_type: "",
      per_occurrence_limit: "",
      aggregate_limit: "",
      currency_code: "",
      coverage_from: "2026-01-01",
      coverage_until: "2026-12-31",
    }),
  );
  assert.equal(several.status, "invalid");
  assert.match(
    several.fieldErrors.submit[0],
    /^Saved for 1 of 2 jurisdictions\./,
  );
  assert.equal(w.insurance_records.length, 20);
  const forms = codeOf(read("app/attorney/professional/forms.tsx")).replace(
    /\s+/g,
    " ",
  );
  assert.ok(
    forms.includes(
      'case "rate-limited": return ( <Alert tone="warning" title="Too many changes" role="alert"> You have reached the number of licences or insurance policies that can be added for now. Nothing was saved. Try again later. </Alert>',
    ),
  );
});

test("R5-14. after approval a licence or policy staff haven't checked is marked correctable and the Public profile offers its Edit form beside Add a licence; a checked one, one with a recorded status, and anything under review is not; the listing gap's paused fact is the readiness read's own column", async () => {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const me = addAttorney(w, 10, "approved");
  const unchecked = addLicense(w, me.attorneyId, a);
  const checked = addLicense(w, me.attorneyId, a);
  addEvidence(w, "license", checked);
  const observed = addLicense(w, me.attorneyId, a, {
    reported_status: "synthetic-active",
  });
  const policy = addInsurance(w, me.attorneyId, a);
  const view = await resolveProfessionalSetup(attorneySources(w, me.authId));
  assert.equal(view.status, "ready");
  assert.equal(view.editable, false);
  const editableOf = (rows) =>
    Object.fromEntries(rows.map((row) => [row.id, row.editable]));
  assert.deepEqual(editableOf(view.licenses), {
    [unchecked.id]: true,
    [checked.id]: false,
    [observed.id]: false,
  });
  assert.deepEqual(editableOf(view.insurance), { [policy.id]: true });
  w.attorney_profiles[0].profile_state = "under_review";
  const review = await resolveProfessionalSetup(attorneySources(w, me.authId));
  assert.ok(review.licenses.every((license) => license.editable === false));
  assert.ok(review.insurance.every((record) => record.editable === false));
  const page = codeOf(read("app/attorney/professional/page.tsx")).replace(
    /\s+/g,
    " ",
  );
  const block = page.slice(
    page.indexOf('<div id="add-claims">'),
    page.indexOf('<StickyDisclosure summary="Add a licence">'),
  );
  assert.ok(
    block.includes(
      "Until Rosuno has checked a licence or policy, you can correct it here.",
    ),
  );
  assert.ok(
    block.includes(
      "{view.licenses .filter((license) => license.editable) .map((license) => ( <Disclosure key={license.id} summary={`Edit ${license.jurisdiction} · ${license.licenseNumber}`} > <LicenseForm jurisdictions={view.jurisdictions} license={license} />",
    ),
  );
  assert.ok(
    block.includes(
      "{view.insurance .filter((record) => record.editable) .map((record) => ( <Disclosure key={record.id} summary={`Edit ${record.carrierName} · ${record.jurisdiction}`} > <InsuranceForm jurisdictions={view.jurisdictions} currencies={currencyOptions()} record={record} />",
    ),
  );
  // DEV-001 release 6 (pass 18a) re-pin: the listing gaps (the paused fact
  // among them) are worded by the activation facts from the readiness read.
  assert.ok(
    codeOf(read("src/presentation/activation-facts.ts")).includes(
      "for (const gap of listingGapsOf(row)) {",
    ),
  );
  assert.doesNotMatch(page, /paused=\{/);
  assert.deepEqual(READINESS_COLUMNS.slice(0, 3), [
    "jurisdiction_id",
    "waitlist",
    "paused",
  ]);
});

// ---------------------------------------------------------------------------
// DEV-001 (pass 16d; the owner's decision of 2026-12-01): a corrected licence
// that keeps the same licence number
// ---------------------------------------------------------------------------

test("R5-15. a corrected licence may keep the same number (pass 16d): the correction form says so and that Rosuno checks it again, with no refusal before the write; the staff record names the withdrawn licence a correction replaces, linked to its row, and says (same number) only when the jurisdiction and number are the same, while the withdrawn licence stays listed as withdrawn with its evidence and takes none; and the fixture's licence key mirrors the database (the holder reuses their own withdrawn number; anyone else's number, withdrawn or not, and a second claim on file are refused)", async () => {
  // The correction form.
  const forms = codeOf(read("app/attorney/professional/forms.tsx")).replace(
    /\s+/g,
    " ",
  );
  assert.ok(
    forms.includes(
      "Change what was wrong. If the licence number itself was right, keep it: Rosuno will check the corrected licence again before it counts. The licence it replaces stays on your application as withdrawn.",
    ),
  );
  // DEV-001 release 6 (pass 17c1) re-pin: the compact admission row keeps
  // only the correction's own hint.
  assert.ok(
    forms.includes(
      'hint={ replacing === undefined ? undefined : "You can keep the same number." }',
    ),
  );
  assert.doesNotMatch(
    read("src/application/attorney-professional.ts"),
    /SAME_LICENSE_NUMBER|if the number itself is right/,
  );
  // The staff record's read: a same-number correction, and a correction
  // that keeps the number in another jurisdiction (not the same licence).
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const b = addJurisdiction(w, 2, "SYN_B");
  const applicant = addAttorney(w, 10, "under_review");
  const withdrawnSame = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-SAME",
  });
  addEvidence(w, "license", withdrawnSame, { discrepancy_flag: true });
  const correctedSame = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-SAME",
  });
  const withdrawnElsewhere = addLicense(w, applicant.attorneyId, a, {
    license_number: "SYN-MOVED",
  });
  addEvidence(w, "license", withdrawnElsewhere, { discrepancy_flag: true });
  const correctedElsewhere = addLicense(w, applicant.attorneyId, b, {
    license_number: "SYN-MOVED",
  });
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const withdrawal = (n, from, to) => ({
    id: `00000000-0000-4000-8000-0000000000e${n}`,
    attorney_id: applicant.attorneyId,
    license_id: from.id,
    insurance_record_id: null,
    replacement_license_id: to.id,
    replacement_insurance_record_id: null,
    withdrawn_at: "2026-12-01T10:00:00Z",
  });
  const withdrawals = [
    withdrawal(1, withdrawnSame, correctedSame),
    withdrawal(2, withdrawnElsewhere, correctedElsewhere),
  ];
  const review = await resolveStaffReview(
    staffSources(w, reviewer.authId, {
      reads: async () => ({
        ...staffReadsFor(w, reviewer.authId),
        claimWithdrawalsOf: async (attorneyId) => ({
          kind: "rows",
          rows: withdrawals.filter((row) => row.attorney_id === attorneyId),
        }),
      }),
    }),
    applicant.attorneyId,
  );
  assert.equal(review.status, "ready");
  const byId = new Map(review.records.map((record) => [record.id, record]));
  const facts = (record) => [
    record.replacesId,
    record.replacesSameNumber,
    record.withdrawal,
    record.evidence.length,
    record.canRecordFinding,
  ];
  assert.deepEqual(facts(byId.get(correctedSame.id)), [
    withdrawnSame.id,
    true,
    null,
    0,
    true,
  ]);
  assert.deepEqual(facts(byId.get(withdrawnSame.id)), [
    null,
    false,
    { withdrawnAt: "2026-12-01T10:00:00Z", replacementId: correctedSame.id },
    1,
    false,
  ]);
  assert.deepEqual(facts(byId.get(correctedElsewhere.id)), [
    withdrawnElsewhere.id,
    false,
    null,
    0,
    true,
  ]);
  assert.equal(
    claimStateOf(byId.get(withdrawnSame.id)).label,
    "Replaced by the applicant",
  );
  // The record's rows: the corrected claim names the withdrawn one, linked
  // to its row; the withdrawn one names its replacement the same way.
  const record = codeOf(read("app/staff/verification/record.tsx")).replace(
    /\s+/g,
    " ",
  );
  assert.ok(
    record.includes(
      'return record === undefined ? ( unseen ) : ( <a className="st-link" href={`#finding-${record.id}`}> {claimTitleOf(record)} </a> );',
    ),
  );
  assert.ok(
    record.includes(
      '{"Corrects the withdrawn "} {claimLink(record.replacesId, "claim")} {record.replacesSameNumber === true ? " (same number). Check it again like any new claim." : ". Check it like any new claim."}',
    ),
  );
  assert.ok(
    record.includes(
      '{". Replaced by "} {claimLink( record.withdrawal.replacementId, "another claim", )} {"; kept on the record with its evidence."}',
    ),
  );
  assert.ok(record.includes("id={`finding-${record.id}`}"));
  assert.doesNotMatch(record, /Corrected claim, replacing/);
  // The fixture's licence key, as the database keeps it (20261211010000).
  const f = createWorld();
  const j = addJurisdiction(f, 1, "SYN_A");
  const holder = addAttorney(f, 10, "applicant");
  const other = addAttorney(f, 11, "applicant");
  const gone = addLicense(f, holder.attorneyId, j, { license_number: "SYN-W" });
  addLicense(f, holder.attorneyId, j, { license_number: "SYN-LIVE" });
  f.attorney_claim_withdrawals = [
    {
      id: "00000000-0000-4000-8000-0000000000e3",
      attorney_id: holder.attorneyId,
      license_id: gone.id,
      insurance_record_id: null,
      replacement_license_id: null,
      replacement_insurance_record_id: null,
      withdrawn_at: "2026-12-01T10:00:00Z",
    },
  ];
  const claim = (number) =>
    form({
      record: "",
      jurisdiction_id: j,
      license_number: number,
      license_type: "",
      effective_from: "",
      effective_until: "",
    });
  for (const number of ["SYN-W", "SYN-LIVE"]) {
    assert.deepEqual(
      await saveLicenseClaim(attorneySources(f, other.authId), claim(number)),
      { status: "not-saved" },
      number,
    );
  }
  assert.deepEqual(
    await saveLicenseClaim(attorneySources(f, holder.authId), claim("SYN-W")),
    { status: "saved" },
  );
  assert.deepEqual(
    await saveLicenseClaim(attorneySources(f, holder.authId), claim("SYN-W")),
    { status: "not-saved" },
  );
  assert.equal(
    f.licenses.filter((row) => row.license_number === "SYN-W").length,
    2,
  );
});

test("R5-16. the same-number correction migration follows the house rules: a DEV-001 program header naming the owner's decision, every security definer pinned to pg_catalog, pg_temp, every new function revoked from public, anon, authenticated and service_role, no actor argument, and both replaced functions identical to their 20261210020000 definitions but for the marked DEV-001 release 5 (pass 16d) lines", () => {
  const dir = new URL("supabase/migrations/", repoRoot);
  const files = readdirSync(dir).filter((f) => f.startsWith("20261211"));
  assert.deepEqual(files, [
    "20261211010000_dev_001_same_number_licence_correction.sql",
  ]);
  const text = readFileSync(new URL(files[0], dir), "utf8");
  assert.match(
    text,
    /^-- DEV-001 engineering program \(WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM\)/,
  );
  assert.ok(
    text
      .replace(/\n-- /g, " ")
      .includes(
        '"A corrected licence may retain the same licence number, provided the correction is appropriately reviewed and historical records are preserved."',
      ),
  );
  const definers = [...text.matchAll(/security definer\n(set [^\n]+)/g)];
  assert.equal(definers.length, 3);
  for (const definer of definers) {
    assert.equal(definer[1], "set search_path = pg_catalog, pg_temp");
  }
  const created = [...text.matchAll(/^create function public\.([a-z_]+)\(/gm)];
  assert.deepEqual(
    created.map((m) => m[1]),
    [
      "license_withdrawal_guard",
      "license_withdrawal_recorded",
      "license_number_exclusivity",
    ],
  );
  for (const [, name] of created) {
    assert.match(
      text,
      new RegExp(
        `revoke all on function public\\.${name}\\(\\)\\s*from public, anon, authenticated, service_role;`,
      ),
      name,
    );
    assert.doesNotMatch(text, new RegExp(`grant [^;]*${name}`), name);
  }
  assert.doesNotMatch(text, /p_actor|p_user_id|p_staff_id|p_reviewer/);
  // Both replaced functions: the earlier definition plus only the marked
  // lines (each marked block is a "-- DEV-001 release 5 (pass 16d)" comment
  // and the lines it introduces, listed exactly here).
  const earlier = readFileSync(
    new URL("20261210020000_dev_001_claim_corrections.sql", dir),
    "utf8",
  );
  const definition = (source, name, head) => {
    const start = source.indexOf(`${head} function public.${name}(`);
    assert.ok(start >= 0, `${name} in ${head}`);
    return source.slice(start, source.indexOf("$function$;", start) + 11);
  };
  const added = {
    attorney_flagged_claim_withdraw: [
      "  -- DEV-001 release 5 (pass 16d): the licence's withdrawal marker, when the correction set it first, and the instant\n  -- the audit event is recorded (the withdrawal's own instant, or now when the correction marked the claim first, so\n  -- the event still follows the corrected claim's attorney_claim_recorded event).\n  v_marked timestamptz;\n  v_recorded timestamptz;\n",
      "    -- DEV-001 release 5 (pass 16d): the licence leaves the licence key, marked with the withdrawal's instant.\n    select l.withdrawn_at into v_marked from public.licenses as l where l.id = p_record_id;\n    if v_marked is null then\n      update public.licenses as l set withdrawn_at = v_time where l.id = p_record_id;\n    else\n      v_time := v_marked;\n    end if;\n",
      "  -- DEV-001 release 5 (pass 16d).\n  v_recorded := case when v_marked is null then v_time else clock_timestamp() end;\n",
    ],
    attorney_replace_flagged_license: [
      "    -- DEV-001 release 5 (pass 16d): the flagged claim leaves the licence key first, so the corrected claim may keep\n    -- its jurisdiction and number; a refused insert undoes the mark with it, and attorney_flagged_claim_withdraw below\n    -- records the withdrawal with this instant.\n    update public.licenses as l set withdrawn_at = clock_timestamp() where l.id = p_license_id;\n",
    ],
  };
  // The one changed line, marked on the line above it.
  const changed = [
    [
      "    -- DEV-001 release 5 (pass 16d): recorded at v_recorded (before: v_time).\n    null, v_jurisdiction, v_recorded\n",
      "    null, v_jurisdiction, v_time\n",
    ],
  ];
  for (const [name, blocks] of Object.entries(added)) {
    let replaced = definition(text, name, "create or replace");
    for (const block of blocks) {
      assert.equal(replaced.split(block).length, 2, `${name}: ${block}`);
      replaced = replaced.replace(block, "");
    }
    if (name === "attorney_flagged_claim_withdraw") {
      for (const [now, before] of changed) {
        assert.equal(replaced.split(now).length, 2, `${name}: ${now}`);
        replaced = replaced.replace(now, before);
      }
    }
    assert.doesNotMatch(replaced, /DEV-001 release 5 \(pass 16d\)/, name);
    assert.equal(
      replaced.replace("create or replace function", "create function"),
      definition(earlier, name, "create"),
      name,
    );
  }
});
