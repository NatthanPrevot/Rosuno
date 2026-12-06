// DEV-001 release 4 (pass 15a): the staff application review as the owner's
// design draws it (Applications & verification: the queue with its record
// panel, the one evidence form, the information request and the decision
// bar), and the shared helpers it introduced (codes in words and from names,
// the US state list, the record reference, local date-and-time fields).
//
// Synthetic test data only (the M4 fixture world); nothing is written
// anywhere but that in-memory world.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  claimOf,
  evidenceSubmissionOf,
  EVIDENCE_RESULT_SUMMARIES,
  informationRequestOf,
  recordVerificationEvidence,
  requestApplicantInformation,
  resolveStaffQueue,
  resolveStaffReview,
  submissionOf,
} from "../src/application/staff-verification.ts";
import {
  codeFromName,
  codeShapeOk,
  humanizeCode,
  referenceOf,
  searchRegions,
  US_REGIONS,
} from "../src/presentation/code-labels.ts";
import {
  localFieldOf,
  utcFieldOf,
} from "../src/presentation/local-datetime.ts";
import {
  claimStateOf,
  decisionsOf,
  informationAsksOf,
  QUEUE_COLUMNS,
  QUEUE_TAB_LABELS,
  QUEUE_TAB_ORDER,
  queueStatusOf,
  waitingText,
} from "../src/presentation/staff-review-labels.ts";
import {
  addAttorney,
  addAuthorisation,
  addGrant,
  addJurisdiction,
  addLicense,
  addPracticeArea,
  addStaff,
  auditsOf,
  createWorld,
  staffSources,
  stamp,
} from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

const ID = "3f2a91c0-1b2c-4d3e-8f40-0123456789ab";

function fields(entries) {
  const data = new FormData();
  for (const [name, value] of entries) {
    data.append(name, value);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

test("R15A-1. codes in words, codes from names, the code shape and the record reference", () => {
  assert.equal(humanizeCode("client_statement"), "Client statement");
  assert.equal(humanizeCode("LAUNCH_REVIEW"), "Launch review");
  assert.equal(humanizeCode("counsel-review.done"), "Counsel review done");
  assert.equal(humanizeCode("Already plain words"), "Already plain words");
  assert.equal(
    codeFromName("Landlord & tenant", "lower", 64),
    "landlord_and_tenant",
  );
  assert.equal(codeFromName("  Café   Rights! ", "upper", 32), "CAFE_RIGHTS");
  assert.equal(codeFromName("New York", "upper", 32), "NEW_YORK");
  assert.equal(
    codeFromName("a".repeat(40) + " b", "lower", 32),
    "a".repeat(32),
  );
  assert.equal(codeFromName("ab_ cd", "lower", 3), "ab");
  assert.equal(codeFromName("!!!", "lower", 64), "");
  assert.ok(codeShapeOk("landlord_and_tenant", "lower", 2, 64));
  assert.ok(!codeShapeOk("1099_issues", "lower", 2, 64));
  assert.ok(codeShapeOk("NY", "upper", 2, 32));
  assert.ok(!codeShapeOk("N", "upper", 2, 32));
  assert.ok(!codeShapeOk("ny", "upper", 2, 32));
  assert.equal(referenceOf(ID), "3F2A-91C0");
  assert.equal(referenceOf("not-an-id"), "not-an-id");
});

test("R15A-2. the US list: the fifty states, DC and the five inhabited territories, factual names and USPS codes only, searchable by name or code", () => {
  assert.equal(US_REGIONS.length, 56);
  assert.equal(US_REGIONS.filter((r) => r.type === "State").length, 50);
  assert.deepEqual(
    US_REGIONS.filter((r) => r.type !== "State").map((r) => r.code),
    ["AS", "DC", "GU", "MP", "PR", "VI"],
  );
  assert.equal(new Set(US_REGIONS.map((r) => r.code)).size, 56);
  assert.ok(US_REGIONS.every((r) => /^[A-Z]{2}$/.test(r.code)));
  assert.ok(Object.isFrozen(US_REGIONS));
  assert.deepEqual(
    searchRegions("york").map((r) => r.code),
    ["NY"],
  );
  assert.deepEqual(
    searchRegions("tx").map((r) => r.name),
    ["Texas"],
  );
  assert.equal(searchRegions("").length, 56);
  assert.equal(searchRegions("zz").length, 0);
  // A typing aid only: the list module holds no lifecycle, launch,
  // eligibility or policy value.
  assert.doesNotMatch(
    codeOf(read("src/presentation/code-labels.ts")),
    /live|launch|eligib|waitlist|staged|policy|fee/i,
  );
});

test("R15A-3. a local date-and-time field posts the UTC minute the server already reads, and back", () => {
  const local = "2026-12-01T09:30";
  const utc = utcFieldOf(local);
  assert.match(utc, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(
    new Date(`${utc}:00Z`).getTime(),
    new Date(2026, 11, 1, 9, 30).getTime(),
  );
  assert.equal(localFieldOf(`${utc}:00Z`), local);
  assert.equal(utcFieldOf(""), "");
  assert.equal(utcFieldOf("2026-02-30T10:00"), "");
  assert.equal(utcFieldOf("tomorrow"), "");
  assert.equal(localFieldOf("nonsense"), "");
});

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

test("R15A-4. the queue's tabs and columns in plain words, a row's status (a returned application says so), and the wait", () => {
  // DEV-001 release 6 (pass 18a) re-pin: and "Approved — not listed"
  // (LIFECYCLE 1.7), right after Approved.
  assert.deepEqual(QUEUE_TAB_ORDER, [
    "all",
    "under_review",
    "applicant",
    "approved",
    "unlisted",
    "suspended",
  ]);
  assert.deepEqual(
    QUEUE_TAB_ORDER.map((tab) => QUEUE_TAB_LABELS[tab]),
    [
      "All",
      "Under review",
      "With the applicant",
      "Approved",
      "Approved — not listed",
      "Suspended",
    ],
  );
  assert.deepEqual(
    [...QUEUE_COLUMNS],
    [
      "Applicant",
      "Jurisdictions",
      "Practice areas",
      "Submitted",
      "Waiting",
      "Status",
    ],
  );
  assert.equal(
    queueStatusOf("applicant", true, "2026-11-01T00:00:00Z").label,
    "More information needed",
  );
  assert.equal(
    queueStatusOf("applicant", false, null).label,
    "Not submitted yet",
  );
  assert.equal(
    queueStatusOf("under_review", false, null).label,
    "Under review",
  );
  assert.equal(queueStatusOf(null, false, null).label, "Records in your scope");
  const at = "2026-11-30T12:00:00Z";
  assert.equal(waitingText("2026-11-30T11:30:00Z", at), "Less than an hour");
  assert.equal(waitingText("2026-11-30T07:00:00Z", at), "5 hours");
  assert.equal(waitingText("2026-11-29T11:00:00Z", at), "1 day");
  assert.equal(waitingText("2026-11-28T11:00:00Z", at), "2 days");
  assert.equal(waitingText("2026-12-01T00:00:00Z", at), null);
  assert.equal(waitingText("nope", at), null);
});

function queueWorld() {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const area = addPracticeArea(w, 1);
  const waiting = addAttorney(w, 10, "under_review", {
    display_name: "Synthetic Waiting",
  });
  addLicense(w, waiting.attorneyId, a);
  addAuthorisation(w, waiting.attorneyId, a, area);
  const returned = addAttorney(w, 11, "applicant", {
    display_name: "Synthetic Returned",
  });
  const submitted = stamp(w.now - 3 * 86_400_000);
  w.audit_events.push(
    {
      resource_type: "attorney_profile",
      resource_id: waiting.attorneyId,
      occurred_at: submitted,
      action_code: "attorney_application_submitted",
      after_snapshot: { profile_state: "under_review" },
    },
    {
      resource_type: "attorney_profile",
      resource_id: returned.attorneyId,
      occurred_at: stamp(w.now - 5 * 86_400_000),
      action_code: "attorney_application_submitted",
      after_snapshot: { profile_state: "under_review" },
    },
    {
      resource_type: "attorney_profile",
      resource_id: returned.attorneyId,
      occurred_at: stamp(w.now - 4 * 86_400_000),
      action_code: "attorney_information_requested",
      after_snapshot: { profile_state: "applicant" },
    },
  );
  addAttorney(w, 12, "applicant", { display_name: "Synthetic Draft" });
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  return { w, a, area, waiting, returned, submitted, reviewer };
}

test("R15A-5. the queue answers each tab's count, each row's jurisdictions and practice areas by name, its latest submission and whether it was returned, all read under the reviewer's own session", async () => {
  const { w, waiting, returned, submitted, reviewer } = queueWorld();
  const view = await resolveStaffQueue(
    staffSources(w, reviewer.authId),
    undefined,
    "all",
  );
  assert.equal(view.status, "ready");
  // DEV-001 release 6 (pass 18a) re-pin: and the approved profiles listed
  // nowhere (part of Approved, not added to All).
  assert.deepEqual(view.counts, {
    under_review: 1,
    applicant: 2,
    approved: 0,
    unlisted: 0,
    suspended: 0,
    all: 3,
  });
  const row = view.entries.find((e) => e.attorneyId === waiting.attorneyId);
  assert.deepEqual(row.jurisdictions, ["Synthetic SYN_A"]);
  assert.deepEqual(row.practiceAreas, ["Synthetic area 1"]);
  assert.equal(row.submittedAt, submitted);
  assert.equal(row.waitingSince, submitted);
  assert.equal(row.returned, false);
  const back = view.entries.find((e) => e.attorneyId === returned.attorneyId);
  assert.equal(back.returned, true);
  assert.equal(back.waitingSince, null);
  assert.ok(w.calls.includes("queueStageCounts"));
  // The name search narrows the counts the same way.
  const searched = await resolveStaffQueue(
    staffSources(w, reviewer.authId),
    undefined,
    "all",
    "Draft",
  );
  assert.equal(searched.counts.all, 1);
  // A reviewer without access sees nothing, and a jurisdiction-scoped one
  // gets no counts (its queue lists records, not profiles).
  const scoped = addStaff(w, 31);
  addGrant(w, scoped.userId, { jurisdiction_id: w.jurisdictions[0].id });
  const scopedView = await resolveStaffQueue(staffSources(w, scoped.authId));
  assert.equal(scopedView.status, "ready");
  assert.equal(scopedView.counts, null);
  // Without the two optional reads the queue still answers, saying so.
  const sources = staffSources(w, reviewer.authId);
  const bare = await resolveStaffQueue({
    ...sources,
    reads: async () => {
      const reads = { ...(await sources.reads()) };
      delete reads.queueStageCounts;
      delete reads.authorisationsOfAttorneys;
      return reads;
    },
  });
  assert.equal(bare.status, "ready");
  assert.equal(bare.counts, null);
  assert.ok(bare.entries.every((e) => e.practiceAreas === null));
});

test("R15A-6. a submission is the latest one in the profile's own history, and a request for more information after it marks the application returned", () => {
  const row = (at, action) => ({
    occurred_at: at,
    action_code: action,
    after_snapshot: {},
  });
  assert.deepEqual(
    submissionOf([
      row("2026-11-01T00:00:00Z", "attorney_application_submitted"),
      row("2026-11-03T00:00:00Z", "attorney_application_submitted"),
      row("2026-11-02T00:00:00Z", "attorney_information_requested"),
    ]),
    { submittedAt: "2026-11-03T00:00:00Z", returned: false },
  );
  assert.equal(
    submissionOf([
      row("2026-11-01T00:00:00Z", "attorney_application_submitted"),
      row("2026-11-02T00:00:00Z", "attorney_information_requested"),
    ]).returned,
    true,
  );
  assert.deepEqual(submissionOf([]), { submittedAt: null, returned: false });
  assert.equal(submissionOf([{ occurred_at: "x" }]), null);
});

// ---------------------------------------------------------------------------
// The one evidence form
// ---------------------------------------------------------------------------

test("R15A-7. the one evidence form maps onto the existing finding field for field: the claim's kind and record, the source type and method of the chosen source, when it was checked, the reference, the result as the outcome, the summary (the result in words when empty) and the claim's own status", () => {
  const claim = `license:${ID}`;
  const mapped = evidenceSubmissionOf(
    fields([
      ["claim", claim],
      ["source_kind", "official_record"],
      ["result", "matches"],
      ["source_reference", "Register entry 42"],
      ["checked_at", "2026-11-30T15:00"],
      ["observed_status", "synthetic-active"],
      ["summary", ""],
      ["source_uri", ""],
      ["evidence_digest", ""],
      // Not the licence's: never copied.
      ["discipline_status", "ignored"],
    ]),
  );
  assert.equal(mapped.kind, "finding");
  assert.deepEqual(Object.fromEntries(mapped.form.entries()), {
    subject_kind: "license",
    record: ID,
    source_type: "Official record",
    source_reference: "Register entry 42",
    verification_method: "Looked up by hand",
    retrieved_at: "2026-11-30T15:00",
    source_uri: "",
    evidence_digest: "",
    evidence_summary: EVIDENCE_RESULT_SUMMARIES.matches,
    outcome: "consistent",
    observed_status: "synthetic-active",
  });
  for (const [result, outcome] of [
    ["discrepancy", "discrepancy"],
    ["not_found", "discrepancy"],
  ]) {
    const other = evidenceSubmissionOf(
      fields([
        ["claim", `discipline:${ID}`],
        ["source_kind", "other"],
        ["result", result],
        ["source_reference", "Regulator entry"],
        ["checked_at", "2026-11-30T15:00"],
        ["summary", "Seen at the regulator."],
        ["discipline_status", "synthetic-cleared"],
        ["resolved_at", "2026-01-02"],
      ]),
    );
    assert.equal(other.form.get("outcome"), outcome);
    assert.equal(other.form.get("evidence_summary"), "Seen at the regulator.");
    assert.equal(other.form.get("source_type"), "Other source");
    assert.equal(other.form.get("discipline_status"), "synthetic-cleared");
    assert.equal(other.form.get("resolved_at"), "2026-01-02");
    assert.equal(other.form.get("observed_status"), null);
  }
});

test("R15A-8. the couldn't-be-consulted result is the existing source-unavailable change (its note only); an uploaded document is the source itself; unknown choices are field errors", () => {
  const unavailable = evidenceSubmissionOf(
    fields([
      ["claim", `insurance:${ID}`],
      ["source_kind", "official_record"],
      ["result", "unavailable"],
      ["source_reference", "ignored"],
      ["summary", "The register was offline."],
    ]),
  );
  assert.equal(unavailable.kind, "unavailable");
  assert.deepEqual(Object.fromEntries(unavailable.form.entries()), {
    subject_kind: "insurance",
    record: ID,
    note: "The register was offline.",
  });
  const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "a.pdf", {
    type: "application/pdf",
  });
  const upload = evidenceSubmissionOf(
    fields([
      ["claim", `license:${ID}`],
      ["source_kind", "uploaded_document"],
      ["result", "matches"],
      ["source_reference", "typed but ignored"],
      ["checked_at", "2026-11-30T15:00"],
      ["artifact", file],
    ]),
  );
  assert.equal(upload.kind, "finding");
  assert.equal(upload.form.get("source_type"), "");
  assert.equal(upload.form.get("source_reference"), "");
  assert.equal(upload.form.get("verification_method"), "Document review");
  assert.ok(upload.form.get("artifact") instanceof File);
  const missing = evidenceSubmissionOf(
    fields([
      ["claim", `license:${ID}`],
      ["source_kind", "uploaded_document"],
      ["result", "matches"],
    ]),
  );
  assert.equal(missing.kind, "invalid");
  assert.deepEqual(Object.keys(missing.state.fieldErrors), ["artifact"]);
  const bad = evidenceSubmissionOf(
    fields([
      ["claim", "license:not-an-id"],
      ["source_kind", "uploaded_artifact"],
      ["result", "consistent"],
    ]),
  );
  assert.equal(bad.kind, "invalid");
  assert.deepEqual(Object.keys(bad.state.fieldErrors).sort(), [
    "claim",
    "result",
    "source_kind",
  ]);
  assert.equal(
    claimOf(`practice_area_authorisation:${ID}`).kind,
    "practice_area_authorisation",
  );
  assert.equal(claimOf(`profile:${ID}`), null);
  assert.equal(claimOf(null), null);
});

test("R15A-9. through the use case, the one form writes exactly the existing finding (one evidence row and its audit, the licence's reported status from the policy's choice), and the unavailable result writes only its audit note", async () => {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  const applicant = addAttorney(w, 10, "under_review");
  const license = addLicense(w, applicant.attorneyId, a);
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const sources = staffSources(w, reviewer.authId);
  const state = await recordVerificationEvidence(
    sources,
    fields([
      ["claim", `license:${license.id}`],
      ["source_kind", "official_record"],
      ["result", "matches"],
      ["source_reference", "Synthetic register entry"],
      ["checked_at", new Date(w.now - 60_000).toISOString().slice(0, 16)],
      ["observed_status", "synthetic-active"],
      ["summary", ""],
    ]),
  );
  assert.deepEqual(state, { status: "recorded" });
  assert.equal(w.verification_evidence.length, 1);
  assert.equal(w.verification_evidence[0].source_type, "Official record");
  assert.equal(
    w.verification_evidence[0].verification_method,
    "Looked up by hand",
  );
  assert.equal(w.verification_evidence[0].discrepancy_flag, false);
  assert.equal(license.reported_status, "synthetic-active");
  assert.equal(auditsOf(w, "verification_evidence_recorded").length, 1);
  const unavailable = await recordVerificationEvidence(
    sources,
    fields([
      ["claim", `license:${license.id}`],
      ["source_kind", "official_record"],
      ["result", "unavailable"],
      ["summary", "The register did not answer."],
    ]),
  );
  assert.deepEqual(unavailable, { status: "recorded" });
  assert.equal(w.verification_evidence.length, 1);
  assert.equal(auditsOf(w, "verification_source_unavailable").length, 1);
  // A reviewer without access is refused by the same use case.
  const none = addStaff(w, 31);
  const refused = await recordVerificationEvidence(
    staffSources(w, none.authId),
    fields([
      ["claim", `license:${license.id}`],
      ["source_kind", "official_record"],
      ["result", "matches"],
      ["source_reference", "x"],
      ["checked_at", new Date(w.now - 60_000).toISOString().slice(0, 16)],
    ]),
  );
  assert.equal(refused.status, "denied");
  assert.equal(w.verification_evidence.length, 1);
});

// ---------------------------------------------------------------------------
// The information request and the decisions
// ---------------------------------------------------------------------------

test("R15A-10. the information request's standard items come from the claims, and the ticked items, something else and the message compose the one message of the existing request for more information", async () => {
  // DEV-001 release 4 (pass 15c; the owner's directive): only what the
  // applicant can act on in the application today: a claim with no evidence
  // recorded can be corrected, insurance added when none is on file, and the
  // profile completed. Document asks (good standing, declarations page,
  // discipline detail) are not offered: the applicant can't upload or reply.
  const records = [
    {
      kind: "license",
      jurisdiction: "State A",
      title: "License 1",
      evidence: [],
    },
    {
      kind: "license",
      jurisdiction: "State A",
      title: "License 2",
      evidence: [],
    },
    {
      kind: "license",
      jurisdiction: "State B",
      title: "License 3",
      evidence: [],
    },
    {
      kind: "insurance",
      jurisdiction: "State A",
      title: "Insurance",
      evidence: [],
    },
  ];
  assert.deepEqual(informationAsksOf(records), [
    "Check and correct your licence details · State A",
    "Check and correct your licence details · State B",
    "Check and correct your insurance details · State A",
    "Check and correct your personal information: the name shown to clients and your years in practice", // DEV-001
  ]);
  // A claim with evidence recorded can't be changed by the applicant, so it
  // is not offered; without insurance, adding it is; a discipline record
  // offers nothing the applicant can do. DEV-001 release 5
  // (20261210020000): a claim whose latest evidence records a discrepancy
  // can now be corrected or withdrawn by the applicant, so that is offered.
  assert.deepEqual(
    informationAsksOf([
      {
        kind: "license",
        jurisdiction: "State A",
        title: "License 1",
        evidence: [{ discrepancy: true }],
      },
      {
        kind: "discipline",
        jurisdiction: "State A",
        title: "Discipline",
        evidence: [],
      },
    ]),
    [
      "Correct or withdraw your licence · State A",
      "Add your professional liability insurance",
      "Check and correct your personal information: the name shown to clients and your years in practice", // DEV-001
    ],
  );
  // DEV-001 release 5: evidence that matches offers nothing, and a claim
  // already withdrawn is never offered again.
  assert.deepEqual(
    informationAsksOf([
      {
        kind: "license",
        jurisdiction: "State A",
        title: "License 1",
        evidence: [{ discrepancy: false }],
      },
      {
        kind: "insurance",
        jurisdiction: "State B",
        title: "Insurance",
        evidence: [{ discrepancy: true }],
        withdrawal: {
          withdrawnAt: "2026-11-30T10:00:00Z",
          replacementId: null,
        },
      },
    ]),
    [
      "Check and correct your personal information: the name shown to clients and your years in practice", // DEV-001
    ],
  );
  for (const ask of informationAsksOf(records)) {
    assert.doesNotMatch(ask, /certificate|declarations|discipline|upload/i);
  }
  const composed = informationRequestOf(
    fields([
      ["attorney", ID],
      ["ask", "Check and correct your licence details · State A"],
      ["ask", "Add your professional liability insurance"],
      ["ask_other", "A photo ID"],
      ["ask_message", "Thanks — please reply this week."],
    ]),
  );
  assert.ok(composed instanceof FormData);
  assert.equal(composed.get("intent"), "request_information");
  assert.equal(composed.get("attorney"), ID);
  assert.equal(
    composed.get("message"),
    "Please:\n- Check and correct your licence details · State A\n- Add your professional liability insurance\n- A photo ID\n\nThanks — please reply this week.",
  );
  const only = informationRequestOf(
    fields([
      ["attorney", ID],
      ["ask_message", "Please check your licence number."],
    ]),
  );
  assert.equal(only.get("message"), "Please check your licence number.");
  const empty = informationRequestOf(fields([["attorney", ID]]));
  assert.equal(empty.status, "invalid");
  assert.deepEqual(Object.keys(empty.fieldErrors), ["ask"]);
  // Through the use case: the existing request for more information,
  // returning the application to the applicant with the composed message.
  const w = createWorld();
  addJurisdiction(w, 1, "SYN_A");
  const applicant = addAttorney(w, 10, "under_review");
  const reviewer = addStaff(w, 30);
  addGrant(w, reviewer.userId);
  const state = await requestApplicantInformation(
    staffSources(w, reviewer.authId),
    fields([
      ["attorney", applicant.attorneyId],
      ["ask", "Add your professional liability insurance"],
    ]),
  );
  assert.deepEqual(state, { status: "recorded" });
  assert.equal(w.attorney_profiles[0].profile_state, "applicant");
  const audit = auditsOf(w, "attorney_information_requested");
  assert.equal(audit.length, 1);
  assert.equal(
    audit[0].after_snapshot.message_to_applicant,
    "Please:\n- Add your professional liability insurance",
  );
});

test("R15A-11. the decision bar offers only the use case's own stage changes; every other decision is not available with its reason", () => {
  const byKey = (decisions) =>
    Object.fromEntries(decisions.map((d) => [d.key, d]));
  // DEV-001 release 5 (20261210010000; the owner's directive "Approve
  // application. Request changes. Decline application."): "Decline
  // application" replaces the disabled "Not approved"; it is available
  // exactly when the use case offers the decline from the stage.
  const review = byKey(
    decisionsOf({
      stage: "under_review",
      transitions: ["approve", "request_information", "decline"],
      assessments: 1,
      recordable: true,
    }),
  );
  assert.deepEqual(Object.keys(review), [
    "approve",
    "request_information",
    "decline",
    "determine",
  ]);
  assert.equal(review.approve.available, true);
  assert.equal(review.request_information.available, true);
  assert.equal(review.determine.available, true);
  assert.equal(review.decline.available, true);
  assert.equal(review.decline.label, "Decline application");
  assert.equal(review.decline.reason, null);
  const notOffered = byKey(
    decisionsOf({
      stage: "under_review",
      transitions: ["approve", "request_information"],
      assessments: 1,
      recordable: true,
    }),
  );
  assert.equal(notOffered.decline.available, false);
  assert.equal(typeof notOffered.decline.reason, "string");
  const returned = byKey(
    decisionsOf({
      stage: "applicant",
      transitions: [],
      assessments: 0,
      recordable: true,
    }),
  );
  assert.equal(returned.approve.available, false);
  assert.match(returned.approve.reason, /with the applicant/);
  // DEV-001 release 5: a returned application can't be declined until it is
  // submitted again.
  assert.equal(returned.decline.available, false);
  assert.match(returned.decline.reason, /with the applicant/);
  assert.match(returned.determine.reason, /No jurisdiction in your scope/);
  const approved = byKey(
    decisionsOf({
      stage: "approved",
      transitions: ["suspend"],
      assessments: 1,
      recordable: false,
    }),
  );
  assert.equal(approved.suspend.available, true);
  assert.equal(approved.approve.available, false);
  assert.match(approved.determine.reason, /environment record/);
  const scoped = byKey(
    decisionsOf({
      stage: null,
      transitions: [],
      assessments: 1,
      recordable: true,
    }),
  );
  assert.match(scoped.approve.reason, /all jurisdictions/);
  assert.equal(scoped.suspend, undefined);
  assert.equal(
    claimStateOf({ kind: "license", evidence: [], status: null }).label,
    "Claimed · no evidence yet",
  );
  assert.equal(
    claimStateOf({
      kind: "license",
      evidence: [{ discrepancy: true }],
      status: null,
    }).label,
    "Discrepancy recorded",
  );
  assert.equal(
    claimStateOf({
      kind: "practice_area_authorisation",
      evidence: [],
      status: "requested",
    }).label,
    "Waiting for a decision",
  );
});

test("R15A-12. the review answers the submission from the history and the policy's discipline statuses for the form; the page structure: one evidence form posting recordEvidence, a decision bar whose blocked decisions are described, the record panel from ?record= through the review's own use case", async () => {
  const { w, waiting, reviewer } = queueWorld();
  const review = await resolveStaffReview(
    staffSources(w, reviewer.authId),
    waiting.attorneyId,
  );
  assert.equal(review.status, "ready");
  assert.equal(review.submission.returned, false);
  assert.ok(review.submission.submittedAt !== null);
  assert.ok(Object.hasOwn(review.assessments[0], "disciplineStatuses"));
  assert.match(review.asOf, /^\d{4}-\d{2}-\d{2}T/);
  const forms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.equal(forms.match(/useForm\(recordEvidence\)/g).length, 1);
  assert.equal(
    forms.match(/<form action=\{formAction\} className="st-evform"/g).length,
    1,
  );
  for (const name of [
    "claim",
    "source_kind",
    "result",
    "source_reference",
    "summary",
    "source_uri",
    "evidence_digest",
  ]) {
    assert.ok(forms.includes(`name="${name}"`), name);
  }
  assert.ok(forms.includes('name="checked_at"'));
  assert.doesNotMatch(
    forms,
    /useForm\(recordFinding\)|useForm\(recordUnavailableSource\)/,
  );
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.equal(record.match(/<EvidenceForm\b/g).length, 1);
  assert.ok(record.includes("<DecisionBar"));
  assert.doesNotMatch(record, /<Table\b|FindingForm|SourceUnavailableForm/);
  const bar = read("src/presentation/staff-record.tsx");
  assert.match(
    bar,
    /aria-disabled="true"\n\s+aria-describedby=\{`\$\{id\}-\$\{action\.key\}`\}/,
  );
  const queue = codeOf(read("app/staff/verification/page.tsx"));
  assert.ok(
    queue.includes(
      "await resolveStaffReview(STAFF_VERIFICATION_SOURCES, open);",
    ),
  );
  for (const file of [
    "app/staff/verification/page.tsx",
    "app/staff/verification/record.tsx",
    "app/staff/verification/forms.tsx",
    "src/presentation/staff-record.tsx",
    "src/presentation/record-reference.tsx",
    "src/presentation/local-datetime-field.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
});
