// DEV-001 release 4 (pass 15a): the Marketplace as the owner's design draws
// it (practice areas and jurisdictions each a table with the selected
// record beside it; codes from names; a jurisdiction added from the US
// list; the lifecycle as a read-only stepper; a gate evaluation's evidence
// as rows; the jurisdiction review in words).
//
// Synthetic test data only; nothing is written anywhere.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  EVIDENCE_BYTE_LIMIT,
  evidenceBytes,
  evidenceJsonOf,
  evidenceRowsOf,
} from "../src/presentation/evidence-rows.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

test("R15A-M1. a gate evaluation's evidence rows make the same optional JSON object the field always took, and back", () => {
  assert.equal(evidenceJsonOf([{ label: "", value: "" }]), "");
  assert.equal(
    evidenceJsonOf([
      { label: " Document ", value: " Counsel memo, shared drive " },
      { label: "", value: "ignored" },
      { label: "Reviewer", value: "Synthetic reviewer" },
    ]),
    '{"Document":"Counsel memo, shared drive","Reviewer":"Synthetic reviewer"}',
  );
  assert.equal(
    evidenceJsonOf([
      { label: "A", value: "1" },
      { label: "A", value: "2" },
    ]),
    '{"A":"2"}',
  );
  assert.deepEqual(evidenceRowsOf({ Document: "x", Count: 3 }), [
    { label: "Document", value: "x" },
    { label: "Count", value: "3" },
  ]);
  assert.deepEqual(evidenceRowsOf([1]), []);
  assert.deepEqual(evidenceRowsOf(null), []);
  assert.equal(EVIDENCE_BYTE_LIMIT, 8192);
  assert.equal(evidenceBytes('{"é":"x"}'), 10);
});

test("R15A-M2. the lifecycle stepper, the assessment basis in words (the exact basis kept aside) and gate codes in words", async () => {
  // The labels module imports TypeScript siblings; load it through the
  // runtime's type stripping as the application tests do.
  const labels =
    await import("../src/presentation/staff-configuration-labels.ts");
  assert.deepEqual(
    labels.lifecycleStepsOf("staged").map((s) => [s.label, s.state]),
    [
      ["Unsupported", "done"],
      ["Waitlist", "done"],
      ["Staged", "cur"],
      ["Ready (not live)", "todo"],
      ["Live", "todo"],
    ],
  );
  const restricted = labels.lifecycleStepsOf("restricted");
  assert.ok(restricted.every((s) => s.state === "done"));
  assert.equal(restricted.at(-1).note, "Now restricted.");
  assert.equal(
    labels.assessmentBasisLabel(
      "client_statement:intake_revision:1:question_set:syn-staging-v1",
    ),
    "Stated by the client (revision 1, question set syn-staging-v1)",
  );
  assert.equal(
    labels.assessmentBasisLabel(
      "ai_suggestion:confirmed_by_client:intake_revision:2",
    ),
    "A suggestion the client confirmed (revision 2)",
  );
  assert.equal(labels.assessmentBasisLabel("staff_note"), "Staff note");
  const { humanizeCode } = await import("../src/presentation/code-labels.ts");
  assert.equal(
    humanizeCode("counsel_review_complete"),
    "Counsel review complete",
  );
});

test("R15A-M3. the pages: one table with its record beside it, the existing forms posting to the existing actions, codes only under Technical details, no '(unsupported)' label, local dates posting UTC, and the review headed by its reference", () => {
  const marketplace = codeOf(read("app/staff/marketplace.tsx"));
  assert.ok(marketplace.includes("<RecordSide"));
  assert.match(marketplace, /<TechnicalDetails\n/);
  // DEV-001 release 6 (pass 18c) re-pin: a practice area's code is under
  // Technical details on its own page (catalogs.tsx) // DEV-001
  assert.ok(
    codeOf(read("app/staff/catalogs.tsx")).includes('["Code", area.code]'),
  );
  assert.ok(marketplace.includes('["Code", row.code]'));
  // A code is never shown as a table cell or a title.
  assert.doesNotMatch(marketplace, /<Cell label="">\{[a-z]+\.code\}<\/Cell>/);
  assert.doesNotMatch(marketplace, /\(\$\{[a-z]+\.code\}\)/);
  // Gates are named by their own words; sections a capability does not open
  // say so.
  assert.ok(marketplace.includes("title={humanizeCode(gate.code)}"));
  assert.equal(marketplace.match(/<NotAvailableYet\b/g).length >= 4, true);
  const jurisdictionForms = codeOf(read("app/staff/jurisdictions/forms.tsx"));
  assert.doesNotMatch(jurisdictionForms, /\(unsupported\)|\(UTC/);
  assert.ok(jurisdictionForms.includes('name="region_type"'));
  assert.ok(jurisdictionForms.includes("REGION_TYPES.map((type) =>"));
  assert.ok(jurisdictionForms.includes("searchRegions(query)"));
  assert.ok(jurisdictionForms.includes("createJurisdictionAction"));
  assert.equal(jurisdictionForms.match(/<LocalDateTimeField\b/g).length, 2);
  assert.ok(jurisdictionForms.includes('name="active_from"'));
  assert.ok(jurisdictionForms.includes('name="active_until"'));
  const launchForms = codeOf(read("app/staff/launch/forms.tsx"));
  assert.ok(launchForms.includes('codeField="gate_code"'));
  assert.ok(launchForms.includes("nameField={null}"));
  assert.ok(
    launchForms.includes(
      '<input type="hidden" name="evidence_reference" value={json} />',
    ),
  );
  assert.doesNotMatch(launchForms, /optional JSON object/);
  const fields = codeOf(read("src/presentation/code-name-fields.tsx"));
  assert.match(fields, /<details\n\s+className="st-tech"/);
  assert.ok(
    fields.includes(
      "const value = code ?? proposed ?? codeFromName(shown, codeCase, max);",
    ),
  );
  const review = codeOf(read("app/staff/jurisdiction-review/page.tsx"));
  assert.ok(
    review.includes("{`Legal matter · Ref. ${referenceOf(intake.intakeId)}`}"),
  );
  assert.ok(
    review.includes('["Basis", assessmentBasisLabel(assessment.basis)],'),
  );
  assert.doesNotMatch(review, /`Intake \$\{|utcDateTime/);
  for (const file of [
    "app/staff/marketplace.tsx",
    "app/staff/catalog/forms.tsx",
    "app/staff/jurisdictions/forms.tsx",
    "app/staff/launch/forms.tsx",
    "src/presentation/code-name-fields.tsx",
  ]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
  // DEV-001 release 6 pass 18d re-pin: the grouped navigation lists the
  // Marketplace group as Consultations, Jurisdictions (with Launch), then
  // Practice areas, and the intake forms under Settings after them; every
  // destination is still present exactly once.
  const nav = read("src/presentation/staff-workspace.tsx");
  const at = (href) => nav.indexOf(`href: "${href}"`);
  for (const href of [
    "/staff/consultations",
    "/staff/jurisdictions",
    "/staff/launch",
    "/staff/catalog",
    "/staff/intake-configuration",
  ]) {
    assert.ok(at(href) > 0, href);
    assert.equal(nav.split(`href: "${href}"`).length, 2, href);
  }
  assert.ok(at("/staff/consultations") < at("/staff/jurisdictions"));
  assert.ok(at("/staff/jurisdictions") < at("/staff/launch"));
  assert.ok(at("/staff/launch") < at("/staff/catalog"));
  assert.ok(at("/staff/catalog") < at("/staff/intake-configuration"));
});
