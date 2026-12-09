// DEV-001 release 6 staging fixes (found during hosted Staging testing of
// release 6). Fixture-only checks (synthetic data) of:
// - D2: the staff jurisdiction page reads each policy as the marketplace
//   resolves it: the mode-bound policies' new outcomes (no active
//   regulatory mode, two active modes) are worded, and "Who can be booked"
//   is read and counted as the platform-wide version; the database side is
//   proven by tests/dev-001-release6-staging-fixes-db-proof.mjs;
// - D3: a weekly availability rule added without a first date starts today
//   in the rule's own time zone, never on the UTC date (an evening rule in
//   Arizona was stored as starting the next day).
// D1 (a server module taking a value from a "use client" module) is guarded
// by tests/dev-001-client-boundary.test.mjs.
// - H1: the staff policy pages (/staff/policies and every /staff/approvals
//   tab) and the verification pages read every jurisdiction's Regulatory
//   Modes and scope in one batched read each, so the number of database
//   calls no longer grows with the number of jurisdictions, and the
//   capability answer is asked once per render; the two batched functions
//   are proven by tests/dev-001-release6-staging-fixes-db-proof.mjs.
// - M1: a scheduled Request's response deadline is its Hold's expiry (the
//   instant that ends it), proven on a disposable database by the same
//   proof; the review no longer promises the whole window when the held
//   time starts sooner.
// - M2, L6 and L8 (layout): the client nav's visually hidden "pending" word
//   is contained by its nav item (no sideways overflow at 390 px), the
//   client workspace's placeholders wrap (768 px), and the staff client
//   list shows its creation time in full (1440 px).
// - M3: the booking's "Send request" runs only the payment step's checkout
//   job before it answers; the new Request's other jobs (its notifications)
//   run after the response, in the matter's own after-response drain, so the
//   client never waits for them; job_claim_for_matter_of_type is proven by
//   tests/dev-001-release6-staging-fixes-db-proof.mjs.
// - Staff search (the owner's decision of 2026-12-07): the staff client and
//   attorney searches are the database's, over the whole authorized list
//   (staff_clients_search, staff_profile_stage_search), with the search text
//   trimmed and bounded and the pages carrying it; the functions (gates,
//   literal matching, refusals) are proven by the same DB proof.
// - D4: after a staff-assisted authenticator reset ended every session, an
//   old session's token still verifies but the provider says its session no
//   longer exists; the account read reports that as signed out, so the
//   security page sends the user to sign in (and back there, where the
//   recovery step is shown) instead of "Sign-in security unavailable".
// - Step-up return (L5): a stopped page's query travels with its checked
//   path (stepUpQueryOf, stepUpTargetOf; tests/step-up.test.mjs S2-A4b and
//   S2-A5), so /attorney/schedule?section=preview is returned to as asked.
// - F18 (the owner's decision): a confirmed refund notifies the client in-app
//   and by email; the email says the amount, currency and scope read at send
//   time and links the client's payment record (the database side is proven
//   by the DB proof's NOT-1 and NOT-2).
// - D5: the staff authenticator-reset page names an attorney without a
//   profile name by their account email (as the account strip does).
// - D-B (the owner's decision of 2026-12-07: require a match): a booking's
//   legal matter must be in a practice area the attorney is approved for in
//   the jurisdiction; the database refuses anything else
//   (20261220090000_dev_001_booking_matter_match, proven by the DB proof's
//   MAT-1 to MAT-4); the selection offers only matching open matters, the
//   sign-in continuation never attaches one that does not match
//   (tests/dev-001-release5-pass16e.test.mjs P16E-4), and the review lets
//   the client change the legal matter.
// - F5: a legal matter created in the booking's selection step goes on to
//   the review; the step is not drawn again asking which matter it is for.
// - F16: a Request that ended without a decision says how it ended in its
//   timeline.
// - F17: the authenticator-reset page's check choices name their time in
//   the viewer's zone, as the page says; the replacement-link email names
//   the expiry's zone in full.
// - Calendar date: the schedule's calendar (the dashboard's open times and
//   Blackouts over the next 14 days) starts on the attorney's own date, as
//   D3 does for a rule's first date, not on the UTC date.
// - F12: the staff member page makes its reads in two rounds after the
//   caller's own checks, not five one after another.
// - F6 (the owner's decision of 2026-12-07: consistent, automatic and
//   accurate time zones): an attorney's preferred time zone (the browser's
//   saved once by default, changeable on the schedule page, never rewriting
//   the hours) is the zone their workspace shows times in; daylight saving
//   comes from IANA zones only (a 9:00 rule stays 9:00 across both changes,
//   no hour twice or missing, MST/MDT named, Arizona without DST); the
//   database side is proven by the DB proof's TZ-1 to TZ-4.

import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  CALENDAR_DAYS,
  CALENDAR_READ_DAYS,
  chooseTimeZone,
  createAvailabilityRule,
  displayZoneOf,
  localToday,
  preferredZoneOf,
  replaceWeeklyHours,
  resolveAttorneySchedule,
  resolvePreferredZone,
  ruleZoneOf,
  zonedInstant,
} from "../src/application/attorney-schedule.ts";
import { zoneShortName } from "../src/application/zone-clock.ts";
import {
  isJobScope,
  JOB_DONE,
  matterOf,
} from "../src/application/job-worker.ts";
import { staffSearchOf } from "../src/application/administration-workspace.ts";
import {
  stepUpPathOf,
  stepUpQueryOf,
} from "../src/application/session-assurance.ts";
import {
  confirmedAccountOf,
  SIGN_IN_REQUIRED,
  UNAVAILABLE,
} from "../src/application/professional-identity.ts";
import {
  emailMessageOf,
  refundEmailDetailsOf,
  refundLineOf,
} from "../src/application/notifications.ts";
import { createRequestAccountSource } from "../src/infrastructure/professional/professional-request-client.ts";
import { createDiscoveryReads } from "../src/infrastructure/discovery/discovery-adapter.ts";
import { requestMessage } from "../src/presentation/request-labels.ts";
import { roomStateText } from "../src/presentation/consultation-labels.ts";
import { replacementLinkMessage } from "../src/infrastructure/staff/recovery-delivery.ts";
import {
  resolveMemberCapabilities,
  resolvePolicyWorkspace,
} from "../src/application/staff-configuration.ts";
import { createAdministrationReads } from "../src/infrastructure/staff/operations-adapter.ts";
import { resolveStaffQueue } from "../src/application/staff-verification.ts";
import {
  runDueJobsAfterResponse,
  runDueJobsInline,
} from "../src/infrastructure/jobs/job-worker-adapter.ts";
import {
  policyOutcomeLabel,
  policyOutcomeNote,
} from "../src/presentation/catalog-labels.ts";

import * as configuration from "./configuration-fixtures.mjs";
import * as verification from "./m4-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");

// --- D2 ----------------------------------------------------------------------

const policy = (outcome) =>
  Object.freeze({
    typeCode: "payment_flow",
    scope: "jurisdiction",
    outcome,
    readable: true,
    versionId: null,
    versionLabel: null,
    status: null,
    developmentOnly: null,
    effectiveFrom: null,
    parameters: null,
  });

test("D2. a mode-bound policy with no active regulatory mode reads Not decided, with two active modes Conflict, each with its own note", () => {
  assert.deepEqual(policyOutcomeLabel(policy("regulatory_mode_unavailable")), {
    label: "Not decided",
    tone: "neutral",
  });
  assert.deepEqual(policyOutcomeLabel(policy("regulatory_mode_conflict")), {
    label: "Conflict",
    tone: "error",
  });
  assert.match(
    policyOutcomeNote(policy("regulatory_mode_unavailable")),
    /No regulatory mode is active here/,
  );
  assert.match(
    policyOutcomeNote(policy("regulatory_mode_conflict")),
    /More than one regulatory mode is active here/,
  );
  // An unknown outcome still reads as undetermined, never as decided.
  assert.equal(
    policyOutcomeLabel(policy("environment_mismatch")).label,
    "Could not be determined",
  );
});

test("D2. the jurisdiction page reads and counts Who can be booked as the platform-wide version, never per jurisdiction", () => {
  const page = read("app/staff/catalogs.tsx");
  assert.ok(page.includes('["bookability", "platform"],'));
  assert.ok(
    page.includes('policy={policyOf(management, "bookability", "platform")}'),
  );
  assert.ok(
    !page.includes('policyOf(management, "bookability", "jurisdiction")'),
  );
  for (const type of [
    "eligibility",
    "fee",
    "payment_flow",
    "scheduling",
    "referral",
  ]) {
    assert.ok(page.includes(`["${type}", "jurisdiction"],`), type);
  }
  const migration = read(
    "../../supabase/migrations/20261220010000_dev_001_staff_policy_selection_modes.sql",
  );
  assert.ok(migration.includes("('bookability', true, 7)"));
  assert.ok(
    migration.includes("public.payment_regulatory_mode(p_jurisdiction, v_now)"),
  );
});

// --- D3 ----------------------------------------------------------------------

const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const RULE = "11111111-1111-4111-8111-111111111111";
// Sunday 6 December 2026, 8:30 PM in Arizona (UTC-7): already 7 December in
// UTC.
const EVENING_IN_ARIZONA = Date.parse("2026-12-07T03:30:00Z");
const UNREADABLE = Object.freeze({ kind: "unreadable" });
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

function world(now, rules = []) {
  const calls = [];
  const sources = Object.freeze({
    session: { currentSubject: async () => SUBJECT },
    attorney: {
      contextsOf: async () => ["attorney"],
      principalOf: async () => ({ contexts: ["attorney"], stage: "approved" }),
    },
    reads: async () => ({
      calendar: async () => ({ kind: "rows", rows: [] }),
      activeRules: async () => ({ kind: "rows", rows: rules }),
      blackoutsEndingAfter: async () => ({ kind: "rows", rows: [] }),
      instantStatus: async () => ({ kind: "rows", rows: [] }),
    }),
    writes: async () =>
      Object.fromEntries(
        ["createRule", "deactivateRule", "createBlackout"].map((name) => [
          name,
          async (...args) => {
            calls.push([name, ...args]);
            return name === "createRule"
              ? answer("created", RULE)
              : name === "deactivateRule"
                ? answer("deactivated")
                : UNREADABLE;
          },
        ]),
      ),
    clock: () => now,
  });
  return { sources, calls };
}

function form(entries) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

test("D3. today is the date in the rule's time zone; the UTC date only without a usable zone", () => {
  assert.equal(localToday(EVENING_IN_ARIZONA, "America/Phoenix"), "2026-12-06");
  assert.equal(localToday(EVENING_IN_ARIZONA, "UTC"), "2026-12-07");
  assert.equal(localToday(EVENING_IN_ARIZONA, null), "2026-12-07");
  assert.equal(localToday(EVENING_IN_ARIZONA, "Not/AZone"), "2026-12-07");
  // East of UTC the local date can be ahead of the UTC date.
  assert.equal(
    localToday(Date.parse("2026-12-06T12:30:00Z"), "Pacific/Kiritimati"),
    "2026-12-07",
  );
});

test("D3. a weekly rule added on a December 6 evening in Arizona without a first date starts on December 6, the attorney's date", async () => {
  const { sources, calls } = world(EVENING_IN_ARIZONA);
  const state = await createAvailabilityRule(
    sources,
    form({
      kind: "recurring",
      timezone: "America/Phoenix",
      weekday: "7",
      start_time: "18:00",
      end_time: "23:00",
      effective_from: "",
      effective_until: "",
    }),
  );
  assert.deepEqual(state, { status: "outcome", outcome: "rule_created" });
  assert.deepEqual(calls, [
    [
      "createRule",
      {
        kind: "recurring",
        timezone: "America/Phoenix",
        weekday: 7,
        date: null,
        startTime: "18:00",
        endTime: "23:00",
        effectiveFrom: "2026-12-06",
        effectiveUntil: null,
      },
    ],
  ]);
});

test("D3. replacing a weekday's hours carries a first date already past to the attorney's today, not the UTC date", async () => {
  const { sources, calls } = world(EVENING_IN_ARIZONA, [
    {
      id: RULE,
      rule_kind: "recurring",
      timezone_name: "America/Phoenix",
      weekday: 7,
      specific_date: null,
      local_start_time: "09:00:00",
      local_end_time: "12:00:00",
      effective_from: "2026-11-17",
      effective_until: null,
      created_at: "2026-11-17T10:00:00+00:00",
    },
  ]);
  const state = await replaceWeeklyHours(
    sources,
    form({
      rule: RULE,
      weekday: "7",
      timezone: "America/Phoenix",
      start_time: "18:00",
      end_time: "23:00",
    }),
  );
  assert.deepEqual(state, { status: "outcome", outcome: "hours_saved" });
  assert.equal(calls[0][0], "createRule");
  assert.equal(calls[0][1].effectiveFrom, "2026-12-06");
  assert.deepEqual(calls[1], ["deactivateRule", RULE]);
});

// --- H1 ----------------------------------------------------------------------

// A staging world with n jurisdictions, each with one Regulatory Mode (the
// first a development mode), a global and a jurisdiction-scoped policy
// holder.
function policyWorld(n) {
  const world = configuration.createWorld();
  world.deployment_environment = {
    environment_class: "staging",
    project_ref: configuration.PROJECT_REF,
  };
  configuration.addPolicyType(world, "eligibility");
  world.regulatory_modes = [];
  const ids = [];
  for (let i = 1; i <= n; i += 1) {
    const id = configuration.addJurisdiction(world, i, `SYN_${i}`);
    ids.push(id);
    world.regulatory_modes.push({
      id: configuration.idOf(7, i),
      jurisdiction_id: id,
      code: i === 1 ? "DEV_SYN_1" : `MODE_${i}`,
      name: `Synthetic mode ${i}`,
      status: i === 1 ? "development_configuration" : "synthetic",
      active_from: configuration.stamp(world.now - 86_400_000),
      active_until: null,
      approval_status: i === 1 ? "development_configuration" : "synthetic",
    });
  }
  const admin = configuration.addStaff(world, 10);
  configuration.grant(world, admin.userId, "manage_policy_configuration");
  const scoped = configuration.addStaff(world, 11);
  for (const id of ids.slice(0, 3)) {
    configuration.grant(world, scoped.userId, "manage_policy_configuration", {
      jurisdiction_id: id,
    });
  }
  return { world, ids, admin, scoped };
}

async function workspaceCalls(n, who) {
  const s = policyWorld(n);
  s.world.calls.length = 0;
  const view = await resolvePolicyWorkspace(
    configuration.configurationSources(s.world, s[who].authId),
  );
  return { s, view, calls: [...s.world.calls] };
}

test("H1. the policy workspace makes the same number of reads for 3 and for 60 jurisdictions, with no per-jurisdiction mode or capability call", async () => {
  for (const who of ["admin", "scoped"]) {
    const small = await workspaceCalls(3, who);
    const large = await workspaceCalls(60, who);
    assert.equal(small.view.status, "ready", who);
    assert.equal(large.view.status, "ready", who);
    assert.equal(large.calls.length, small.calls.length, who);
    assert.equal(
      large.calls.filter((c) => c.startsWith("reads.regulatoryModesOf:"))
        .length,
      0,
      who,
    );
    assert.equal(
      large.calls.filter((c) => c.startsWith("reads.regulatoryModesOfMany:"))
        .length,
      1,
      who,
    );
    // Only the global and any-scope questions; never one per jurisdiction.
    assert.ok(
      large.calls
        .filter((c) => c.startsWith("scope:"))
        .every((c) => c.includes(":null:")),
      who,
    );
    assert.equal(
      large.calls.filter((c) => c.startsWith("reads.capabilityJurisdictions:"))
        .length,
      who === "scoped" ? 1 : 0,
      who,
    );
  }
});

test("H1. the batched reads answer what the per-jurisdiction reads answered: scopes, modes and the one development target", async () => {
  const admin = await workspaceCalls(60, "admin");
  assert.equal(admin.view.scopes.length, 61);
  assert.equal(admin.view.regulatoryModes.length, 60);
  assert.equal(admin.view.developmentTest.jurisdictionId, admin.s.ids[0]);
  assert.equal(
    admin.view.developmentTest.regulatoryModeLabel,
    "Synthetic mode 1 (DEV_SYN_1)",
  );
  const scoped = await workspaceCalls(60, "scoped");
  assert.deepEqual(
    scoped.view.scopes.map((o) => o.value),
    scoped.s.ids.slice(0, 3),
  );
  assert.deepEqual(
    scoped.view.regulatoryModes.map((o) => o.value),
    [1, 2, 3].map((i) => configuration.idOf(7, i)),
  );
  // A failed scope read refuses the page (fails closed), and a failed mode
  // read offers no mode and no development target.
  const failing = policyWorld(5);
  failing.world.failures.add("reads.capabilityJurisdictions");
  assert.equal(
    (
      await resolvePolicyWorkspace(
        configuration.configurationSources(
          failing.world,
          failing.scoped.authId,
        ),
      )
    ).status,
    "unavailable",
  );
  const noModes = policyWorld(5);
  noModes.world.failures.add("reads.regulatoryModesOfMany");
  const view = await resolvePolicyWorkspace(
    configuration.configurationSources(noModes.world, noModes.admin.authId),
  );
  assert.equal(view.status, "ready");
  assert.deepEqual(view.regulatoryModes, []);
  assert.equal(view.developmentTest, null);
});

test("L3. more Regulatory Modes than the batched read's 1000-row bound are all offered: a list the bound may have cut is asked again in halves, never shown as no modes", async () => {
  const s = policyWorld(30);
  for (const [index, jurisdictionId] of s.ids.entries()) {
    for (let k = 1; k <= 40; k += 1) {
      s.world.regulatory_modes.push({
        id: configuration.idOf(8, index * 100 + k),
        jurisdiction_id: jurisdictionId,
        code: `EXTRA_${index}_${k}`,
        name: `Synthetic extra mode ${index}.${k}`,
        status: "synthetic",
        active_from: configuration.stamp(s.world.now - 86_400_000),
        active_until: null,
        approval_status: "synthetic",
      });
    }
  }
  s.world.calls.length = 0;
  const view = await resolvePolicyWorkspace(
    configuration.configurationSources(s.world, s.admin.authId),
  );
  assert.equal(view.status, "ready");
  // 30 jurisdictions with 41 modes each: 1230 rows, over the bound.
  assert.equal(view.regulatoryModes.length, 30 * 41);
  const batched = s.world.calls.filter((c) =>
    c.startsWith("reads.regulatoryModesOfMany:"),
  );
  assert.ok(batched.length > 1, String(batched.length));
  // Under the bound, one read as before (H1).
  const small = await workspaceCalls(60, "admin");
  assert.equal(
    small.calls.filter((c) => c.startsWith("reads.regulatoryModesOfMany:"))
      .length,
    1,
  );
});

test("H1. the verification queue asks a jurisdiction-scoped reviewer's scope in one read, whatever the number of jurisdictions", async () => {
  const counts = [];
  for (const n of [2, 60]) {
    const world = verification.createWorld();
    const ids = [];
    for (let i = 1; i <= n; i += 1) {
      ids.push(verification.addJurisdiction(world, i, `SYN_${i}`));
    }
    const scoped = verification.addStaff(world, 31);
    verification.addGrant(world, scoped.userId, { jurisdiction_id: ids[0] });
    world.calls.length = 0;
    const view = await resolveStaffQueue(
      verification.staffSources(world, scoped.authId),
    );
    assert.equal(view.status, "ready", String(n));
    assert.deepEqual(
      world.calls.filter((c) => c.startsWith("scope")),
      ["scope:null", `scopes:${n}`],
    );
    counts.push(world.calls.length);
  }
  assert.equal(counts[0], counts[1]);
});

test("H1. the staff configuration sources answer each capability question once per render (React's request-scoped cache) and the batched reads are single calls", () => {
  const adapter = read(
    "src/infrastructure/staff/staff-configuration-adapter.ts",
  );
  assert.ok(adapter.includes('import { cache } from "react";'));
  assert.ok(
    adapter.includes(
      "reads: createRenderMemoizedReads(createConfigurationReads()),",
    ),
  );
  assert.ok(adapter.includes("const holdsOfThisRender = cache("));
  assert.ok(
    adapter.includes('client.rpc("staff_jurisdictions_regulatory_modes", {'),
  );
  assert.ok(adapter.includes('client.rpc("staff_capability_jurisdictions", {'));
  const application = read("src/application/staff-configuration.ts");
  // No loop over the jurisdictions awaits a read.
  assert.doesNotMatch(
    application,
    /for \(const j of jurisdictions\.items\) \{\n[^}]*await /,
  );
});

// --- M1 ----------------------------------------------------------------------

test("M1. request_create caps a scheduled Request's deadline at its Hold's expiry and the guard allows exactly that move; the review words the window as an upper bound", () => {
  const migration = read(
    "../../supabase/migrations/20261220030000_dev_001_scheduled_response_deadline.sql",
  );
  assert.ok(
    migration.includes(
      "(select h.expires_at from public.slot_holds as h where h.id = v_hold)",
    ),
  );
  assert.ok(migration.includes("and h.expires_at = new.response_deadline_at"));
  // Only the scheduled created -> slot_held move, and only earlier.
  assert.ok(
    migration.includes(
      "and new.response_deadline_at < old.response_deadline_at then",
    ),
  );
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 5) re-pin: the
  // same upper bound, now its own clause; with the pre-slot interval known
  // the Review names the latest end ("ending no later than").
  const review = read("app/client/requests/new/page.tsx");
  assert.ok(
    review.includes(
      '", or until shortly before your time if that comes first."',
    ),
  );
  assert.ok(review.includes('{", ending no later than "}'));
  assert.ok(review.includes("You’ll see the exact time once you send."));
});

// --- M2, L6, L8 --------------------------------------------------------------

// The declarations of every top-level rule with exactly this selector.
function ruleOf(css, selector) {
  const declarations = [];
  let at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  while (at >= 0) {
    const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
    declarations.push(
      ...body
        .split(";")
        .map((d) => d.trim())
        .filter(Boolean),
    );
    at = css.indexOf(`\n${selector} {`, at + 1);
  }
  return declarations;
}

test("M2. the visually hidden pending word has a positioned ancestor inside the scrolling client nav (the nav item), so it never widens the page", () => {
  const css = read("app/styles/client.css");
  assert.ok(
    ruleOf(css, ".cx .cx-ni .cx-ct__word").includes("position: absolute"),
  );
  assert.ok(ruleOf(css, ".cx .cx-ni").includes("position: relative"));
  const count = read("src/presentation/client-navigation-count.tsx");
  assert.ok(count.includes('<span className="cx-ct__word"> pending</span>'));
});

test("L6. a marked placeholder in the client workspace wraps at every width", () => {
  const rule = ruleOf(read("app/styles/client.css"), ".cx .ph");
  assert.ok(rule.includes("white-space: normal"));
  assert.ok(rule.includes("overflow-wrap: anywhere"));
});

test("L8. the staff client list shows its creation time in full", () => {
  const rule = ruleOf(
    read("app/styles/product-staff.css"),
    '.W.st .st-clients .st-cell[data-k="Created"] .st-cv',
  );
  assert.ok(rule.includes("white-space: normal"));
  assert.ok(rule.includes("text-overflow: clip"));
  const page = read("app/staff/clients/page.tsx");
  assert.ok(page.includes('<div className="st-clients">'));
  assert.ok(page.includes('<Cell label="Created">'));
});

// --- M3 ----------------------------------------------------------------------

const REQ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const jobId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The database's claim protocol in memory: job_claim, job_claim_for_matter
// and job_claim_for_matter_of_type (the matter's jobs of one type).
function matterJobs() {
  const clock = { now: Date.parse("2026-12-07T12:00:00Z") };
  const jobs = [];
  const claims = [];
  const enqueue = (jobType) => {
    const job = {
      id: jobId(jobs.length + 1),
      jobType,
      state: "pending",
      availableAt: clock.now,
      attempt: 0,
      lockedBy: null,
    };
    jobs.push(job);
    clock.now += 1;
    return job;
  };
  const claimWhere = (workerId, leaseSeconds, limit, belongs) => {
    const claimed = jobs
      .filter((j) => j.state === "pending" && j.availableAt <= clock.now)
      .filter(belongs)
      .slice(0, limit);
    for (const job of claimed) {
      job.state = "running";
      job.lockedBy = workerId;
      job.attempt += 1;
    }
    return {
      kind: "claimed",
      jobs: claimed.map((job) => ({
        jobId: job.id,
        jobType: job.jobType,
        subjectType: "synthetic_subject",
        subjectId: job.id,
        attempt: job.attempt,
        maxAttempts: 8,
      })),
    };
  };
  const port = {
    claim: async (w, l, n) => {
      claims.push("general");
      return claimWhere(w, l, n, () => true);
    },
    claimScoped: async (w, l, n, scope) => {
      claims.push(scope.jobType ?? "matter");
      return claimWhere(
        w,
        l,
        n,
        (job) =>
          scope.id === REQ &&
          (scope.jobType === undefined || job.jobType === scope.jobType),
      );
    },
    complete: async (id, w) => {
      const job = jobs.find((j) => j.id === id);
      if (job?.state !== "running" || job.lockedBy !== w) {
        return "not_running";
      }
      job.state = "completed";
      return "completed";
    },
    fail: async () => "retry_scheduled",
  };
  return { clock, jobs, claims, enqueue, port };
}

const quietly = async (run) => {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return await run();
  } finally {
    process.stdout.write = write;
  }
};

test("M3. the payment step runs only its checkout job inline; the earlier notifications are never waited for, and the after-response drain of the matter runs them", async () => {
  const store = matterJobs();
  const notified = [];
  const handlers = new Map([
    [
      "notification.deliver",
      async (job) => {
        notified.push(job.idempotencyKey);
        return JOB_DONE;
      },
    ],
    ["payment.checkout", async () => JOB_DONE],
  ]);
  const notes = [
    store.enqueue("notification.deliver"),
    store.enqueue("notification.deliver"),
  ];
  const checkout = store.enqueue("payment.checkout");
  const wiring = {
    port: async () => store.port,
    handlers,
    clock: () => store.clock.now,
    workerId: () => "synthetic-worker:m3",
  };
  const scheduled = [];
  const inline = await quietly(() =>
    runDueJobsInline(
      { kind: "consultation_request", id: REQ, jobType: "payment.checkout" },
      wiring,
      async () => {
        scheduled.push("after-response");
      },
    ),
  );
  assert.equal(inline.claimed, 1);
  assert.equal(inline.completed, 1);
  assert.equal(checkout.state, "completed");
  assert.deepEqual(notified, []);
  for (const note of notes) {
    assert.equal(note.state, "pending");
    assert.equal(note.attempt, 0);
  }
  assert.deepEqual(scheduled, ["after-response"]);
  // After the response: the matter's own jobs first, then the general drain.
  let task = null;
  assert.equal(
    await runDueJobsAfterResponse(
      { kind: "consultation_request", id: REQ, jobType: "payment.checkout" },
      wiring,
      (run) => {
        task = run;
      },
    ),
    true,
  );
  assert.equal(typeof task, "function");
  store.claims.length = 0;
  await quietly(() => task());
  assert.equal(store.claims[0], "matter");
  assert.equal(store.claims.at(-1), "general");
  assert.deepEqual(
    notes.map((note) => note.state),
    ["completed", "completed"],
  );
  assert.equal(notified.length, 2);
  // A schedule that refuses never throws and loses nothing.
  assert.equal(
    await runDueJobsAfterResponse(
      { kind: "consultation_request", id: REQ },
      wiring,
      () => {
        throw new Error("synthetic schedule refusal");
      },
    ),
    false,
  );
});

test("M3. a scope may name one job type of the operational job format; matterOf drops it", () => {
  assert.equal(isJobScope({ kind: "consultation_request", id: REQ }), true);
  assert.equal(
    isJobScope({
      kind: "consultation_request",
      id: REQ,
      jobType: "payment.checkout",
    }),
    true,
  );
  for (const jobType of [
    "",
    "Payment.checkout",
    "x",
    "payment checkout",
    7,
    null,
    "p".repeat(65),
  ]) {
    assert.equal(
      isJobScope({ kind: "consultation_request", id: REQ, jobType }),
      false,
      String(jobType),
    );
  }
  assert.equal(
    isJobScope({
      kind: "consultation_request",
      id: REQ,
      extra: "payment.checkout",
    }),
    false,
  );
  assert.deepEqual(
    matterOf({ kind: "consultation", id: REQ, jobType: "payment.checkout" }),
    { kind: "consultation", id: REQ },
  );
});

test("M3. Send request defers the new Request's own jobs to after the response, and the payment step waits only for its checkout job", () => {
  const requests = read(
    "src/infrastructure/requests/consultation-request-adapter.ts",
  );
  assert.match(
    requests,
    /export const BOOKING_REQUEST_SOURCES: RequestSources = Object\.freeze\(\{\n\s+\.\.\.REQUEST_SOURCES,\n\s+drain: async \(scope\) => \{\n\s+await runDueJobsAfterResponse\(scope\);/,
  );
  const actions = read("app/client/requests/actions.ts");
  assert.match(
    actions,
    /const state = await createConsultationRequest\(\n\s+BOOKING_REQUEST_SOURCES,\n\s+formData,\n\s+\);/,
  );
  // The withdrawal still runs its jobs inline.
  assert.match(
    actions,
    /await withdrawConsultationRequest\(REQUEST_SOURCES, formData\)/,
  );
  const payments = read("src/application/client-payments.ts");
  assert.match(
    payments,
    /export const CHECKOUT_JOB_TYPE = "payment\.checkout";/,
  );
  assert.match(
    payments,
    /await sources\.drain\(\{\n\s+kind: "consultation_request",\n\s+id: requestId,\n\s+jobType: CHECKOUT_JOB_TYPE,\n\s+\}\);/,
  );
  const adapter = read("src/infrastructure/jobs/job-worker-adapter.ts");
  assert.match(
    adapter,
    /scope\?\.jobType === undefined\n\s+\? scheduleJobDrainAfterCommit\(\)\n\s+: runDueJobsAfterResponse\(matterOf\(scope\), wiring\)/,
  );
});

// --- Staff search --------------------------------------------------------------

test("Staff search. the search text is trimmed and bounded to 80 characters; anything else is no search", () => {
  assert.equal(staffSearchOf("  Ada  "), "Ada");
  assert.equal(staffSearchOf("x".repeat(90)), "x".repeat(80));
  for (const value of ["", "   ", undefined, null, 7, ["a", "b"]]) {
    assert.equal(staffSearchOf(value), null, String(value));
  }
});

test("Staff search. the adapter makes each search one literal call with exactly its arguments, and refuses a search the use case would never send before anything is sent", async () => {
  // The adapter: each read is one literal call with exactly its arguments;
  // a search the use case would not send is refused before anything is sent.
  const log = [];
  const client = {
    rpc: async (name, args) => {
      log.push([name, args]);
      return { data: [], error: null };
    },
  };
  const adminReads = await createAdministrationReads(async () => client)();
  await adminReads.clientsMatching(null, "Ada", 25);
  await adminReads.profileStageMatching("approved", "Grace 50%", 0);
  assert.deepEqual(log, [
    [
      "staff_clients_search",
      { p_account_state: null, p_search: "Ada", p_offset: 25 },
    ],
    [
      "staff_profile_stage_search",
      { p_section: "approved", p_search: "Grace 50%", p_offset: 0 },
    ],
  ]);
  log.length = 0;
  for (const search of ["", " Ada", "x".repeat(81), 7]) {
    assert.deepEqual(await adminReads.clientsMatching(null, search, 0), {
      kind: "unreadable",
    });
  }
  assert.deepEqual(
    await adminReads.profileStageMatching("waitlist", "Ada", 0),
    { kind: "unreadable" },
  );
  assert.deepEqual(await adminReads.clientsMatching(null, "Ada", 7), {
    kind: "unreadable",
  });
  assert.deepEqual(log, []);
});

test("Staff search. the client and attorney pages pass the query to the use case and carry it in their pager links; neither filters rows itself", () => {
  const clients = read("app/staff/clients/page.tsx");
  assert.match(
    clients,
    /await resolveClients\(ADMINISTRATION_SOURCES, state, page, q\)/,
  );
  assert.match(clients, /query\.set\("q", search\);/);
  assert.doesNotMatch(clients, /\.filter\(/);
  const attorneys = read("app/staff/attorneys/page.tsx");
  assert.match(attorneys, /\n {4}page,\n {4}q,\n {2}\);/);
  assert.match(attorneys, /new URLSearchParams\(\{ q: search \}\)/);
  assert.doesNotMatch(attorneys, /\.filter\(/);
});

// --- D4 ----------------------------------------------------------------------

test("D4. a token whose session the provider no longer has is signed out, never unavailable; any other account error stays unreadable", async () => {
  const subject = "00000000-0000-4000-8000-0000000000d4";
  const clientAnswering = (answer) => async () => ({
    auth: { getUser: async () => answer },
  });
  const ended = createRequestAccountSource(
    clientAnswering({
      data: { user: null },
      error: new AuthSessionMissingError(),
    }),
    50,
  );
  assert.deepEqual(await ended.currentAccount(), { kind: "signed-out" });
  const failing = createRequestAccountSource(
    clientAnswering({
      data: { user: null },
      error: new AuthApiError("unavailable", 503, "unexpected_failure"),
    }),
    50,
  );
  assert.deepEqual(await failing.currentAccount(), { kind: "unreadable" });
  const session = { currentSubject: async () => subject };
  assert.equal(await confirmedAccountOf(session, ended), SIGN_IN_REQUIRED);
  assert.equal(await confirmedAccountOf(session, failing), UNAVAILABLE);
});

// --- D5 ----------------------------------------------------------------------

// r6fix-2 (D5 incomplete): the name falls back to the account's current
// email (a field of its own, 20261220140000), not the settled recovery
// contact, which stays empty for 30 days after a change and stays the only
// address an email code goes to.
test("D5. the authenticator-reset page names the attorney by profile name, else the account's current email, in its title and its Attorney row; the email code still goes to the settled contact", () => {
  const code = read("app/staff/attorneys/[attorney]/authenticator/page.tsx");
  assert.ok(
    code.includes(
      "const attorneyName = facts.displayName ?? facts.accountCurrentEmail;",
    ),
  );
  assert.equal(code.match(/facts\.accountCurrentEmail/g).length, 1);
  assert.ok(code.includes("accountEmail={facts.accountEmail}"));
  assert.ok(
    code.includes(
      'title={`Reset the authenticator of ${attorneyName ?? "this attorney"}`}',
    ),
  );
  assert.ok(code.includes('["Attorney", attorneyName ?? "No name recorded"],'));
  assert.equal(code.includes("facts.displayName ??"), true);
  assert.equal(code.match(/facts\.displayName/g).length, 1);
});

// --- Step-up return with the query (L5) -----------------------------------

test("L5. the schedule's preview section is returned to with its query after a step-up; the schedule page hands its query values to the gate", () => {
  const path = `/attorney/schedule${stepUpQueryOf({ section: "preview" })}`;
  assert.equal(
    stepUpPathOf({ status: "step-up-required" }, "attorney", path),
    "/account/step-up?to=%2Fattorney%2Fschedule%3Fsection%3Dpreview",
  );
  assert.ok(
    read("app/attorney/schedule/page.tsx").includes(
      'await requireSteppedUp("attorney", "/attorney/schedule", null, searchParams);',
    ),
  );
});

// --- F18 ---------------------------------------------------------------------

test("F18. a refund email states the amount, currency and scope and links only the client's payment record; malformed details are none", () => {
  const payment = "00000000-0000-4000-8000-0000000000f1";
  const details = refundEmailDetailsOf([
    {
      amount_minor: 1250,
      currency_code: "USD",
      refund_scope: "partial",
      payment_path: `/client/payments/${payment}`,
    },
  ]);
  assert.deepEqual(details, {
    amountMinor: 1250,
    currencyCode: "USD",
    scope: "partial",
    paymentPath: `/client/payments/${payment}`,
  });
  assert.equal(
    refundLineOf(details),
    "A partial refund of 12.50 USD for your consultation payment was confirmed.",
  );
  assert.equal(
    refundLineOf({ ...details, currencyCode: "JPY", scope: "full" }),
    "A full refund of 1250 JPY for your consultation payment was confirmed.",
  );
  const url = `https://rosuno.example/client/payments/${payment}`;
  const email = emailMessageOf(
    "refund_confirmed",
    "client@example.invalid",
    "https://rosuno.example/client/notifications",
    { details, url },
  );
  assert.equal(email.subject, "Your refund was confirmed");
  assert.ok(email.text.includes("12.50 USD"));
  assert.ok(email.text.includes(url));
  assert.equal(email.text.includes("/client/notifications"), false);
  assert.equal([...email.html.matchAll(/href="([^"]+)"/g)].length, 1);
  for (const row of [
    {
      amount_minor: 0,
      currency_code: "USD",
      refund_scope: "full",
      payment_path: `/client/payments/${payment}`,
    },
    {
      amount_minor: 10,
      currency_code: "usd",
      refund_scope: "full",
      payment_path: `/client/payments/${payment}`,
    },
    {
      amount_minor: 10,
      currency_code: "USD",
      refund_scope: "some",
      payment_path: `/client/payments/${payment}`,
    },
    {
      amount_minor: 10,
      currency_code: "USD",
      refund_scope: "full",
      payment_path: "https://elsewhere.invalid/x",
    },
    {
      amount_minor: 10,
      currency_code: "USD",
      refund_scope: "full",
      payment_path: `/client/payments/${payment}`,
      extra: 1,
    },
  ]) {
    assert.equal(refundEmailDetailsOf([row]), null, JSON.stringify(row));
  }
  assert.equal(refundEmailDetailsOf([]), null);
  assert.equal(refundEmailDetailsOf(null), null);
});

// --- D-B ---------------------------------------------------------------------

const DB_ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("D-B. the adapter asks which open legal matters match in one literal call, and refuses ids it would never send before anything is sent", async () => {
  const log = [];
  const client = {
    rpc: async (name, args) => {
      log.push([name, args]);
      return { data: [{ intake_id: DB_ID(3) }], error: null };
    },
  };
  const reads = await createDiscoveryReads(async () => client)();
  const answer = await reads.bookingMatters(DB_ID(1), DB_ID(2), [
    DB_ID(3),
    DB_ID(4),
  ]);
  assert.deepEqual(log, [
    [
      "client_booking_matter_matches",
      {
        p_attorney_id: DB_ID(1),
        p_jurisdiction_id: DB_ID(2),
        p_intake_ids: [DB_ID(3), DB_ID(4)],
      },
    ],
  ]);
  assert.equal(answer.kind, "rows");
  log.length = 0;
  for (const [attorney, jurisdiction, ids] of [
    ["x", DB_ID(2), [DB_ID(3)]],
    [DB_ID(1), "x", [DB_ID(3)]],
    [DB_ID(1), DB_ID(2), []],
    [DB_ID(1), DB_ID(2), ["x"]],
    [DB_ID(1), DB_ID(2), [DB_ID(3), DB_ID(3)]],
    [DB_ID(1), DB_ID(2), Array.from({ length: 51 }, (_, n) => DB_ID(100 + n))],
  ]) {
    assert.equal(
      (await reads.bookingMatters(attorney, jurisdiction, ids)).kind,
      "unreadable",
    );
  }
  assert.deepEqual(log, []);
});

test("D-B. a refused mismatch says nothing was sent and how to go on; the selection page says when no open matter matches and offers a new one, and the review links back to change the matter", () => {
  const message = requestMessage({ status: "matter-mismatch" });
  assert.equal(message.tone, "warning");
  assert.match(message.body, /Nothing was requested/);
  assert.match(message.body, /Change your legal matter/);
  const page = read("app/client/requests/new/page.tsx");
  assert.match(page, /matterMismatchText\(/);
  assert.match(page, /matterMatchesOnlyText\(/);
  assert.match(page, /Change legal matter/);
  assert.match(page, /reviewSelectionPathOf\(/);
  const continuation = read("src/application/booking-continuation.ts");
  assert.match(continuation, /matterMatch !== "known"|matterMatch === "known"/);
  assert.match(continuation, /unmatchedIntakes/);
});

// --- F5 ----------------------------------------------------------------------

test("F5. a recorded selection is not answered with the selection page drawn again: the action revalidates only when nothing was recorded", () => {
  const action = read("app/client/requests/actions.ts");
  const start = action.indexOf("export async function bookingMatterAction(");
  assert.ok(start >= 0);
  const body = action.slice(start, action.indexOf("\n}\n", start));
  assert.match(body, /state\.status !== "created"/);
  const guard = body.indexOf('state.status !== "created"');
  const revalidate = body.indexOf("revalidatePath(");
  assert.ok(guard >= 0 && revalidate > guard);
});

// --- F16 ---------------------------------------------------------------------

test("F16. a Request that expired, was withdrawn or could not go ahead says so in its timeline, never that the attorney still responds", () => {
  const page = read("app/client/requests/[request]/page.tsx");
  for (const [reason, title] of [
    ["expired", "The attorney didn’t respond in time"],
    ["withdrawn", "You withdrew the request"],
    ["could_not_proceed", "The request couldn’t go ahead"],
  ]) {
    const at = page.indexOf(`decision?.endedReason === "${reason}"`);
    assert.ok(at >= 0, reason);
    assert.ok(page.indexOf(title, at) > at, reason);
  }
});

// --- F14 ---------------------------------------------------------------------

test("F14. the Overview's large consultation time wraps up to 1100 px, so it never widens the page beside the photo and the actions", () => {
  const css = read("app/styles/client.css");
  const at = css.indexOf("@media (max-width: 1100px) {");
  assert.ok(at >= 0);
  const block = css.slice(at, css.indexOf("\n}\n", at));
  assert.match(
    block,
    /\.cx \.cx-next \.cx-when \.nw \{\n {4}white-space: normal;\n {2}\}/,
  );
  assert.ok(
    read("app/client/page.tsx").includes(
      '<p className="cx-when">\n            <span className="nw">',
    ),
  );
});

// --- F9 ----------------------------------------------------------------------

test("F9. the Talk Now card says it stays on while a workspace is connected, with no clock time that goes stale", () => {
  const page = read("app/attorney/schedule/page.tsx");
  assert.ok(
    page.includes(
      '"On · stays on while a signed-in Rosuno workspace is connected."',
    ),
  );
  assert.doesNotMatch(page, /checked until/);
  assert.doesNotMatch(page, /<LocalTime at=\{instant\.expiresAt\}/);
});

// --- F13 ---------------------------------------------------------------------

test("F13. the Talk Now alert offers no decision once the Request no longer waits: a withdrawn, expired, already decided or unknown answer ends it, and so does its deadline passing; only Dismiss remains", () => {
  const presence = read("app/attorney/presence.tsx");
  assert.ok(
    presence.includes('| { readonly kind: "ended"; readonly text: string };'),
  );
  for (const outcome of [
    "expired",
    "withdrawn",
    "already_decided",
    "not_found",
  ]) {
    assert.ok(
      presence
        .slice(presence.indexOf("const ENDED_OUTCOMES"))
        .includes(`"${outcome}",`),
      outcome,
    );
  }
  assert.match(
    presence,
    /if \(ENDED_OUTCOMES\.includes\(state\.outcome\)\) \{/,
  );
  assert.match(presence, /remaining <= 0 &&/);
  // The decision buttons and the decline confirmation are drawn only while
  // nothing says the Request ended.
  assert.ok(
    presence.includes(
      '{(phase.kind === "open" || phase.kind === "refused") && ended === null ? (',
    ),
  );
  assert.ok(
    presence.includes('{phase.kind === "confirm" && ended === null ? ('),
  );
  assert.ok(
    presence.includes('{phase.kind === "declined" || ended !== null ? ('),
  );
});

// --- F19 ---------------------------------------------------------------------

test("F19. once the window has closed or the consultation has ended, the details say the room is Closed, as the page's note does; before that they read as recorded", () => {
  for (const phase of ["closed_live", "closed_unstarted", "ended"]) {
    assert.equal(roomStateText("open", phase), "Closed", phase);
    assert.equal(roomStateText("pending", phase), "Closed", phase);
    assert.equal(roomStateText("closing", phase), "Closing", phase);
    assert.equal(roomStateText("closed", phase), "Closed", phase);
  }
  for (const phase of ["before_open", "waiting", "live", "overrun"]) {
    assert.equal(roomStateText("open", phase), "Open", phase);
    assert.equal(roomStateText("pending", phase), "Being prepared", phase);
  }
  for (const page of [
    "app/client/consultations/[consultation]/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    const source = read(page);
    assert.match(
      source,
      /roomStateText\(record\.mediaState, (?:view\.)?phase\)/,
    );
    assert.doesNotMatch(source, /MEDIA_STATE_LABELS\[/);
  }
});

// --- Recorded (F19, launch, jurisdictions) -----------------------------------

test("Recorded. a recorded refund request, review item resolution, and jurisdiction or launch change is announced to a Recorded notice on its page, which stays when the form is folded away or leaves with the item", () => {
  const outcome = read("app/staff/outcome.tsx");
  assert.match(outcome, /announcing\(\s*action,/);
  assert.match(outcome, /state\.status === "recorded"/);
  assert.match(
    outcome,
    /return useActionState\(announced, INITIAL_CONFIGURATION_STATE\);/,
  );
  // The launch record (/staff/launch/[id]) and the jurisdiction page
  // (/staff/jurisdictions/[id]) each hold the notice above their forms.
  const marketplace = read("app/staff/marketplace.tsx");
  const record = marketplace.slice(
    marketplace.indexOf("export function JurisdictionRecord("),
  );
  assert.ok(record.indexOf("<RecordedNotice />") > 0);
  assert.ok(
    record.indexOf("<RecordedNotice />") <
      record.indexOf('<Block title="Jurisdiction">'),
  );
  assert.match(
    read("app/staff/launch/[jurisdiction]/page.tsx"),
    /<JurisdictionRecord\b/,
  );
  const catalogs = read("app/staff/catalogs.tsx");
  const management = catalogs.slice(
    catalogs.indexOf("export function JurisdictionManagementPage("),
  );
  assert.ok(management.indexOf("<RecordedNotice />") > 0);
  assert.ok(
    management.indexOf("<RecordedNotice />") <
      management.indexOf('<nav className="st-cat-toc"'),
  );
  assert.match(
    read("app/staff/jurisdictions/[jurisdiction]/page.tsx"),
    /<JurisdictionManagementPage\b/,
  );
  for (const forms of [
    "app/staff/launch/forms.tsx",
    "app/staff/jurisdictions/forms.tsx",
  ]) {
    assert.match(read(forms), /useConfigurationAction\(/, forms);
  }
  // The refund request and its payment page.
  const finance = read("app/staff/finance/forms.tsx");
  assert.match(
    finance,
    /const announcedRefund = announcing\(\s*requestRefundAction,/,
  );
  assert.match(finance, /useActionState\(\s*announcedRefund,/);
  assert.ok(
    read("app/staff/finance/[payment]/page.tsx").includes("<RecordedNotice />"),
  );
  // The review item resolution and the list it leaves.
  const items = read("app/staff/review-items.tsx");
  assert.match(
    items,
    /state\.status === "outcome" && state\.outcome === "applied"/,
  );
  assert.match(items, /useActionState\(\s*announcedResolve,/);
  assert.ok(
    read("app/staff/review-item-list.tsx").includes("<RecordedNotice />"),
  );
});

// --- Payment policy row ------------------------------------------------------

test("Payment policy row. the jurisdiction page lists the payment policy (jurisdiction scope, resolved for the active Regulatory Mode) right after the payment flow, in both payment sections, and reads it as a managed type", () => {
  const migration = read(
    "../../supabase/migrations/20261220010000_dev_001_staff_policy_selection_modes.sql",
  );
  assert.ok(
    migration.includes(
      "('payment_flow', false, 4),\n        ('payment', false, 5),",
    ),
  );
  assert.ok(
    migration.includes(
      "p_type in ('payment_flow', 'payment', 'engagement', 'cancellation', 'refund')",
    ),
  );
  const page = read("app/staff/catalogs.tsx");
  const flow = 'policy={policyOf(management, "payment_flow", "jurisdiction")}';
  const payment = 'policy={policyOf(management, "payment", "jurisdiction")}';
  assert.equal(page.split(payment).length, 3);
  let at = page.indexOf(flow);
  while (at >= 0) {
    const next = page.indexOf("<PolicyItem", at);
    assert.ok(page.indexOf(payment, at) > next, "after the payment flow");
    assert.ok(
      page.indexOf(payment, at) < page.indexOf("<PolicyItem", next + 1),
    );
    at = page.indexOf(flow, at + 1);
  }
  const catalogs = read("src/application/staff-catalogs.ts");
  assert.match(
    catalogs,
    /"payment_flow",\n(?: {2}\/\/[^\n]*\n)* {2}"payment",\n/,
  );
  assert.match(
    read("src/presentation/catalog-labels.ts"),
    /payment: "Payment terms",/,
  );
});

// --- L7 ----------------------------------------------------------------------

test("L7. the Approvals diagnostics count development test versions on their own row (where allowed) and say the status rows leave them out", () => {
  const page = read("app/staff/approvals/page.tsx");
  const start = page.indexOf('tab === "diagnostics"\n');
  const list = page.slice(start, page.indexOf(': tab === "testing"', start));
  for (const status of [
    '"draft"',
    '"internal_review"',
    '"counsel_review"',
    '"approved"',
    '"active"',
    "DEVELOPMENT_FILTER",
  ]) {
    assert.ok(list.includes(status), status);
  }
  assert.ok(page.includes('"Development test versions"'));
  assert.ok(page.includes(", development tests not included"));
  assert.match(
    page,
    /status !== DEVELOPMENT_FILTER \|\| first\.developmentAllowed/,
  );
});

// --- L1 ----------------------------------------------------------------------

test("L1. a profile opened with no jurisdiction for an attorney listed in several asks which state, linking the profile in each, and never says the attorney is not taking requests", () => {
  const screen = read("app/(public)/attorneys/[attorney]/profile-screen.tsx");
  // DEV-001: read once per request through profile-read.ts, shared with the
  // page's metadata.
  assert.match(screen, /await readProfileForLink\(/);
  assert.match(
    read("app/(public)/attorneys/[attorney]/profile-read.ts"),
    /resolveAttorneyProfileForLink\(DISCOVERY_SOURCES, attorney, jurisdiction\)/,
  );
  assert.ok(
    screen.includes("href: `/attorneys/${attorney}?jurisdiction=${j.id}`,"),
  );
  const profile = read("src/presentation/attorney-profile.tsx");
  assert.ok(profile.includes("{PROFILE_STATE_CHOICE_TITLE}"));
  assert.match(
    profile,
    /preview \|\| !booking\.jurisdictionKnown \? null : \(\s*<span className="pill muted">\s*Not taking requests right now/,
  );
});

// --- L2 ----------------------------------------------------------------------

test("L2. the booking panel chooses the only way to talk offered (Talk now or Schedule) and the only consultation type offered from the start, and still says why an asked-for way is not available", () => {
  const panel = read("src/presentation/booking-panel.tsx");
  assert.match(
    panel,
    /: talkNow && !schedule\s*\? "instant"\s*: schedule && !talkNow\s*\? "scheduled"\s*: "";/,
  );
  assert.match(
    panel,
    /new Set\(offers\.map\(\(offer\) => offer\.modality\)\)\.size === 1/,
  );
  assert.match(panel, /\? initial\.type\s*: onlyType,/);
  assert.ok(panel.includes("{blocked !== null && tab !== initial.tab ? ("));
});

// F12: the staff member page read the member's Staff Profile, then the
// grants, definitions and jurisdictions, then the identities, then the User:
// five reads one after another after the caller's own checks.
function memberWorld() {
  const world = configuration.createWorld();
  const admin = configuration.addStaff(world, 10);
  configuration.grant(world, admin.userId, "manage_staff_capabilities");
  const member = configuration.addStaff(world, 11);
  configuration.grant(world, member.userId, "manage_policy_configuration", {
    granted_by: admin.userId,
  });
  configuration.addJurisdiction(world, 1, "SYN_1");
  return { world, admin, member };
}

test("F12. the staff member page reads the member's profile, User, grants, definitions and jurisdictions in one round, then the identities; the view is unchanged", async () => {
  const { world, admin, member } = memberWorld();
  const plain = await resolveMemberCapabilities(
    configuration.configurationSources(world, admin.authId),
    member.userId,
  );
  assert.equal(plain.status, "ready");
  // Each read starts with the number of reads already answered: reads made
  // together start with the same number.
  let settled = 0;
  const started = [];
  const timed = (port) =>
    Object.fromEntries(
      Object.entries(port).map(([name, read]) => [
        name,
        async (...args) => {
          started.push([name, settled, args[0]]);
          const answer = await read(...args);
          await new Promise((resolve) => setTimeout(resolve, 1));
          settled += 1;
          return answer;
        },
      ]),
    );
  const view = await resolveMemberCapabilities(
    configuration.configurationSources(world, admin.authId, {
      reads: async () =>
        timed(configuration.configurationReadsFor(world, admin.authId)),
    }),
    member.userId,
  );
  assert.deepEqual(view, plain);
  const own = started.find(
    ([name, , first]) => name === "staffProfilesOf" && first === member.userId,
  );
  assert.ok(own !== undefined);
  const round = (name) =>
    started.filter(([n]) => n === name).map(([, at]) => at);
  for (const name of [
    "grantsOf",
    "capabilityDefinitions",
    "jurisdictions",
    "memberUsers",
  ]) {
    assert.deepEqual(round(name), [own[1]], name);
  }
  const identities = round("memberIdentities");
  assert.equal(identities.length, 1);
  assert.ok(identities[0] > own[1]);
  // A User who is not a staff member still reads exactly as one that does
  // not exist.
  const stranger = configuration.addAccount(world, 30);
  assert.equal(
    (
      await resolveMemberCapabilities(
        configuration.configurationSources(world, admin.authId),
        stranger.userId,
      )
    ).status,
    "denied",
  );
});

test("F17. the reset's check choices name their time in the viewer's zone (UTC, labelled, until the browser knows it); the replacement-link email names its zone in full", () => {
  const page = read("app/staff/attorneys/[attorney]/authenticator/page.tsx");
  assert.doesNotMatch(page, /timeZone: "UTC"|utcText/);
  assert.ok(page.includes("performedAt: check.performedAt,"));
  assert.ok(page.includes('<LocalZoneLabel prefix="times in" />'));
  const forms = read("app/staff/catalog-forms.tsx");
  const reset = forms.slice(forms.indexOf("export type ResetCheckChoice"));
  assert.ok(
    reset.includes('let at = utcFallbackText(check.performedAt, "day-time");'),
  );
  assert.ok(reset.includes('at = zonedText(check.performedAt, "day-time");'));
  assert.ok(reset.includes("useEffect(() => setLocal(true), []);"));
  assert.equal(
    reset.match(/\{resetCheckLabel\(check, local\)\}/g)?.length ?? 0,
    2,
  );
  assert.doesNotMatch(reset, /check\.label/);
  const message = replacementLinkMessage(
    "attorney@example.test",
    "https://rosuno.example/account/authenticator/replace?token=example",
    "2026-12-10T10:00:00Z",
  );
  for (const body of [message.text, message.html]) {
    assert.ok(
      body.includes(
        "expires on December 10, 2026 at 10:00 AM Coordinated Universal Time (UTC).",
      ),
    );
  }
});

test("Calendar date. on a December 6 evening in Arizona the schedule's calendar starts on December 6, the attorney's date: that evening's open times are in it and the span ends 14 local days later", async () => {
  const window = (id, date, startUtc, endUtc) => ({
    entry_kind: "window",
    entry_id: id,
    starts_at: startUtc,
    ends_at: endUtc,
    timezone_name: "America/Phoenix",
    local_date: date,
    entry_state: "available",
    reason_code: null,
  });
  const other = (kind, id, startUtc, endUtc, state) => ({
    entry_kind: kind,
    entry_id: id,
    starts_at: startUtc,
    ends_at: endUtc,
    timezone_name: null,
    local_date: null,
    entry_state: state,
    reason_code: null,
  });
  const id = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
  const read = [
    // December 5 in Arizona: before the attorney's today.
    window(id(1), "2026-12-05", "2026-12-06T01:00:00Z", "2026-12-06T02:00:00Z"),
    // This evening, 9 to 10 PM in Arizona (already December 7 in UTC).
    window(id(2), "2026-12-06", "2026-12-07T04:00:00Z", "2026-12-07T05:00:00Z"),
    // The span's last local day, and the day after it.
    window(id(3), "2026-12-19", "2026-12-19T16:00:00Z", "2026-12-19T17:00:00Z"),
    window(id(4), "2026-12-20", "2026-12-20T16:00:00Z", "2026-12-20T17:00:00Z"),
    // A Blackout ended before the database's span, and a Booking tonight.
    other(
      "blackout",
      id(5),
      "2026-12-03T16:00:00Z",
      "2026-12-04T16:00:00Z",
      "started",
    ),
    other(
      "booking",
      id(6),
      "2026-12-07T04:00:00Z",
      "2026-12-07T04:30:00Z",
      "confirmed",
    ),
  ];
  const calls = [];
  const sources = Object.freeze({
    session: { currentSubject: async () => SUBJECT },
    attorney: {
      contextsOf: async () => ["attorney"],
      principalOf: async () => ({ contexts: ["attorney"], stage: "approved" }),
    },
    reads: async () => ({
      calendar: async (from, days) => {
        calls.push([from, days]);
        return { kind: "rows", rows: read };
      },
      activeRules: async () => ({
        kind: "rows",
        rows: [
          {
            id: RULE,
            rule_kind: "recurring",
            timezone_name: "America/Phoenix",
            weekday: 7,
            specific_date: null,
            local_start_time: "21:00:00",
            local_end_time: "22:00:00",
            effective_from: "2026-11-01",
            effective_until: null,
            created_at: "2026-11-01T10:00:00+00:00",
          },
        ],
      }),
      blackoutsEndingAfter: async () => ({ kind: "rows", rows: [] }),
      instantStatus: async () => ({ kind: "rows", rows: [] }),
    }),
    writes: async () => ({}),
    clock: () => EVENING_IN_ARIZONA,
  });
  const view = await resolveAttorneySchedule(sources);
  assert.equal(view.status, "ready");
  assert.equal(view.today, "2026-12-07");
  assert.equal(view.localToday, "2026-12-06");
  // One read, from the day before the UTC date, covering every zone's span.
  assert.deepEqual(calls, [["2026-12-06", CALENDAR_DAYS + 2]]);
  assert.equal(CALENDAR_READ_DAYS, 16);
  assert.deepEqual(
    view.calendar.map((entry) => entry.id),
    [id(2), id(3), id(6)],
  );
});

// --- F6 ----------------------------------------------------------------------

test("F6-1. daylight saving through IANA zones: a 9:00 Denver rule stays 9:00 across 2027-03-14 and 2027-11-07 (MST then MDT, MDT then MST), the skipped and the repeated hour never occur, and Phoenix keeps one offset", () => {
  const denver = (date, time) => zonedInstant(date, time, "America/Denver");
  // Spring forward (2027-03-14, 2:00 MST becomes 3:00 MDT).
  assert.equal(denver("2027-03-13", "09:00"), "2027-03-13T16:00:00.000Z");
  assert.equal(denver("2027-03-14", "09:00"), "2027-03-14T15:00:00.000Z");
  assert.equal(denver("2027-03-15", "09:00"), "2027-03-15T15:00:00.000Z");
  assert.equal(denver("2027-03-14", "02:30"), null);
  assert.equal(denver("2027-03-14", "01:30"), "2027-03-14T08:30:00.000Z");
  assert.equal(denver("2027-03-14", "03:00"), "2027-03-14T09:00:00.000Z");
  // Fall back (2027-11-07, 2:00 MDT becomes 1:00 MST).
  assert.equal(denver("2027-11-06", "09:00"), "2027-11-06T15:00:00.000Z");
  assert.equal(denver("2027-11-07", "09:00"), "2027-11-07T16:00:00.000Z");
  assert.equal(denver("2027-11-08", "09:00"), "2027-11-08T16:00:00.000Z");
  assert.equal(denver("2027-11-07", "01:30"), null);
  // Labels follow the instant.
  const at = (iso) => Date.parse(iso);
  assert.equal(
    zoneShortName("America/Denver", at("2027-03-13T16:00:00Z")),
    "MST",
  );
  assert.equal(
    zoneShortName("America/Denver", at("2027-03-14T15:00:00Z")),
    "MDT",
  );
  assert.equal(
    zoneShortName("America/Denver", at("2027-11-06T15:00:00Z")),
    "MDT",
  );
  assert.equal(
    zoneShortName("America/Denver", at("2027-11-07T16:00:00Z")),
    "MST",
  );
  // Arizona (America/Phoenix) observes no daylight saving.
  for (const date of ["2027-03-13", "2027-03-14", "2027-11-06", "2027-11-07"]) {
    assert.equal(
      zonedInstant(date, "09:00", "America/Phoenix"),
      `${date}T16:00:00.000Z`,
    );
    assert.equal(
      zoneShortName("America/Phoenix", at(`${date}T16:00:00Z`)),
      "MST",
    );
  }
  assert.equal(
    zonedInstant("2027-03-14", "02:30", "America/Phoenix"),
    "2027-03-14T09:30:00.000Z",
  );
  // A fixed offset is never a zone.
  assert.equal(zonedInstant("2027-03-14", "09:00", "-07:00"), null);
  // The attorney's date follows the preferred zone.
  assert.equal(
    localToday(at("2027-03-14T05:30:00Z"), "America/Denver"),
    "2027-03-13",
  );
  assert.equal(
    localToday(at("2027-03-14T07:30:00Z"), "America/Denver"),
    "2027-03-14",
  );
});

const zoneRule = (timezone) => ({ timezone });

test("F6-2. the schedule's zone is the attorney's preferred time zone, else the latest rule's zone, else UTC; an unreadable or unknown preference is none", () => {
  assert.equal(ruleZoneOf([]), null);
  assert.equal(
    ruleZoneOf([zoneRule("America/Denver"), zoneRule("America/Phoenix")]),
    "America/Phoenix",
  );
  assert.equal(displayZoneOf([], null), "UTC");
  assert.equal(displayZoneOf([zoneRule("America/Denver")]), "America/Denver");
  assert.equal(
    displayZoneOf([zoneRule("America/Denver")], "Europe/Paris"),
    "Europe/Paris",
  );
  const rows = (zone) => ({ kind: "rows", rows: [{ timezone_name: zone }] });
  assert.equal(preferredZoneOf(rows("America/Denver")), "America/Denver");
  assert.equal(preferredZoneOf(rows(null)), null);
  assert.equal(preferredZoneOf(rows("Mars/Olympus")), null);
  assert.equal(preferredZoneOf(rows("+02:00")), null);
  assert.equal(preferredZoneOf({ kind: "rows", rows: [] }), null);
  assert.equal(preferredZoneOf({ kind: "error" }), null);
  assert.equal(
    preferredZoneOf({
      kind: "rows",
      rows: [{ timezone_name: "America/Denver", extra: 1 }],
    }),
    null,
  );
});

const zoneSources = ({ answer, write, granted = true } = {}) => {
  const calls = [];
  return {
    calls,
    sources: Object.freeze({
      session: { currentSubject: async () => (granted ? SUBJECT : null) },
      attorney: {
        contextsOf: async () => ["attorney"],
        principalOf: async () => ({
          contexts: ["attorney"],
          stage: "approved",
        }),
      },
      reads: async () => ({
        timeZone: async () => {
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        },
      }),
      writes: async () => ({
        setTimeZone: async (zone, onlyIfUnset) => {
          calls.push([zone, onlyIfUnset]);
          return { kind: "answer", outcome: write, value: null };
        },
      }),
      clock: () => EVENING_IN_ARIZONA,
    }),
  };
};

test("F6-3. the frame's preference: set, none (the browser's zone is then saved once) or unknown (nothing is saved)", async () => {
  const of = async (answer) =>
    resolvePreferredZone(zoneSources({ answer }).sources);
  assert.deepEqual(
    await of({ kind: "rows", rows: [{ timezone_name: "America/Denver" }] }),
    { status: "set", zone: "America/Denver" },
  );
  assert.deepEqual(
    await of({ kind: "rows", rows: [{ timezone_name: null }] }),
    { status: "none" },
  );
  for (const answer of [
    { kind: "rows", rows: [] },
    { kind: "rows", rows: [{ timezone_name: "Mars/Olympus" }] },
    { kind: "error" },
    new Error("offline"),
  ]) {
    assert.deepEqual(await of(answer), { status: "unknown" });
  }
});

test("F6-4. choosing a zone records only the preference (the browser's only if none is recorded); an unknown zone is refused before the database", async () => {
  const form = (fields) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      data.set(key, value);
    }
    return data;
  };
  {
    const { calls, sources } = zoneSources({ write: "applied" });
    const state = await chooseTimeZone(
      sources,
      form({ timezone: "America/Denver" }),
    );
    assert.equal(state.status, "outcome");
    assert.equal(state.outcome, "zone_preference_saved");
    assert.deepEqual(calls, [["America/Denver", false]]);
  }
  {
    const { calls, sources } = zoneSources({ write: "unchanged" });
    const state = await chooseTimeZone(
      sources,
      form({ timezone: "America/Phoenix", automatic: "on" }),
    );
    assert.equal(state.outcome, "zone_preference_unchanged");
    assert.deepEqual(calls, [["America/Phoenix", true]]);
  }
  for (const timezone of ["", "Mars/Olympus", "-07:00", "UTC+2"]) {
    const { calls, sources } = zoneSources({ write: "applied" });
    const state = await chooseTimeZone(sources, form({ timezone }));
    assert.equal(state.status, "invalid", timezone);
    assert.deepEqual(calls, [], timezone);
  }
  {
    const { sources } = zoneSources({ write: "invalid" });
    const state = await chooseTimeZone(
      sources,
      form({ timezone: "America/Denver" }),
    );
    assert.equal(state.status, "invalid");
  }
  {
    const { sources } = zoneSources({ write: "denied" });
    const state = await chooseTimeZone(
      sources,
      form({ timezone: "America/Denver" }),
    );
    assert.notEqual(state.status, "outcome");
  }
});

test("F6-5. the attorney frame provides the preferred zone to every time it shows and saves the browser's zone only when none is recorded; the schedule's picker records the preference and moves hours only when asked; a report's consultation names its start in the viewer's zone", () => {
  const layout = read("app/attorney/layout.tsx");
  assert.match(
    layout,
    /<ViewerZoneProvider\s+zone=\{zone\.status === "set" \? zone\.zone : null\}/,
  );
  assert.match(
    layout,
    /zone\.status === "none"[\s\S]{0,80}<AttorneyZoneDefault \/>/,
  );
  const automatic = read("app/attorney/zone-default.tsx");
  assert.equal(automatic.match(/saveBrowserZone\(/g).length, 1);
  assert.match(
    automatic,
    /if \(sent\.current\) \{\s*return;\s*\}\s*sent\.current = true;/,
  );
  const actions = read("app/attorney/schedule/actions.ts");
  assert.match(actions, /form\.set\("automatic", "on"\);/);
  const forms = read("app/attorney/schedule/forms.tsx");
  // The picker never moves the hours on its own: moving is its own form.
  assert.doesNotMatch(
    forms.slice(forms.indexOf("export function ZonePicker")),
    /moveToZone\(/,
  );
  assert.match(forms, /Move my hours to/);
  const page = read("app/attorney/schedule/page.tsx");
  assert.match(page, /preferred=\{view\.preferredZone\}/);
  for (const who of ["attorney", "client"]) {
    const reportPage = read(`app/${who}/complaints/page.tsx`);
    assert.doesNotMatch(reportPage, /utcText/);
    assert.match(reportPage, /at: entry\.bookingStart,/);
    const reportForm = read(`app/${who}/complaints/forms.tsx`);
    assert.match(reportForm, /useLocalText\(entry\.at \?\? "", "slot"\)/);
  }
  // LocalTime and its label read the viewer's zone.
  const local = read("src/presentation/local-time.tsx");
  assert.match(local, /export function useViewerZone\(\)/);
  assert.match(local, /setText\(zonedText\(at, style, zone\)\);/);
});
