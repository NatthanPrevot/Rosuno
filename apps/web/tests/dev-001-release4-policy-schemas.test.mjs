// DEV-001 release 4 (pass 15b): the policy parameter schemas, their
// conversions and their plain-language summary (pure; fixture-only).
//
// The descriptors mirror the database's approval check
// (policy_parameters_approvable); the parity proof
// (dev-001-policy-parameters-db-proof.mjs) runs the same hand cases and
// every generated variant through the database's own function. Every value
// here is synthetic test data.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";
import { NOTIFICATION_TYPES } from "../src/application/notifications.ts";
import {
  basisPointsFromPercent,
  currencyDigits,
  durationOf,
  majorFromMinor,
  minorFromMajor,
  PARAMETER_SCHEMAS,
  parameterProblems,
  parameterSchemaOf,
  parametersApprovable,
  percentFromBasisPoints,
  secondsFrom,
  VALIDATED_POLICY_TYPES,
  wholeFromText,
} from "../src/application/policy-parameter-schemas.ts";
import {
  amountText,
  parameterDiff,
  parameterSummary,
} from "../src/presentation/policy-parameter-summary.ts";
import {
  definitionOf,
  generatedCases,
  HAND_CASES,
} from "./policy-parameter-cases.mjs";

const appRoot = new URL("../", import.meta.url);
const repoRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");

// The newest migration that defines a function, and its text.
function latestDefinition(name) {
  const dir = new URL("supabase/migrations/", repoRoot);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  let found = null;
  for (const file of files) {
    const text = readFileSync(new URL(file, dir), "utf8");
    const at = text.search(
      new RegExp(`create (?:or replace )?function public\\.${name}\\(`),
    );
    if (at >= 0) {
      const end = text.indexOf(
        "$function$;",
        text.indexOf("$function$", at) + 10,
      );
      found = { file, body: text.slice(at, end) };
    }
  }
  return found;
}

test("PS-1. every policy type the database checks before approval has a descriptor for each scope it checks, and no other type has one", () => {
  const latest = latestDefinition("policy_parameters_approvable");
  // DEV-001 release 6 staging fixes: replaced forward by 20261220110000 (the
  // scheduling branch's four optional keys), then by 20261221010000 (P4: the
  // scheduling model's keys and the reminder offsets), then by 20261222010000
  // (P2: the five consultation timing keys), then by 20261224010000 (P3:
  // the optional reschedule_minimum_response_seconds), then by 20261227010000
  // (PS-A7: the four optional Talk Now timing keys, through
  // scheduling_talk_now_keys_valid).
  assert.equal(
    latest.file,
    "20261227010000_dev_001_ps_a7_timing_configuration_step1.sql",
  );
  const checked = [
    ...latest.body.matchAll(/^\s{4}when '([a-z_]+)' then/gm),
  ].map((m) => m[1]);
  assert.deepEqual([...checked].sort(), [...VALIDATED_POLICY_TYPES].sort());
  assert.match(latest.body, /else true\n\s+end;/);
  // The fee check differs by scope; every other check is the same for both.
  assert.equal(parameterSchemaOf("fee", false).scope, "platform");
  assert.equal(parameterSchemaOf("fee", true).scope, "jurisdiction");
  for (const type of VALIDATED_POLICY_TYPES.filter((t) => t !== "fee")) {
    assert.equal(parameterSchemaOf(type, false), parameterSchemaOf(type, true));
    assert.equal(parameterSchemaOf(type, true).scope, "any");
  }
  assert.equal(PARAMETER_SCHEMAS.length, VALIDATED_POLICY_TYPES.length + 1);
  for (const type of [
    "payment",
    "cancellation",
    "refund",
    "retention",
    "reporting",
    "governance",
    "automated_referral_quality",
  ]) {
    assert.equal(parameterSchemaOf(type, true), null, type);
    assert.equal(parameterSchemaOf(type, false), null, type);
    assert.deepEqual(parameterProblems(type, true, { any: 1 }), []);
  }
  // The notification vocabulary is the database's latest list.
  const types = latestDefinition("notification_types");
  const listed = [...types.body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(listed, [...NOTIFICATION_TYPES]);
  assert.deepEqual(
    [...parameterSchemaOf("notification", true).fields[0].options],
    [...NOTIFICATION_TYPES],
  );
});

test("PS-2. the mirror answers each hand case as the database's text does, and every development test definition is approvable", () => {
  for (const c of HAND_CASES) {
    assert.equal(
      parametersApprovable(c.type, c.scoped, c.parameters),
      c.expected,
      `${c.name}: ${JSON.stringify(parameterProblems(c.type, c.scoped, c.parameters))}`,
    );
  }
  for (const d of DEVELOPMENT_TEST_DEFINITIONS) {
    assert.deepEqual(
      parameterProblems(
        d.policyTypeCode,
        d.scope === "jurisdiction",
        d.parameters,
      ),
      [],
      d.key,
    );
  }
  // The generated variants are many and each answers a boolean (the proof
  // compares each with the database).
  const generated = generatedCases();
  assert.ok(generated.length > 500, `${generated.length}`);
  for (const c of generated) {
    assert.equal(
      typeof parametersApprovable(c.type, c.scoped, c.parameters),
      "boolean",
    );
  }
});

test('PS-3. each problem names the key it concerns; a missing value is "missing", a wrong one "invalid", an unknown key "extra"', () => {
  const fresh = parameterProblems("fee", true, {});
  assert.ok(fresh.every((p) => p.kind === "missing"));
  assert.ok(fresh.some((p) => p.path.join(".") === "client_fee.basis_points"));
  assert.ok(fresh.some((p) => p.path.join(".") === "currency_code"));
  const fee = JSON.parse(JSON.stringify(definitionOf("fee").parameters));
  fee.client_fee.minimum_minor = 5000;
  fee.extra = 1;
  const problems = parameterProblems("fee", true, fee);
  assert.deepEqual(
    problems.map((p) => [p.kind, p.path.join(".")]),
    [
      ["extra", "extra"],
      ["invalid", "client_fee.maximum_minor"],
    ],
  );
  assert.match(problems[1].message, /minimum can't be above the maximum/);
});

test("PS-4. amounts convert between major and minor units with exact string arithmetic and the currency's own decimal places", () => {
  assert.equal(currencyDigits("USD"), 2);
  assert.equal(currencyDigits("JPY"), 0);
  assert.equal(currencyDigits("BHD"), 3);
  assert.equal(currencyDigits("usd"), null);
  assert.equal(currencyDigits(null), null);
  const ok = (text, digits, value) =>
    assert.deepEqual(minorFromMajor(text, digits), { ok: true, value }, text);
  ok("12.50", 2, 1250);
  ok("12.5", 2, 1250);
  ok("12", 2, 1200);
  ok("12.", 2, 1200);
  ok(".5", 2, 50);
  ok("0", 2, 0);
  ok("0.01", 2, 1);
  ok("0.1", 2, 10);
  ok("1,234.56", 2, 123456);
  ok("1250", 0, 1250);
  ok("1.234", 3, 1234);
  // Floating point would give 1.1 * 100 = 110.00000000000001.
  ok("1.1", 2, 110);
  ok("4.35", 2, 435);
  ok("9999999999.99", 2, 999999999999);
  ok("10000000000", 2, 1000000000000);
  for (const [text, digits] of [
    ["12.345", 2],
    ["1.5", 0],
    ["", 2],
    [".", 2],
    ["-1", 2],
    ["1e3", 2],
    ["12,34", 2],
    ["abc", 2],
    ["9999999999999999", 2],
  ]) {
    assert.equal(minorFromMajor(text, digits).ok, false, text);
  }
  assert.equal(majorFromMinor(1250, 2), "12.50");
  assert.equal(majorFromMinor(5, 2), "0.05");
  assert.equal(majorFromMinor(0, 2), "0.00");
  assert.equal(majorFromMinor(1250, 0), "1250");
  assert.equal(majorFromMinor(1234, 3), "1.234");
  for (const minor of [0, 1, 9, 10, 99, 100, 1250, 999999999999]) {
    assert.deepEqual(minorFromMajor(majorFromMinor(minor, 2), 2), {
      ok: true,
      value: minor,
    });
  }
  assert.equal(amountText(50, "USD"), "$0.50");
  assert.equal(amountText(100000, "USD"), "$1,000.00");
  assert.equal(amountText(1250, "JPY"), "¥1,250");
  assert.equal(amountText(1250, null), "1,250 (minor units)");
});

test("PS-5. percentages are whole basis points; durations keep their unit; whole numbers refuse fractions", () => {
  assert.deepEqual(basisPointsFromPercent("2.5"), { ok: true, value: 250 });
  assert.deepEqual(basisPointsFromPercent("2.55"), { ok: true, value: 255 });
  assert.deepEqual(basisPointsFromPercent("100"), { ok: true, value: 10000 });
  assert.deepEqual(basisPointsFromPercent("0"), { ok: true, value: 0 });
  assert.deepEqual(basisPointsFromPercent(".25"), { ok: true, value: 25 });
  for (const text of ["2.555", "100.01", "-1", "", "x"]) {
    assert.equal(basisPointsFromPercent(text).ok, false, text);
  }
  assert.equal(percentFromBasisPoints(250), "2.5");
  assert.equal(percentFromBasisPoints(255), "2.55");
  assert.equal(percentFromBasisPoints(5), "0.05");
  assert.equal(percentFromBasisPoints(1000), "10");
  assert.equal(percentFromBasisPoints(0), "0");
  for (let points = 0; points <= 10000; points += 7) {
    assert.deepEqual(basisPointsFromPercent(percentFromBasisPoints(points)), {
      ok: true,
      value: points,
    });
  }
  assert.deepEqual(durationOf(3600), { amount: 1, unit: "hours" });
  assert.deepEqual(durationOf(5400), { amount: 90, unit: "minutes" });
  assert.deepEqual(durationOf(86400), { amount: 1, unit: "days" });
  assert.deepEqual(durationOf(0), { amount: 0, unit: "seconds" });
  assert.deepEqual(durationOf(61), { amount: 61, unit: "seconds" });
  assert.deepEqual(secondsFrom("30", "minutes"), { ok: true, value: 1800 });
  assert.deepEqual(secondsFrom("0", "hours"), { ok: true, value: 0 });
  assert.equal(secondsFrom("1.5", "hours").ok, false);
  assert.deepEqual(wholeFromText("1,800"), { ok: true, value: 1800 });
  assert.equal(wholeFromText("18.0").ok, false);
});

test('PS-6. "Not set" is not 0: an optional key left out passes and reads Not set; 0 is a value where the check allows it', () => {
  const none = {};
  assert.equal(parametersApprovable("scheduling", true, none), true);
  const summary = parameterSummary("scheduling", true, none);
  assert.ok(summary.rows.every((row) => row.value === "Not set"));
  const zero = { hold_pre_slot_interval_seconds: 0 };
  assert.equal(parametersApprovable("scheduling", true, zero), true);
  assert.equal(
    parameterSummary("scheduling", true, zero).rows.find((r) =>
      r.label.startsWith("Interval kept before a held time"),
    ).value,
    "0 seconds",
  );
  assert.equal(
    parametersApprovable("scheduling", true, { pending_hold_cap: 0 }),
    false,
  );
  // A nullable key: null is its explicit "none", a missing key is not set.
  const fee = JSON.parse(JSON.stringify(definitionOf("fee").parameters));
  delete fee.listed_price_minimum_minor;
  assert.deepEqual(
    parameterProblems("fee", true, fee).map((p) => [p.kind, p.path.join(".")]),
    [["missing", "listed_price_minimum_minor"]],
  );
});

test("PS-7. the summary says only what the stored values say, with the descriptor's labels", () => {
  const fee = parameterSummary("fee", true, definitionOf("fee").parameters);
  const row = (label) => fee.rows.find((r) => r.label === label)?.value;
  assert.equal(
    row("Client fee"),
    "$0.50 + 2.5%, minimum $1.00, maximum $20.00",
  );
  assert.equal(row("Platform fee"), "10%, no minimum, no maximum");
  assert.equal(row("Currency"), "USD");
  // DEV-001 release 6 staging fixes (P4): the development quote validity
  // covers the scheduled payment time plus the response ceiling (87300 s).
  assert.equal(row("A price quote stays valid for"), "1,455 minutes");
  assert.equal(row("Lowest price an attorney may list"), "$10.00");
  assert.deepEqual(fee.problems, []);
  const options = parameterSummary(
    "fee",
    false,
    definitionOf("fee-options").parameters,
  );
  assert.deepEqual(options.rows, [
    { label: "Consultation lengths offered", value: "30, 60 and 90 minutes" },
    { label: "Consultation formats offered", value: "Video" },
  ]);
  const undefinedType = parameterSummary("payment", true, {});
  assert.equal(undefinedType.defined, false);
  const eligibility = parameterSummary(
    "eligibility",
    true,
    definitionOf("eligibility").parameters,
  );
  assert.ok(
    eligibility.rows.some(
      (r) =>
        r.label === "Insurance › Insurance evidence no older than" &&
        r.value === "No age limit",
    ),
  );
  // A key the descriptor does not describe is listed by its own name.
  const open = parameterSummary("referral", true, {
    ...definitionOf("referral").parameters,
    synthetic_other: 1,
  });
  assert.deepEqual(open.other, ["synthetic_other"]);
});

test("PS-8. the difference lists each changed setting once, with its label and both values in words", () => {
  const before = definitionOf("fee").parameters;
  const after = JSON.parse(JSON.stringify(before));
  after.rounding = "up";
  after.client_fee.maximum_minor = null;
  after.extra_key = true;
  assert.deepEqual(parameterDiff("fee", true, before, after), [
    {
      label: "Rounding of percentage amounts",
      before: "Round half up (half away from zero)",
      after: "Round up",
    },
    { label: "Client fee › Maximum", before: "$20.00", after: "No maximum" },
    { label: "Extra key", before: "Not set", after: "Yes" },
  ]);
  assert.deepEqual(parameterDiff("fee", true, before, before), []);
  const requests = definitionOf("practice-area-request").parameters;
  const changed = JSON.parse(JSON.stringify(requests));
  changed.default.area.questions[0].max_length = 800;
  assert.deepEqual(
    parameterDiff("practice_area_request", false, requests, changed),
    [
      {
        label:
          "Every practice area › Offering the practice area › Question 1 › Longest answer",
        before: "500 characters",
        after: "800 characters",
      },
    ],
  );
});

test("PS-9. the schemas hold no policy value: no default, no amount, no wording; only labels and the validators' own vocabularies and bounds", () => {
  const source = read("src/application/policy-parameter-schemas.ts");
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /defaultValue|placeholder|\bseed/);
  for (const d of DEVELOPMENT_TEST_DEFINITIONS) {
    for (const word of [
      "synthetic",
      "DEV TEST",
      "[final text pending counsel]",
    ]) {
      assert.equal(source.includes(word), false, `${d.key} ${word}`);
    }
  }
  // The editor starts from nothing but the fixed format markers.
  const editor = read("app/staff/policies/parameter-editor.tsx");
  assert.ok(
    editor.includes('value.schema = "rosuno.practice_area_request.v1";'),
  );
  assert.doesNotMatch(editor, /\bstyle=|dangerouslySetInnerHTML/);
});
