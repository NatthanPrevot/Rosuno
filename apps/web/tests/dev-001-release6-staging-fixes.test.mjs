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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  createAvailabilityRule,
  localToday,
  replaceWeeklyHours,
} from "../src/application/attorney-schedule.ts";
import {
  policyOutcomeLabel,
  policyOutcomeNote,
} from "../src/presentation/catalog-labels.ts";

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
  assert.ok(migration.includes("('bookability', true, 6)"));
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
