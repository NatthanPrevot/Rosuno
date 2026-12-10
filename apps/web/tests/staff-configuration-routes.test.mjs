// MVP-001 S1 staff configuration routes: source contracts and rendering
// (fixture-only).
//
// The pages are checked as source, then transpiled with the installed
// TypeScript compiler into a temporary directory outside the repository and
// rendered with the installed React server renderer against the synthetic
// world in configuration-fixtures.mjs. Only their trusted wiring imports,
// the server actions their forms post to, the request logger, and the
// Next.js runtime call they make are replaced by stand-ins. Nothing is
// written anywhere but that temporary directory, which is removed, and every
// value is synthetic test data.

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { DEVELOPMENT_TEST_DEFINITIONS } from "../src/application/development-test-configuration.ts";
import {
  createPolicyVersion,
  DEVELOPMENT_PARAMETERS_INCOMPLETE,
} from "../src/application/staff-configuration.ts";
import {
  addAssessment,
  addGate,
  addJob,
  addJurisdiction,
  addPolicyType,
  addPolicyVersion,
  addPracticeArea,
  addQuestionSet,
  addReviewIntake,
  addStaff,
  addSubcategory,
  configurationSources,
  createWorld,
  form,
  grant,
  production,
  stamp,
} from "./configuration-fixtures.mjs";
import {
  addAttorney,
  addGrant as addVerificationGrant,
  addJurisdiction as addVerificationJurisdiction,
  addLicense,
  addStaff as addVerificationStaff,
  createWorld as createVerificationWorld,
  staffSources,
} from "./m4-fixtures.mjs";
// DEV-001 pass 7: each page names its own route to the step-up gate.
import { stepUpPrefixOf } from "./step-up-gate-pins.mjs";
import { writeAppLink } from "./app-link-fixture.mjs";
import { withoutLoadingBoundaries } from "./loading-boundaries.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const real = (path) => new URL(path, appRoot).href;
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");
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

// Every staff configuration route file, exactly.
const CONFIGURATION_FILES = [
  "app/staff/actions.ts",
  // DEV-001 release 6 (pass 18d): the approvals center (the policy versions'
  // own use case, by status) and the staff notifications (the staff home and
  // the queue counts); server pages held to the pages' contract below
  // // DEV-001
  "app/staff/approvals/page.tsx",
  "app/staff/capabilities/[member]/page.tsx",
  "app/staff/capabilities/forms.tsx",
  "app/staff/capabilities/page.tsx",
  "app/staff/catalog/forms.tsx",
  "app/staff/catalog/page.tsx",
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
  // DEV-001 release 6 (pass 17c1; 20261213020000): the credential option
  // lists' panel (a client module the jurisdiction list draws for staff who
  // may manage configuration; checked with the forms below).
  "app/staff/jurisdictions/credential-options.tsx",
  "app/staff/jurisdictions/forms.tsx",
  "app/staff/jurisdictions/page.tsx",
  "app/staff/launch/[jurisdiction]/page.tsx",
  "app/staff/launch/forms.tsx",
  "app/staff/launch/page.tsx",
  // DEV-001: the owner's UI/UX design's staff workspace frame (a server
  // layout) and its navigation (a client module the layout alone imports).
  "app/staff/layout.tsx",
  // DEV-001 release 4 (pass 15a): the Marketplace's tables and record
  // panels (a server module the catalog, jurisdiction and launch pages draw
  // with what their own use cases answered).
  "app/staff/marketplace.tsx",
  "app/staff/navigation.tsx",
  "app/staff/notifications/page.tsx",
  "app/staff/outcome.tsx",
  "app/staff/page.tsx",
  "app/staff/policies/[version]/page.tsx",
  // DEV-001: the booking materials disclosure switch (a client form and its
  // gated server action) beside the policy list.
  "app/staff/policies/disclosure-actions.ts",
  "app/staff/policies/disclosure-form.tsx",
  "app/staff/policies/forms.tsx",
  "app/staff/policies/page.tsx",
  // DEV-001 release 4 (pass 15b): the structured settings editor (a client
  // module the policy forms draw) and the policy pages' shared parts (a
  // server module drawing what the pages' own use cases answered).
  "app/staff/policies/parameter-editor.tsx",
  "app/staff/policies/platform-defaults-panel.tsx",
  "app/staff/policies/policy-parts.tsx",
  "app/staff/policies/setting-row.tsx",
];

// MVP-001 S11: the completion workspaces' staff files.
// DEV-001: the reported reviews page reads its own sources (the review
// report adapter), like the other workspaces.
const REVIEW_REPORT_STAFF_FILES = ["app/staff/reviews/reported/page.tsx"];

const S11_STAFF_FILES = [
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
  "app/staff/legal-holds/actions.ts",
  "app/staff/legal-holds/forms.tsx",
  "app/staff/legal-holds/page.tsx",
  "app/staff/review-item-list.tsx",
  "app/staff/review-items.tsx",
  "app/staff/reviews/actions.ts",
  "app/staff/reviews/forms.tsx",
  "app/staff/reviews/page.tsx",
];

// MVP-001 S11 pass 2: the operations and administration workspaces' staff
// files outside the finance workspace (the financial activity summary is
// admitted with the finance files below).
const S11_OPERATIONS_STAFF_FILES = [
  // DEV-001: marketplace and business analytics.
  "app/staff/analytics/business-section.tsx",
  "app/staff/analytics/page.tsx",
  "app/staff/analytics/trend-chart.tsx",
  "app/staff/attorneys/[attorney]/page.tsx",
  "app/staff/attorneys/actions.ts",
  "app/staff/attorneys/forms.tsx",
  // DEV-001: the owner's UI/UX design's Attorneys list, on the existing
  // compliance workspace use case (SR-14).
  "app/staff/attorneys/page.tsx",
  "app/staff/audit/[event]/page.tsx",
  "app/staff/audit/page.tsx",
  "app/staff/clients/[client]/page.tsx",
  "app/staff/clients/actions.ts",
  "app/staff/clients/forms.tsx",
  "app/staff/clients/page.tsx",
  "app/staff/operations/page.tsx",
  "app/staff/referrals/page.tsx",
  "app/staff/system-health/page.tsx",
];

// MVP-001 S11 PS-A6: break-glass access and data requests, their own staff
// surfaces (the privacy adapter's sources and their own use cases).
const S11_PS_A6_STAFF_FILES = [
  "app/staff/break-glass/[grant]/page.tsx",
  "app/staff/break-glass/actions.ts",
  "app/staff/break-glass/forms.tsx",
  "app/staff/break-glass/page.tsx",
  "app/staff/data-requests/[request]/page.tsx",
  "app/staff/data-requests/actions.ts",
  "app/staff/data-requests/forms.tsx",
  "app/staff/data-requests/page.tsx",
];

// DEV-001: website & appearance studio: its own staff surface (the
// appearance adapter's sources and its own use cases), admitted by its exact
// files: one server page, one server action module and its client modules.
const APPEARANCE_STAFF_FILES = [
  "app/staff/appearance/actions.ts",
  "app/staff/appearance/assets.tsx",
  "app/staff/appearance/inspector.tsx",
  "app/staff/appearance/layers.tsx",
  "app/staff/appearance/page.tsx",
  "app/staff/appearance/preview-frame.tsx",
  "app/staff/appearance/publish-dialog.tsx",
  "app/staff/appearance/studio.tsx",
  "app/staff/appearance/versions.tsx",
];

// DEV-001 release 6 (pass 18c; DEC-20261205-REFERENCE-CATALOGS and
// DEC-20261205-AUTHENTICATOR-RESET): the reference catalogs' and the
// authenticator reset's own files: one practice area's page and one
// attorney's reset page (server pages rendered per request and unindexed
// that read the catalog adapter's sources), their one server action module,
// their forms (a client module) and their pages' shared parts (a server
// module). The jurisdiction directory, a jurisdiction's page and the library
// stay configuration pages (above) that also read the catalog sources
// // DEV-001
const CATALOG_STAFF_FILES = [
  "app/staff/attorneys/[attorney]/authenticator/page.tsx",
  "app/staff/catalog-actions.ts",
  "app/staff/catalog-forms.tsx",
  "app/staff/catalog/[area]/page.tsx",
  "app/staff/catalogs.tsx",
];
// The configuration pages that read the catalog sources (the library only
// those; the two jurisdiction pages the configuration sources too).
const CATALOG_SOURCED_PAGES = [
  "app/staff/catalog/page.tsx",
  "app/staff/jurisdictions/[jurisdiction]/page.tsx",
  "app/staff/jurisdictions/page.tsx",
  // DEV-001 platform operational defaults: the policies page also reads the
  // platform defaults overview.
  "app/staff/policies/page.tsx",
];
const CATALOG_IMPORT =
  /import \{ STAFF_CATALOG_SOURCES \} from "(?:\.\.\/)+src\/infrastructure\/staff\/staff-catalogs-adapter\.ts";/;

// Each list page: its use case. Each reads exactly one query value, page.
// DEV-001 release 4 (pass 15a): the catalog and jurisdiction lists read one
// more (TWO_VALUE_LIST_PAGES).
// DEV-001 release 4 (pass 15b): the policy list reads three more, its
// filters (checked on their own below).
const LIST_PAGES = {
  "app/staff/launch/page.tsx": "resolveLaunchList",
  "app/staff/capabilities/page.tsx": "resolveCapabilityAdministration",
  "app/staff/intake-configuration/page.tsx": "resolveIntakeConfiguration",
};

// Each detail page: its route segment and use case.
const DETAIL_PAGES = {
  "app/staff/policies/[version]/page.tsx": ["version", "resolvePolicyVersion"],
  // DEV-001 release 6 (pass 18c) re-pin: the jurisdiction's management
  // page, through the catalog sources // DEV-001
  "app/staff/jurisdictions/[jurisdiction]/page.tsx": [
    "jurisdiction",
    "resolveJurisdictionManagement",
    "STAFF_CATALOG_SOURCES",
  ],
  "app/staff/launch/[jurisdiction]/page.tsx": ["jurisdiction", "resolveLaunch"],
  "app/staff/capabilities/[member]/page.tsx": [
    "member",
    "resolveMemberCapabilities",
  ],
};

const FORBIDDEN_IN_PAGES =
  /headers\(|cookies\(|process\.env|\bconsole\b|dangerouslySetInnerHTML|\.from\(|getUser|\.insert\(|\.update\(|\.rpc\(|\bstyle=|registration-provisioning|staff-verification-adapter/;

test("SR-1. the staff configuration routes are exactly these files: server pages rendered per request and unindexed, client forms, and one server action module", () => {
  // MVP-001 S7: the finance workspace is its own staff surface (its own
  // sources and use cases, like verification), admitted by its exact files:
  // three server pages rendered per request and unindexed, one client form
  // module and one server action module, none of them reading the
  // configuration sources or anything this list forbids.
  assert.deepEqual(
    filesIn("app/staff/").filter(
      (f) =>
        !f.startsWith("app/staff/verification/") &&
        !f.startsWith("app/staff/finance/") &&
        !S11_STAFF_FILES.includes(f) &&
        !REVIEW_REPORT_STAFF_FILES.includes(f) &&
        !S11_OPERATIONS_STAFF_FILES.includes(f) &&
        !S11_PS_A6_STAFF_FILES.includes(f) &&
        !APPEARANCE_STAFF_FILES.includes(f) &&
        !CATALOG_STAFF_FILES.includes(f),
    ),
    CONFIGURATION_FILES,
  );
  // DEV-001 release 6 (pass 18c): the reference catalogs' files, exactly,
  // each held to its kind's contract // DEV-001
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => CATALOG_STAFF_FILES.includes(f)),
    CATALOG_STAFF_FILES,
  );
  for (const file of CATALOG_STAFF_FILES.filter((f) =>
    f.endsWith("page.tsx"),
  )) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.ok(code.includes(stepUpPrefixOf(file)), file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /searchParams/, file);
    assert.match(code, CATALOG_IMPORT, file);
    assert.equal(code.match(/\bparams\b/g)?.length, 5, file);
  }
  {
    const file = "app/staff/catalog/[area]/page.tsx";
    const code = codeOf(read(file)).replace(/\s+/g, " ");
    assert.ok(code.includes("const { area } = await params;"), file);
    assert.ok(
      code.includes(
        "const view = await resolvePracticeArea(STAFF_CATALOG_SOURCES, area);",
      ),
      file,
    );
    assert.ok(
      code.includes(
        "const parts = await resolvePracticeAreaParts( STAFF_CONFIGURATION_SOURCES, area, );",
      ),
      file,
    );
  }
  {
    const file = "app/staff/attorneys/[attorney]/authenticator/page.tsx";
    const code = codeOf(read(file)).replace(/\s+/g, " ");
    assert.ok(code.includes("const { attorney } = await params;"), file);
    assert.ok(
      code.includes(
        "const view = await resolveAttorneyAuthenticator( STAFF_CATALOG_SOURCES, attorney, );",
      ),
      file,
    );
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
  }
  {
    const source = read("app/staff/catalog-actions.ts");
    assert.match(source, /^"use server";\n/);
    const code = codeOf(source);
    assert.doesNotMatch(
      code,
      /_previous\.|process\.env|\bconsole\b|headers\(|cookies\(|redirect\(/,
    );
    assert.ok(
      code.includes(
        "const state = await operation(STAFF_CATALOG_SOURCES, formData);",
      ),
    );
    const exported = [...code.matchAll(/^export async function (\w+)\(/gm)].map(
      (m) => m[1],
    );
    assert.deepEqual(exported, [
      "renamePracticeAreaAction",
      "renameSubcategoryAction",
      "deletePracticeAreaAction",
      "deleteJurisdictionAction",
      "resetAttorneyAuthenticatorAction",
      // DEV-001 (release 6 pass 18g; owner decision #54) re-pin: the phone
      // call-back's record, the email code's start and its check, in place
      // of the one free-form identity check // DEV-001
      "recordAuthenticatorPhoneCheckAction",
      "beginAuthenticatorEmailCheckAction",
      "verifyAuthenticatorEmailCodeAction",
    ]);
    for (const name of exported) {
      const operation = name.replace(/Action$/, "");
      assert.match(
        code.replace(/\s+/g, " "),
        new RegExp(`return run\\( ?"${operation}", ${operation},`),
        name,
      );
    }
  }
  {
    const source = read("app/staff/catalog-forms.tsx");
    assert.match(source, /^"use client";\n/);
    assert.ok(
      importsOf(source).every((s) => !/infrastructure|provisioning/.test(s)),
    );
    assert.doesNotMatch(
      codeOf(source),
      /\bstyle=|dangerouslySetInnerHTML|innerHTML|\.rpc\(|process\.env/,
    );
    const parts = read("app/staff/catalogs.tsx");
    assert.doesNotMatch(parts, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      codeOf(parts).replace(/style="(?:datetime|day-time|date)"/g, ""),
      FORBIDDEN_IN_PAGES,
    );
    assert.doesNotMatch(
      codeOf(parts),
      /searchParams|\bparams\b|STAFF_CONFIGURATION_SOURCES|STAFF_CATALOG_SOURCES|await /,
    );
  }
  // DEV-001: website & appearance studio: its exact files; the page is a
  // server module rendered per request and unindexed that reads the
  // appearance adapter's sources and nothing this list forbids, the actions
  // are one server module, and every other file is a client module that
  // imports no infrastructure and renders no inline style or raw markup.
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => f.startsWith("app/staff/appearance/")),
    APPEARANCE_STAFF_FILES,
  );
  {
    const file = "app/staff/appearance/page.tsx";
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(
      code,
      /STAFF_CONFIGURATION_SOURCES|searchParams|params/,
      file,
    );
    assert.match(
      code,
      /import \{ APPEARANCE_SOURCES \} from "\.\.\/\.\.\/\.\.\/src\/infrastructure\/appearance\/appearance-adapter\.ts";/,
      file,
    );
  }
  assert.match(read("app/staff/appearance/actions.ts"), /^"use server";\n/);
  for (const file of APPEARANCE_STAFF_FILES.filter(
    (f) => !f.endsWith("page.tsx") && !f.endsWith("actions.ts"),
  )) {
    const source = read(file);
    assert.match(source, /^"use client";\n/, file);
    assert.ok(
      importsOf(source).every((specifier) => !/infrastructure/.test(specifier)),
      file,
    );
    assert.doesNotMatch(
      codeOf(source),
      /\bstyle=|dangerouslySetInnerHTML|innerHTML|\.rpc\(|process\.env/,
      file,
    );
  }
  // MVP-001 S11 PS-A6: break-glass access and data requests are their own
  // staff surfaces, admitted by their exact files: server pages rendered per
  // request and unindexed that read the privacy adapter's sources and nothing
  // this list forbids, client form modules that import no infrastructure,
  // and server action modules.
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => S11_PS_A6_STAFF_FILES.includes(f)),
    S11_PS_A6_STAFF_FILES,
  );
  for (const file of S11_PS_A6_STAFF_FILES.filter((f) =>
    f.endsWith("page.tsx"),
  )) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
    assert.match(
      code,
      /import \{ (?:BREAK_GLASS_SOURCES|STAFF_DATA_REQUEST_SOURCES) \} from "(?:\.\.\/)+src\/infrastructure\/privacy\/privacy-adapter\.ts";/,
      file,
    );
  }
  for (const file of S11_PS_A6_STAFF_FILES.filter((f) =>
    f.endsWith("actions.ts"),
  )) {
    assert.match(read(file), /^"use server";\n/, file);
  }
  for (const file of S11_PS_A6_STAFF_FILES.filter((f) =>
    f.endsWith("forms.tsx"),
  )) {
    assert.match(read(file), /^"use client";\n/, file);
    assert.ok(
      importsOf(read(file)).every(
        (specifier) => !/infrastructure/.test(specifier),
      ),
      file,
    );
  }
  // MVP-001 S11 pass 2: the operations and administration workspaces are
  // their own staff surfaces, admitted by their exact files: server pages
  // rendered per request and unindexed that read the operations adapter's
  // sources and nothing this list forbids, client form modules that import no
  // infrastructure, and server action modules.
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => S11_OPERATIONS_STAFF_FILES.includes(f)),
    S11_OPERATIONS_STAFF_FILES,
  );
  for (const file of [
    ...S11_OPERATIONS_STAFF_FILES.filter((f) => f.endsWith("page.tsx")),
    "app/staff/finance/summary/page.tsx",
  ]) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
    assert.match(
      code,
      /import \{ (?:OPERATIONS_WORKSPACE_SOURCES|ADMINISTRATION_SOURCES) \} from "(?:\.\.\/)+src\/infrastructure\/staff\/operations-adapter\.ts";/,
      file,
    );
  }
  for (const file of S11_OPERATIONS_STAFF_FILES.filter((f) =>
    f.endsWith("actions.ts"),
  )) {
    assert.match(read(file), /^"use server";\n/, file);
  }
  for (const file of S11_OPERATIONS_STAFF_FILES.filter((f) =>
    f.endsWith("forms.tsx"),
  )) {
    assert.match(read(file), /^"use client";\n/, file);
    assert.ok(
      importsOf(read(file)).every(
        (specifier) => !/infrastructure/.test(specifier),
      ),
      file,
    );
  }
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => REVIEW_REPORT_STAFF_FILES.includes(f)),
    REVIEW_REPORT_STAFF_FILES,
  );
  for (const file of REVIEW_REPORT_STAFF_FILES) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.ok(code.includes(stepUpPrefixOf(file)), file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
    assert.match(
      code,
      /from "(?:\.\.\/)+src\/infrastructure\/consultations\/review-reports-adapter\.ts";/,
      file,
    );
  }
  // MVP-001 S11: the completion workspaces are their own staff surfaces
  // (their own sources and use cases, like finance), admitted by their exact
  // files: server pages rendered per request and unindexed that read the
  // completion adapter's sources and nothing this list forbids, client form
  // modules that import no infrastructure, and server action modules.
  assert.deepEqual(
    filesIn("app/staff/").filter((f) => S11_STAFF_FILES.includes(f)),
    S11_STAFF_FILES,
  );
  for (const file of S11_STAFF_FILES.filter((f) => f.endsWith("page.tsx"))) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
    assert.match(
      code,
      /from "(?:\.\.\/)+src\/infrastructure\/consultations\/completion-adapter\.ts";/,
      file,
    );
  }
  for (const file of S11_STAFF_FILES.filter((f) => f.endsWith("actions.ts"))) {
    assert.match(read(file), /^"use server";\n/, file);
  }
  for (const file of [
    ...S11_STAFF_FILES.filter((f) => f.endsWith("forms.tsx")),
    "app/staff/review-items.tsx",
  ]) {
    assert.match(read(file), /^"use client";\n/, file);
    assert.ok(
      importsOf(read(file)).every(
        (specifier) => !/infrastructure/.test(specifier),
      ),
      file,
    );
  }
  assert.doesNotMatch(
    read("app/staff/review-item-list.tsx"),
    /["']use (?:client|server)["']/,
  );
  assert.doesNotMatch(
    codeOf(read("app/staff/review-item-list.tsx")),
    FORBIDDEN_IN_PAGES,
  );
  assert.deepEqual(filesIn("app/staff/finance/"), [
    "app/staff/finance/[payment]/page.tsx",
    "app/staff/finance/actions.ts",
    "app/staff/finance/exceptions/page.tsx",
    // DEV-001 release 6 (pass 18d): the payments & fees page (checked
    // below) // DEV-001
    "app/staff/finance/fees/page.tsx",
    "app/staff/finance/forms.tsx",
    "app/staff/finance/page.tsx",
    // DEV-001 release 6 (pass 18d): the refunds list (a finance page, checked
    // with them) // DEV-001
    "app/staff/finance/refunds/page.tsx",
    // MVP-001 S11 pass 2: the financial activity summary (checked with the
    // operations pages above).
    "app/staff/finance/summary/page.tsx",
  ]);
  for (const file of [
    "app/staff/finance/[payment]/page.tsx",
    "app/staff/finance/exceptions/page.tsx",
    "app/staff/finance/page.tsx",
    "app/staff/finance/refunds/page.tsx",
  ]) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(code, /STAFF_CONFIGURATION_SOURCES/, file);
    assert.match(
      code,
      /import \{ FINANCE_SOURCES \} from "(?:\.\.\/)+src\/infrastructure\/payments\/payment-adapter\.ts";/,
      file,
    );
  }
  // DEV-001 release 6 (pass 18d): the payments & fees page reads the
  // jurisdictions through the reference catalogs' own use cases and sources
  // (the jurisdiction capabilities decide), never the configuration or
  // finance sources, writes nothing, and reads one query value that names
  // the jurisdiction shown, checked against the directory's own rows
  // // DEV-001
  {
    const file = "app/staff/finance/fees/page.tsx";
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.ok(
      // DEV-001 release 6 staging fixes (L5) re-pin: with its query values.
      code.indexOf(
        'await requireSteppedUp("staff", "/staff/finance/fees", null, searchParams);',
      ) > code.indexOf("await connection();"),
      file,
    );
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    assert.doesNotMatch(
      code,
      /STAFF_CONFIGURATION_SOURCES|FINANCE_SOURCES|Action\b|action=\{/,
      file,
    );
    assert.match(code, CATALOG_IMPORT, file);
    // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
    // page hands its query values to the step-up gate // DEV-001
    assert.equal(code.match(/\bsearchParams\b/g)?.length, 4, file);
    const flat = code.replace(/\s+/g, " ");
    assert.ok(flat.includes("const { jurisdiction } = await searchParams;"));
    assert.ok(
      flat.includes(
        'typeof jurisdiction === "string" && isUuid(jurisdiction) && rows.some((row) => row.id === jurisdiction)',
      ),
    );
  }
  assert.match(read("app/staff/finance/actions.ts"), /^"use server";\n/);
  assert.match(read("app/staff/finance/forms.tsx"), /^"use client";\n/);
  assert.ok(
    importsOf(read("app/staff/finance/forms.tsx")).every(
      (specifier) => !/infrastructure/.test(specifier),
    ),
  );
  const pages = CONFIGURATION_FILES.filter((f) => f.endsWith("page.tsx"));
  // DEV-001 release 6 (pass 18d) re-pin: and the approvals center and the
  // staff notifications page // DEV-001
  assert.equal(pages.length, 15);
  for (const file of pages) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    assert.ok(code.indexOf("await connection();") > 0, file);
    assert.doesNotMatch(code, FORBIDDEN_IN_PAGES, file);
    // DEV-001 release 6 (pass 18c) re-pin: the library reads only the
    // catalog sources; the two jurisdiction pages both; every other page
    // the configuration sources alone // DEV-001
    assert.equal(
      /import \{ STAFF_CONFIGURATION_SOURCES \} from "(?:\.\.\/)+src\/infrastructure\/staff\/staff-configuration-adapter\.ts";/.test(
        code,
      ),
      file !== "app/staff/catalog/page.tsx",
      file,
    );
    assert.equal(
      CATALOG_IMPORT.test(code),
      CATALOG_SOURCED_PAGES.includes(file),
      file,
    );
  }
  // The home page reads nothing of the request at all.
  assert.doesNotMatch(
    codeOf(read("app/staff/page.tsx")),
    /searchParams|params/,
  );
  // DEV-001 release 4 (pass 15a): the catalog also reads which area's record
  // is open and the jurisdiction list whether the "Add a jurisdiction" panel
  // is open (one fixed value).
  // DEV-001 release 6 (pass 18c) re-pin: the library and the directory read
  // all their rows through their own use case (no page value) and their
  // filters, in exactly these three places, each read strictly by its pure
  // filter reader (an unknown value filters nothing); the library also
  // whether the new area's panel is open, the directory whether the add
  // panel is (one fixed value each) // DEV-001
  {
    const file = "app/staff/catalog/page.tsx";
    const code = codeOf(read(file));
    // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
    // page hands its query values to the step-up gate // DEV-001
    assert.equal(code.match(/\bsearchParams\b/g)?.length, 4, file);
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{\n    readonly q?: Query;\n    readonly status?: Query;\n    readonly area?: Query;\n  }>;",
      ),
      file,
    );
    assert.ok(code.includes("type Query = string | string[] | undefined;"));
    assert.ok(code.includes("const { q, status, area } = await searchParams;"));
    assert.ok(
      code.includes(
        "const view = await resolvePracticeAreaLibrary(STAFF_CATALOG_SOURCES);",
      ),
    );
    assert.ok(code.includes("const filter = libraryFilterOf({ q, status });"));
    // The value "area" in the code (string literals and JSX text aside)
    // only in those three places // DEV-001
    assert.equal(
      code
        .replace(/"[^"\n]*"/g, '""')
        .replace(/>[^<>{}]*</g, "><")
        .match(/\barea\b/g)?.length,
      3,
      file,
    );
    assert.ok(code.includes('area === "new" ? ('), file);
    assert.doesNotMatch(code, /\bparams\b/, file);
  }
  {
    const file = "app/staff/jurisdictions/page.tsx";
    const code = codeOf(read(file));
    // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
    // page hands its query values to the step-up gate // DEV-001
    assert.equal(code.match(/\bsearchParams\b/g)?.length, 4, file);
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{\n    readonly q?: Query;\n    readonly status?: Query;\n    readonly readiness?: Query;\n    readonly add?: Query;\n  }>;",
      ),
      file,
    );
    assert.ok(
      code.includes(
        "const { q, status, readiness, add } = await searchParams;",
      ),
    );
    assert.ok(
      code.includes(
        "const view = await resolveJurisdictionDirectory(STAFF_CATALOG_SOURCES);",
      ),
    );
    assert.ok(
      code.includes(
        "const filter = directoryFilterOf({ q, status, readiness });",
      ),
    );
    assert.ok(code.includes('const adding = add === "jurisdiction";'));
    assert.doesNotMatch(code, /\bparams\b/, file);
  }
  {
    const marketplace = read("app/staff/marketplace.tsx");
    assert.doesNotMatch(marketplace, /["']use (?:client|server)["']/);
    assert.doesNotMatch(
      codeOf(marketplace).replace(
        /style="(?:datetime|day-time|date|month-time)"/g,
        "",
      ),
      FORBIDDEN_IN_PAGES,
    );
    assert.doesNotMatch(
      codeOf(marketplace),
      /searchParams|\bparams\b|STAFF_CONFIGURATION_SOURCES|await /,
    );
  }
  // DEV-001 release 4 (pass 15b): the policy list reads exactly four query
  // values, page and its three filters, in exactly these three places, and
  // hands them unread to its use case, which checks each against what it
  // offers.
  {
    const file = "app/staff/policies/page.tsx";
    const code = codeOf(read(file));
    // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
    // page hands its query values to the step-up gate // DEV-001
    assert.equal(code.match(/\bsearchParams\b/g)?.length, 4, file);
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{\n    readonly page?: Query;\n    readonly type?: Query;\n    readonly scope?: Query;\n    readonly status?: Query;\n  }>;",
      ),
      file,
    );
    assert.ok(code.includes("type Query = string | string[] | undefined;"));
    assert.ok(
      code.includes(
        "const { page, type, scope, status } = await searchParams;",
      ),
      file,
    );
    assert.match(
      code.replace(/\s+/g, " "),
      /const view = await resolvePolicyWorkspace\( ?STAFF_CONFIGURATION_SOURCES, page, \{ type, scope, status,? \},? ?\);/,
      file,
    );
    assert.doesNotMatch(code, /\bparams\b/, file);
  }
  // The editor is a client module that reaches no infrastructure; the
  // shared parts are a server module that reads nothing of the request.
  {
    const editor = read("app/staff/policies/parameter-editor.tsx");
    assert.match(editor, /^"use client";\n/);
    assert.ok(
      importsOf(editor).every((s) => !/infrastructure|provisioning/.test(s)),
    );
    assert.doesNotMatch(
      codeOf(editor),
      /\bstyle=|dangerouslySetInnerHTML|innerHTML|\.rpc\(|process\.env|fetch\(/,
    );
    const parts = read("app/staff/policies/policy-parts.tsx");
    assert.doesNotMatch(parts, /["']use (?:client|server)["']/);
    assert.doesNotMatch(codeOf(parts), FORBIDDEN_IN_PAGES);
    assert.doesNotMatch(
      codeOf(parts),
      /searchParams|\bparams\b|STAFF_CONFIGURATION_SOURCES|await /,
    );
  }
  for (const [file, resolver] of Object.entries(LIST_PAGES)) {
    const code = codeOf(read(file));
    // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
    // page hands its query values to the step-up gate // DEV-001
    assert.equal(code.match(/\bsearchParams\b/g)?.length, 4, file);
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{ readonly page?: string | string[] }>;",
      ),
      file,
    );
    assert.ok(code.includes("const { page } = await searchParams;"), file);
    assert.match(
      code.replace(/\s+/g, " "),
      new RegExp(
        `const view = await ${resolver}\\( ?STAFF_CONFIGURATION_SOURCES, page,? ?\\);`,
      ),
      file,
    );
    assert.doesNotMatch(code, /\bparams\b/, file);
  }
  // MVP-001 S2: the job view reads exactly two query values, state and
  // page, in exactly these three places, and hands both unread to its use
  // case, which checks them.
  const jobs = codeOf(read("app/staff/jobs/page.tsx"));
  // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
  // page hands its query values to the step-up gate // DEV-001
  assert.equal(jobs.match(/\bsearchParams\b/g)?.length, 4);
  assert.ok(
    jobs.includes(
      "readonly searchParams: Promise<{\n    readonly state?: string | string[];\n    readonly page?: string | string[];\n  }>;",
    ),
  );
  assert.ok(jobs.includes("const { state, page } = await searchParams;"));
  assert.match(
    jobs.replace(/\s+/g, " "),
    /const view = await resolveOperationalJobs\( ?STAFF_CONFIGURATION_SOURCES, state, page,? ?\);/,
  );
  assert.doesNotMatch(jobs, /\bparams\b|last_error_message|lastErrorMessage/);
  // MVP-001 S3 part 2: the review reads exactly two query values, group and
  // page, in exactly these three places, and hands both unread to its use
  // case, which checks them; it shows no client identity or intake content.
  const review = codeOf(read("app/staff/jurisdiction-review/page.tsx"));
  // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
  // page hands its query values to the step-up gate // DEV-001
  assert.equal(review.match(/\bsearchParams\b/g)?.length, 4);
  assert.ok(
    review.includes(
      "readonly searchParams: Promise<{\n    readonly group?: string | string[];\n    readonly page?: string | string[];\n  }>;",
    ),
  );
  assert.ok(review.includes("const { group, page } = await searchParams;"));
  assert.match(
    review.replace(/\s+/g, " "),
    /const view = await resolveJurisdictionReview\( ?STAFF_CONFIGURATION_SOURCES, group, page,? ?\);/,
  );
  assert.doesNotMatch(
    review,
    /\bparams\b|client_id|clientId|description|structured_answers|answers|voice/,
  );
  for (const [
    file,
    [segment, resolver, wiringName = "STAFF_CONFIGURATION_SOURCES"],
  ] of Object.entries(DETAIL_PAGES)) {
    const code = codeOf(read(file));
    // DEV-001 pass 7: and once handed to the step-up gate with the page's
    // own route (the gate builds the path from it and checks it again).
    // DEV-001 hosted E2E r116 R12: and once handed to the refusal page with
    // the same route, so its sign-in link returns to this record (the frame
    // builds the path with routePathOf and checks it against the
    // protected-continuation allow-list).
    assert.equal(code.match(/\bparams\b/g)?.length, 5, file);
    assert.match(
      code,
      /return refusalPage\(\n\s*view,\n\s*"\/staff\/[a-z-]+\/\[[a-z]+\]",\n\s*"[^"]+",\n\s*params,\n\s*\);/,
      file,
    );
    assert.ok(code.includes(stepUpPrefixOf(file)), file);
    assert.ok(code.includes(`const { ${segment} } = await params;`), file);
    assert.match(
      code.replace(/\s+/g, " "),
      new RegExp(
        `const view = await ${resolver}\\( ?${wiringName}, ${segment},? ?\\);`,
      ),
      file,
    );
    assert.doesNotMatch(code, /searchParams/, file);
  }
  // Forms are client modules that reach no infrastructure; the frame is a
  // server module.
  // DEV-001 release 6 (pass 17c1): and the credential option lists' panel.
  for (const file of CONFIGURATION_FILES.filter(
    (f) =>
      f.endsWith("forms.tsx") ||
      f === "app/staff/outcome.tsx" ||
      f === "app/staff/jurisdictions/credential-options.tsx",
  )) {
    const source = read(file);
    assert.match(source, /^"use client";\n/, file);
    assert.ok(
      importsOf(source).every((s) => !/infrastructure|provisioning/.test(s)),
      file,
    );
    assert.doesNotMatch(
      codeOf(source),
      /\bstyle=|dangerouslySetInnerHTML/,
      file,
    );
  }
  assert.doesNotMatch(
    read("app/staff/frame.tsx"),
    /["']use (?:client|server)["']/,
  );
  // DEV-001: the owner's UI/UX design's staff workspace frame. The layout is
  // a server module rendered per request: it opts out of prerendering, asks
  // the step-up gate first and then only the staff home's own use case with
  // the trusted sources, reads nothing of the request, offers no form, and
  // imports exactly these modules. Its navigation is a client module that
  // reads only the browser path, imports no infrastructure and holds no
  // state, and only the layout imports it.
  const layout = read("app/staff/layout.tsx");
  const layoutCode = codeOf(layout);
  assert.doesNotMatch(layout, /["']use (?:client|server)["']/);
  // DEV-001 pass 7 (hosted E2E D2 residual): the layout asks the gate
  // without redirecting (only a page knows its own route, and its own gate
  // sends the request to the step-up page with it); without a stepped-up
  // session the staff home is not read and the frame has no navigation.
  assert.ok(
    layoutCode.includes(
      '  await connection();\n  const home = (await steppedUp("staff"))\n    ? await resolveStaffHome(STAFF_CONFIGURATION_SOURCES)\n    : null;\n  if (home === null || home.status !== "ready") {\n',
    ),
  );
  assert.doesNotMatch(layoutCode, /requireSteppedUp|redirect/);
  assert.equal(layoutCode.match(/\bawait /g).length, 3);
  assert.doesNotMatch(layoutCode, FORBIDDEN_IN_PAGES);
  assert.doesNotMatch(
    layoutCode,
    /searchParams|params|<form|action=|logRequestEvent/,
  );
  // DEV-001 registration and routing: plus the signed-in account strip
  // (app/account/strip.tsx), a server component that reads the centralized
  // account standing and draws who is signed in, as which role, the
  // account's other workspaces and sign-out above the frame; it decides no
  // access and offers only the existing sign-out action.
  assert.deepEqual(importsOf(layout), [
    "next/server",
    "react",
    "../../src/application/staff-configuration.ts",
    "../../src/infrastructure/staff/staff-configuration-adapter.ts",
    "../../src/presentation/staff-workspace.tsx",
    "../account/gate.ts",
    "../account/strip.tsx",
    // DEV-001 release 6 (pass 18d): the staff bell (the work waiting in the
    // caller's scope), streamed into the strip; the layout itself still
    // awaits only the gate and the staff home // DEV-001
    "../notification-bells.tsx",
    "./navigation.tsx",
  ]);
  // DEV-001 release 6 (pass 18d) re-pin: the plain strip without a staff
  // home, and with one the strip carrying the staff bell and the
  // notifications page; two strips in all, both for the staff area.
  assert.equal(layoutCode.match(/<SignedInStrip area="staff" \/>/g).length, 1);
  assert.ok(
    layoutCode
      .replace(/\s+/g, " ")
      .includes(
        '<SignedInStrip area="staff" notifications={ <Suspense fallback={null}> <StaffBell /> </Suspense> } notificationsHref="/staff/notifications" />',
      ),
  );
  assert.equal(layoutCode.match(/<SignedInStrip\b/g).length, 2);
  const navigation = read("app/staff/navigation.tsx");
  assert.match(navigation, /^"use client";\n/);
  assert.deepEqual(importsOf(navigation), [
    "next/navigation",
    "../../src/application/staff-configuration.ts",
    "../../src/presentation/staff-workspace.tsx",
  ]);
  assert.ok(
    navigation.includes(
      'import type { StaffSurface } from "../../src/application/staff-configuration.ts";',
    ),
  );
  assert.doesNotMatch(
    codeOf(navigation),
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|useEffect|useState|useSearchParams|useParams|document\.|window\.|<form/,
  );
  assert.deepEqual(
    filesIn("app/").filter(
      (f) =>
        /\.tsx?$/.test(f) &&
        importsOf(read(f)).some((s) => /(?:^|\/)navigation\.tsx$/.test(s)),
    ),
    ["app/staff/layout.tsx"],
  );
});

test("SR-2. the server actions hand the form and the trusted sources to the use cases, never read the previous state, and log only the action and its outcome", () => {
  const source = read("app/staff/actions.ts");
  assert.match(source, /^"use server";\n/);
  const code = codeOf(source);
  assert.doesNotMatch(
    code,
    /_previous\.|process\.env|\bconsole\b|headers\(|cookies\(|redirect\(/,
  );
  const exported = [...code.matchAll(/^export async function (\w+)\(/gm)].map(
    (m) => m[1],
  );
  // MVP-001 S2: eighteen configuration actions and the two job actions.
  // MVP-001 S3 part 2: and the one jurisdiction assessment review action.
  // DEV-001: and the one development test configuration action, through the
  // same gated runner. DEV-001 pass 6: and the two subcategory catalogue
  // actions (create; switch on or off and approval), on the same runner.
  // DEV-001 pass 7: and the practice area's home page text action, on the
  // same runner. DEV-001 release 6 (pass 17c1): and Add all US states (the
  // missing states through the one jurisdiction write) and the three
  // credential option actions (add, rename or retire or restore, move), on
  // the same runner.
  // DEV-001 release 6 (pass 18c) re-pin: Add all US states is retired (the
  // states come from the reference catalog migration) // DEV-001
  assert.equal(exported.length, 28);
  assert.equal(code.match(/^export /gm).length, 28);
  for (const name of exported) {
    assert.match(name, /^[a-z][A-Za-z]+Action$/);
    const operation = name.replace(/Action$/, "");
    assert.ok(
      code
        .replace(/\s+/g, " ")
        .includes(`return run( "${operation}", ${operation},`) ||
        code
          .replace(/\s+/g, " ")
          .includes(`return run("${operation}", ${operation},`),
      name,
    );
  }
  assert.ok(
    code.includes(
      "const state = await operation(STAFF_CONFIGURATION_SOURCES, formData);",
    ),
  );
});

test("SR-3. no configuration value, jurisdiction, or payment term is written into the configuration modules", () => {
  for (const file of [
    ...CONFIGURATION_FILES,
    "src/application/staff-configuration.ts",
    "src/infrastructure/staff/staff-configuration-adapter.ts",
    "src/presentation/staff-configuration-labels.ts",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /california|arizona|\bCA\b|\bAZ\b|state bar of/i,
      file,
    );
    assert.doesNotMatch(code, /\bfee\b|stripe|payment|price/i, file);
    // DEV-001 release 4 (pass 15a): LocalTime's own style prop (a format
    // name) is not an inline style.
    assert.doesNotMatch(
      code.replace(/style="(?:datetime|day-time|date|month-time)"/g, ""),
      /\bstyle=/,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function transpile(source, fileName) {
  const output = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], fileName);
  return output.outputText;
}

const directory = mkdtempSync(join(tmpdir(), "rosuno-s1-staff-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const target = (name) => pathToFileURL(join(directory, name)).href;
const write = (name, text) => writeFileSync(join(directory, name), text);
// DEV-001 release 6 (pass 17a): the first-party link, linked to the
// stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

write(
  "wiring.mjs",
  `export const wiring = { sources: null, log: [], path: "/staff", dashboard: null, catalog: null };
const delegate = new Proxy({}, { get: (_t, key) => wiring.sources[key] });
export const STAFF_CONFIGURATION_SOURCES = delegate;
export const STAFF_VERIFICATION_SOURCES = delegate;
export const ADMINISTRATION_SOURCES = delegate;
// DEV-001 release 4 (pass 15a): the verification record's photo and
// public-profile reads, answering nothing usable here.
export const ATTORNEY_PHOTO_SOURCES = Object.freeze({});
export const DISCOVERY_SOURCES = Object.freeze({ reads: async () => null });
// DEV-001 release 5 (pass 16b): the practice-area reviews the record
// decides in place, answering nothing usable here.
export const STAFF_PRACTICE_AREA_SOURCES = Object.freeze({});
// DEV-001 (application identity): the jurisdiction's identity setting and the
// record's identity items, answering nothing usable here (unavailable).
export const STAFF_IDENTITY_SOURCES = Object.freeze({});
// DEV-001 pass 6: the staff dashboard's reads, given by the test.
export const STAFF_DASHBOARD_SOURCES = {
  get staff() { return delegate; },
  reads: async () => wiring.dashboard,
};
// DEV-001 release 6 (pass 18c): the reference catalogs' sources: the same
// staff identity and capability reads, and the catalog reads the test gives
// (none by default: unavailable); no write // DEV-001
// DEV-001: the booking materials disclosure switch's sources: the same staff
// identity and capability reads, and no port (unavailable: nothing shown).
export const STAFF_MATERIAL_SOURCES = {
  get staff() { return delegate; },
  port: async () => null,
};
export const STAFF_CATALOG_SOURCES = {
  get staff() { return delegate; },
  reads: async () => (wiring.catalog === null ? null : wiring.catalog()),
  writes: async () => null,
};
`,
);
write(
  "next-server.mjs",
  `import { wiring } from "./wiring.mjs";
export async function connection() { wiring.log.push("connection"); }
`,
);
// DEV-001: the browser path the staff navigation marks, given by the test.
write(
  "next-navigation.mjs",
  `import { wiring } from "./wiring.mjs";
export function usePathname() { return wiring.path; }
`,
);
// DEV-001 release 6 (pass 18b): the read-path drain, replaced by a stand-in
// that records each schedule (nothing runs).
write(
  "read-path-drain.mjs",
  `export const drains = [];
export async function scheduleReadPathDrains(scope) { drains.push(scope ?? null); }
`,
);
write(
  "request-log.mjs",
  `import { wiring } from "./wiring.mjs";
export async function logRequestEvent(level, event, fields) { wiring.log.push({ level, event, fields }); }
`,
);
// MVP-001 S2: the step-up gate, replaced by a stand-in that lets the request
// through and refuses any principal kind but staff.
write(
  "gate.mjs",
  `export async function requireSteppedUp(kind) {
  if (kind !== "staff") {
    throw new Error("unexpected principal kind");
  }
}
// DEV-001 pass 7: the layout's non-redirecting question: "passes" unless a
// test says otherwise (wiring.stoppedLayout).
export async function steppedUp(kind) {
  if (kind !== "staff") {
    throw new Error("unexpected principal kind");
  }
  const { wiring } = await import("./wiring.mjs");
  wiring.log.push("gate");
  return wiring.stoppedLayout !== true;
}
`,
);
// DEV-001 registration and routing: the signed-in account strip, replaced by
// a stand-in that draws nothing (the strip reads the account standing through
// the request's own session; tests/dev-001-workspace-routing.test.mjs covers
// it).
write(
  "strip.mjs",
  `export function SignedInStrip({ area }) {
  if (area !== "staff") {
    throw new Error("unexpected area");
  }
  return null;
}
`,
);
// DEV-001 release 6 (pass 18d): the staff bell, a stand-in here (the strip
// stand-in draws nothing it is handed; the bell's own wiring is pinned in
// tests/dev-001-pass8.test.mjs and its view in
// tests/dev-001-release6-pass18d.test.mjs) // DEV-001
write(
  "bells.mjs",
  `export function StaffBell() {
  return null;
}
`,
);
const ACTION_NAMES = [
  ...codeOf(read("app/staff/actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
  ...codeOf(read("app/staff/verification/actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
  // DEV-001 release 5 (pass 16b): the practice-area review's actions.
  ...codeOf(read("app/staff/verification/practice-areas/actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
  // DEV-001 (application identity): the identity setting's and decision's
  // actions.
  ...codeOf(read("app/staff/verification/identity-actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
  // DEV-001 release 6 (pass 18c): the reference catalogs' actions.
  ...codeOf(read("app/staff/catalog-actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
  // DEV-001: the booking materials disclosure switch's action.
  ...codeOf(read("app/staff/policies/disclosure-actions.ts")).matchAll(
    /^export async function (\w+)\(/gm,
  ),
].map((m) => m[1]);
write(
  "actions.mjs",
  `const action = async (state) => state;\n${ACTION_NAMES.map((n) => `export const ${n} = action;`).join("\n")}\n`,
);

const built = new Map();

// Transpiles one app or presentation module with its imports relinked:
// application modules load as they are, and the trusted wiring, the server
// actions, the request logger, and the Next.js runtime are stand-ins.
function build(path) {
  if (built.has(path)) {
    return built.get(path);
  }
  const code = transpile(read(path), path).replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => `${keyword}"${targetOf(path, specifier)}"`,
  );
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  write(name, code);
  built.set(path, target(name));
  return target(name);
}

function targetOf(from, specifier) {
  if (specifier === "react") {
    return react;
  }
  if (specifier === "react/jsx-runtime") {
    return jsxRuntime;
  }
  if (specifier === "next/server") {
    return target("next-server.mjs");
  }
  // DEV-001: only the staff navigation reads the browser path.
  if (specifier === "next/navigation") {
    assert.equal(from, "app/staff/navigation.tsx");
    return target("next-navigation.mjs");
  }
  assert.ok(specifier.startsWith("."), `${from}: ${specifier}`);
  const path = posix.normalize(posix.join(posix.dirname(from), specifier));
  if (path === "src/presentation/app-link.tsx") {
    return appLink;
  }
  if (
    path === "src/infrastructure/staff/staff-configuration-adapter.ts" ||
    path === "src/infrastructure/staff/staff-verification-adapter.ts" ||
    // DEV-001: the Attorneys list's administration sources (SR-14).
    path === "src/infrastructure/staff/operations-adapter.ts" ||
    // DEV-001 pass 6: the staff dashboard's sources.
    path === "src/infrastructure/staff/staff-dashboard-adapter.ts" ||
    // DEV-001 release 4 (pass 15a): the verification record's photo and
    // public-profile reads (the queue opens a record beside its list).
    path === "src/infrastructure/professional/attorney-photo-adapter.ts" ||
    path === "src/infrastructure/discovery/discovery-adapter.ts" ||
    // DEV-001 release 5 (pass 16b): the record's practice-area reviews.
    path === "src/infrastructure/staff/staff-practice-area-adapter.ts" ||
    // DEV-001 (application identity): the identity step's staff sources.
    path === "src/infrastructure/staff/staff-identity-adapter.ts" ||
    // DEV-001 release 6 (pass 18c): the reference catalogs' sources.
    path === "src/infrastructure/staff/staff-catalogs-adapter.ts" ||
    // DEV-001: the booking materials disclosure switch's sources.
    path === "src/infrastructure/workspaces/request-materials-adapter.ts"
  ) {
    return target("wiring.mjs");
  }
  if (path === "src/infrastructure/observability/request-log.ts") {
    return target("request-log.mjs");
  }
  // DEV-001 release 6 (pass 18b): the staff dashboard and finance views
  // schedule the general read-path drain.
  if (path === "src/infrastructure/jobs/read-path-drain.ts") {
    assert.ok(
      from === "app/staff/page.tsx" || from === "app/staff/finance/page.tsx",
      from,
    );
    return target("read-path-drain.mjs");
  }
  if (
    path === "app/staff/actions.ts" ||
    path === "app/staff/verification/actions.ts" ||
    // DEV-001 release 5 (pass 16b): the practice-area review's actions,
    // which the record's inline decisions post to.
    path === "app/staff/verification/practice-areas/actions.ts" ||
    // DEV-001 (application identity): the identity setting's and decision's
    // actions.
    path === "app/staff/verification/identity-actions.ts" ||
    // DEV-001 release 6 (pass 18c): the reference catalogs' actions.
    path === "app/staff/catalog-actions.ts" ||
    // DEV-001: the booking materials disclosure switch's action.
    path === "app/staff/policies/disclosure-actions.ts"
  ) {
    return target("actions.mjs");
  }
  if (path === "app/account/gate.ts") {
    return target("gate.mjs");
  }
  if (path === "app/account/strip.tsx") {
    return target("strip.mjs");
  }
  if (path === "app/notification-bells.tsx") {
    assert.equal(from, "app/staff/layout.tsx");
    return target("bells.mjs");
  }
  assert.ok(!path.startsWith("src/infrastructure/"), `${from}: ${path}`);
  return path.startsWith("src/application/") ? real(path) : build(path);
}

const { wiring } = await import(target("wiring.mjs"));
const page = async (path) => import(build(path));

// DEV-001 pass 6: the staff dashboard's reads answer nothing unless a test
// gives them (a staff member whose grants open no dashboard figure).
const rowsAnswer = (rows) => Promise.resolve({ kind: "rows", rows });
const dashboardReads = (counts = []) => ({
  queueCounts: () => rowsAnswer(counts),
  schedule: () => rowsAnswer([]),
  marketplaceCounts: () => rowsAnswer([]),
  jurisdictionNames: () => rowsAnswer([]),
});

async function render(
  path,
  sources,
  props,
  dashboard = dashboardReads(),
  catalog = null,
) {
  wiring.sources = sources;
  // DEV-001 release 6 (pass 18c): the catalog reads, when the test gives
  // them // DEV-001
  wiring.catalog = catalog;
  wiring.log.length = 0;
  wiring.dashboard = dashboard;
  const module = await page(path);
  const html = renderToStaticMarkup(await module.default(props));
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ")
      .trim(),
    hrefs: [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    log: [...wiring.log],
    metadata: module.metadata,
  };
}

const ALL = [
  "manage_attorney_verification",
  "manage_policy_configuration",
  "manage_jurisdiction_configuration",
  "authorize_jurisdiction_launch",
  "manage_staff_capabilities",
  "manage_intake_configuration",
];

function world() {
  const w = createWorld();
  const a = addJurisdiction(w, 1, "SYN_A");
  addPolicyType(w, "synthetic_type");
  const admin = addStaff(w, 10, { name: "Synthetic Admin" });
  for (const capability of ALL) {
    grant(w, admin.userId, capability);
  }
  const scoped = addStaff(w, 11, { name: "Synthetic Scoped" });
  grant(w, scoped.userId, "manage_policy_configuration", {
    jurisdiction_id: a,
  });
  const plain = addStaff(w, 12);
  return { w, a, admin, scoped, plain };
}

const sources = (w, who) => configurationSources(w, who.authId);

// DEV-001 release 6 (pass 18c): the reference catalogs' reads over the
// configuration world, as the database answers them: each jurisdiction's
// overview (nothing configured, no attorney), its management document (each
// of the fourteen policies not decided, the caller's capabilities as given),
// each practice area of the library with its specializations, and no
// availability or reference (each list empty) // DEV-001
const MANAGED = [
  ["eligibility", "jurisdiction"],
  ["fee", "jurisdiction"],
  ["fee", "platform"],
  ["payment_flow", "jurisdiction"],
  ["scheduling", "jurisdiction"],
  ["bookability", "jurisdiction"],
  ["referral", "jurisdiction"],
  ["cancellation", "jurisdiction"],
  ["refund", "jurisdiction"],
  ["practice_area_request", "jurisdiction"],
  ["practice_area_request", "platform"],
  ["profile_photo", "platform"],
  ["complaint", "jurisdiction"],
  ["engagement", "jurisdiction"],
];
function catalogReadsOf(w, capabilities = {}) {
  const rows = (list) => Promise.resolve({ kind: "rows", rows: list });
  const overviewOf = (j) => ({
    jurisdiction_id: j.id,
    code: j.code,
    name: j.name,
    region_type: j.region_type,
    lifecycle_state: j.lifecycle_state,
    updated_at: j.updated_at,
    licensed_attorneys: 0,
    approved_attorneys: 0,
    listed: false,
    required_gates: 0,
    passed_gates: 0,
    authorization_active: false,
    core_policies_selected: 0,
    regulatory_modes: 0,
  });
  return async () =>
    Object.freeze({
      overview: () => rows(w.jurisdictions.map(overviewOf)),
      management: async (id) => {
        const j = w.jurisdictions.find((candidate) => candidate.id === id);
        return {
          kind: "document",
          value:
            j === undefined
              ? null
              : {
                  jurisdiction: {
                    id: j.id,
                    code: j.code,
                    name: j.name,
                    region_type: j.region_type,
                    lifecycle_state: j.lifecycle_state,
                    updated_at: j.updated_at,
                  },
                  overview: overviewOf(j),
                  capabilities: {
                    manage_jurisdiction_configuration: true,
                    manage_policy_configuration: true,
                    authorize_jurisdiction_launch: true,
                    ...capabilities,
                  },
                  regulatory_modes: [],
                  policies: MANAGED.map(([type_code, scope]) => ({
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
                  })),
                  practice_areas: [],
                },
        };
      },
      library: () =>
        rows(
          w.practice_areas.map((a) => {
            const subs = w.practice_area_subcategories.filter(
              (sub) => sub.practice_area_id === a.id,
            );
            return {
              practice_area_id: a.id,
              code: a.code,
              name: a.name,
              active: a.active,
              subcategories: subs.length,
              active_subcategories: subs.filter((sub) => sub.active).length,
              attorneys_authorised: 0,
              jurisdictions_authorised: 0,
              open_requests: 0,
              has_presentation: false,
              referenced: subs.length > 0,
            };
          }),
        ),
      areaJurisdictions: () => rows([]),
      references: () => rows([]),
      attorneyAuthenticator: async () => ({ kind: "document", value: null }),
    });
}
const firstPage = { searchParams: Promise.resolve({}) };

test("SR-4. the staff home links only to the surfaces the caller holds, and refused callers see a fixed message and no surface", async () => {
  const { w, admin, scoped, plain } = world();
  // DEV-001 pass 6 (PASS6-SPEC §3.4, Staff.dc.html Dashboard): the database
  // answers the verification queues for this holder of
  // manage_attorney_verification; the dashboard's figure and tasks link to
  // them, then the staff tools follow.
  const queue = (name, value) => ({ queue: name, value, marker_at: null });
  const home = await render(
    "app/staff/page.tsx",
    sources(w, admin),
    undefined,
    dashboardReads([
      queue("verification.under_review", 2),
      queue("practice_areas.waiting", 1),
      queue("practice_areas.information_requested", 0),
    ]),
  );
  assert.deepEqual(home.log, ["connection"]);
  assert.deepEqual(home.hrefs, [
    // DEV-001 pass 6: the headline figure, then the two tasks.
    "/staff/verification",
    "/staff/verification",
    "/staff/verification/practice-areas",
    "/staff/verification",
    "/staff/policies",
    "/staff/jurisdictions",
    "/staff/launch",
    "/staff/catalog",
    "/staff/capabilities",
    // MVP-001 S11 PS-A6: break-glass access, which every active staff member
    // may request (in the security and audit area).
    "/staff/break-glass",
    "/staff/intake-configuration",
    // MVP-001 S3 part 2: the review, for a manage_intake_configuration grant.
    "/staff/jurisdiction-review",
  ]);
  assert.equal(home.html.includes("<form"), false);
  assert.ok(
    home.metadata.robots.index === false &&
      home.metadata.robots.follow === false,
  );
  assert.deepEqual(
    (await render("app/staff/page.tsx", sources(w, scoped))).hrefs,
    ["/staff/policies", "/staff/break-glass"],
  );
  // MVP-001 S11 PS-A6 re-pin: an active staff member without any grant sees
  // exactly the break-glass request surface (a Staff Profile alone opens it)
  // and no other.
  const none = await render("app/staff/page.tsx", sources(w, plain));
  assert.deepEqual(none.hrefs, ["/staff/break-glass"]);
  assert.equal(none.text.includes("No staff tools available"), false);
  // DEV-001 release 6 (pass 18b): each admitted render schedules the general
  // read-path drain once; a refused one schedules none.
  const { drains } = await import(target("read-path-drain.mjs"));
  const scheduled = drains.length;
  assert.ok(scheduled >= 3);
  assert.ok(drains.every((scope) => scope === null));
  const anonymous = await render(
    "app/staff/page.tsx",
    configurationSources(w, null),
  );
  // DEV-001: back to the staff home after signing in.
  assert.deepEqual(anonymous.hrefs, ["/sign-in?continuation=%2Fstaff"]);
  assert.ok(anonymous.text.includes("Sign in to continue"));
  assert.equal(drains.length, scheduled);
});

test("SR-5. every surface refuses a caller without its capability with no form and no configuration data, and an unavailable view writes one log line naming the route", async () => {
  const { w, a, plain } = world();
  const version = addPolicyVersion(w, { jurisdiction_id: a });
  const pages = [
    ["app/staff/policies/page.tsx", firstPage],
    [
      "app/staff/policies/[version]/page.tsx",
      { params: Promise.resolve({ version: version.id }) },
    ],
    ["app/staff/jurisdictions/page.tsx", firstPage],
    [
      "app/staff/jurisdictions/[jurisdiction]/page.tsx",
      { params: Promise.resolve({ jurisdiction: a }) },
    ],
    ["app/staff/launch/page.tsx", firstPage],
    [
      "app/staff/launch/[jurisdiction]/page.tsx",
      { params: Promise.resolve({ jurisdiction: a }) },
    ],
    ["app/staff/catalog/page.tsx", firstPage],
    // DEV-001 release 6 (pass 18c): one practice area's page and one
    // attorney's authenticator reset // DEV-001
    [
      "app/staff/catalog/[area]/page.tsx",
      { params: Promise.resolve({ area: addPracticeArea(w, 9) }) },
    ],
    [
      "app/staff/attorneys/[attorney]/authenticator/page.tsx",
      { params: Promise.resolve({ attorney: plain.userId }) },
    ],
    ["app/staff/capabilities/page.tsx", firstPage],
    [
      "app/staff/capabilities/[member]/page.tsx",
      { params: Promise.resolve({ member: plain.userId }) },
    ],
    ["app/staff/intake-configuration/page.tsx", firstPage],
    // MVP-001 S2.
    ["app/staff/jobs/page.tsx", firstPage],
    // MVP-001 S3 part 2.
    ["app/staff/jurisdiction-review/page.tsx", firstPage],
  ];
  for (const [path, props] of pages) {
    const denied = await render(path, sources(w, plain), props);
    assert.ok(denied.text.includes("not available"), path);
    assert.ok(denied.text.includes("No access"), path);
    assert.equal(denied.html.includes("<form"), false, path);
    assert.equal(denied.html.includes("<table"), false, path);
    assert.equal(denied.text.includes("SYN_A"), false, path);
    assert.deepEqual(denied.hrefs, ["/staff"], path);
    assert.ok(denied.metadata.robots.index === false, path);
    const unavailable = await render(
      path,
      { ...sources(w, plain), reads: async () => null },
      props,
    );
    assert.ok(unavailable.text.includes("unavailable"), path);
    assert.equal(unavailable.html.includes("<form"), false, path);
    assert.deepEqual(unavailable.hrefs, [], path);
    const route = path.replace(/^app/, "").replace(/\/page\.tsx$/, "");
    assert.deepEqual(
      unavailable.log,
      [
        "connection",
        {
          level: "warn",
          event: "staff_configuration.view_unavailable",
          fields: { route, outcome: "unavailable" },
        },
      ],
      path,
    );
  }
});

test("SR-6. development configuration is offered and marked only where the database records development or staging, and policy changes are not offered on an unbound environment", async () => {
  const { w, a, admin } = world();
  addPolicyVersion(w, {
    jurisdiction_id: a,
    development_only: true,
    effective_from: stamp(w.now - 1000),
  });
  const development = await render(
    "app/staff/policies/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.ok(
    development.text.includes("Database environment: Development database."),
  );
  // DEV-001 release 6 (pass 18e): owner decision #53's wording; as strict.
  assert.ok(
    development.text.includes(
      "Create as a development test policy, not a regulatory requirement (development or staging only)",
    ),
  );
  assert.ok(
    development.text.includes(
      "Development test policy — not a regulatory requirement",
    ),
  );
  assert.ok(development.html.includes('name="development_only"'));
  production(w);
  const productionView = await render(
    "app/staff/policies/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.equal(productionView.html.includes('name="development_only"'), false);
  // DEV-001 release 4 (pass 15b): the page also holds the list's filters, a
  // GET search form that changes nothing; the creation form is still there.
  assert.ok(productionView.html.includes('name="policy_type"'));
  assert.ok(productionView.html.includes('name="parameters"'));
  // The existing development configuration row stays marked as such.
  // DEV-001 release 6 (pass 18e): owner decision #53's wording; as strict.
  assert.ok(
    productionView.text.includes(
      "Development test policy — not a regulatory requirement",
    ),
  );
  w.deployment_environment = null;
  const unrecorded = await render(
    "app/staff/policies/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.ok(unrecorded.text.includes("Policy changes are refused"));
  // DEV-001 release 4 (pass 15b): nothing but the filters' GET search form,
  // which posts nothing and holds only the three filter selects.
  const searches = [
    ...unrecorded.html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g),
  ].map((m) => m[0]);
  assert.equal(searches.length, 1);
  assert.match(
    searches[0],
    // DEV-001 release 6 (pass 17a) re-pin: the shared GET form (next/form)
    // sends no method attribute (GET, the HTML default).
    /^<form class="st-pol-filters" role="search" aria-label="Filter policy versions" action="\/staff\/policies">/,
  );
  assert.deepEqual(
    [...searches[0].matchAll(/name="([^"]+)"/g)].map((m) => m[1]),
    ["type", "scope", "status"],
  );
  assert.equal(
    unrecorded.html.replace(searches[0], "").includes("<form"),
    false,
  );
});

test("SR-7. a policy version offers only the changes its state allows; a scoped caller sees only its own scope; the catalog is refused without the global grant", async () => {
  const { w, a, admin, scoped } = world();
  const b = addJurisdiction(w, 2, "SYN_B");
  const draft = addPolicyVersion(w, { jurisdiction_id: a });
  const other = addPolicyVersion(w, { jurisdiction_id: b });
  const view = await render(
    "app/staff/policies/[version]/page.tsx",
    sources(w, scoped),
    { params: Promise.resolve({ version: draft.id }) },
  );
  assert.ok(view.text.includes("Move to Internal review"));
  assert.equal(view.text.includes("Move to Approved"), false);
  assert.ok(view.text.includes("Revise this draft"));
  assert.ok(view.text.includes("Add an authority reference"));
  assert.ok(
    view.html.includes(
      `name="expected_updated_at" value="${draft.updated_at}"`,
    ),
  );
  const denied = await render(
    "app/staff/policies/[version]/page.tsx",
    sources(w, scoped),
    { params: Promise.resolve({ version: other.id }) },
  );
  assert.equal(denied.html.includes("<form"), false);
  assert.equal(denied.text.includes(other.version_label), false);
  const list = await render(
    "app/staff/policies/page.tsx",
    sources(w, scoped),
    firstPage,
  );
  assert.ok(list.hrefs.includes(`/staff/policies/${draft.id}`));
  assert.equal(list.hrefs.includes(`/staff/policies/${other.id}`), false);
  const catalog = await render(
    "app/staff/catalog/page.tsx",
    sources(w, scoped),
    firstPage,
  );
  assert.ok(catalog.text.includes("No access"));
  // DEV-001 pass 6: an area with one switched-off subcategory.
  const area = addPracticeArea(w, 1);
  addSubcategory(w, area, 1, { name: "Synthetic sub off", active: false });
  // DEV-001 release 6 (pass 18c): the catalog is the practice-area library,
  // read from the library function; each area opens its own page and "New
  // practice area" its panel beside the table (?area=new) // DEV-001
  const adminCatalog = await render(
    "app/staff/catalog/page.tsx",
    sources(w, admin),
    firstPage,
    dashboardReads(),
    catalogReadsOf(w),
  );
  assert.ok(adminCatalog.text.includes("New practice area"));
  assert.ok(adminCatalog.text.includes("Synthetic area 1"));
  assert.ok(adminCatalog.hrefs.includes(`/staff/catalog/${area}`));
  assert.ok(adminCatalog.hrefs.includes("/staff/catalog?area=new"));
  assert.equal(adminCatalog.text.includes("Synthetic sub off"), false);
  const newArea = await render(
    "app/staff/catalog/page.tsx",
    sources(w, admin),
    { searchParams: Promise.resolve({ area: "new" }) },
    dashboardReads(),
    catalogReadsOf(w),
  );
  assert.ok(newArea.text.includes("Add practice area"));
  // A library that cannot be read shows no table and no area // DEV-001
  const unreadable = await render(
    "app/staff/catalog/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.equal(unreadable.text.includes("Synthetic area 1"), false);
  assert.equal(unreadable.hrefs.includes(`/staff/catalog/${area}`), false);
  // DEV-001 pass 6: each area's subcategories, their changes and their
  // creation form (pass 18c: on the area's own page) // DEV-001
  const areaRecord = await render(
    "app/staff/catalog/[area]/page.tsx",
    sources(w, admin),
    { params: Promise.resolve({ area }) },
    dashboardReads(),
    catalogReadsOf(w),
  );
  assert.ok(areaRecord.text.includes("Specializations"));
  assert.ok(areaRecord.text.includes("Synthetic sub off"));
  assert.ok(areaRecord.text.includes("Switch on"));
  assert.ok(areaRecord.text.includes("Require approval"));
  assert.ok(areaRecord.text.includes("Add subcategory"));
  const scopedArea = await render(
    "app/staff/catalog/[area]/page.tsx",
    sources(w, scoped),
    { params: Promise.resolve({ area }) },
    dashboardReads(),
    catalogReadsOf(w),
  );
  assert.equal(scopedArea.html.includes("<form"), false);
  assert.equal(scopedArea.text.includes("Synthetic sub off"), false);
  for (const html of [adminCatalog.html, newArea.html, areaRecord.html]) {
    assert.equal(html.includes("style="), false);
  }
});

test("SR-8. launch offers gate changes and authorization only to their own capability holders, and nobody is offered a grant to themselves", async () => {
  const { w, a, admin } = world();
  addGate(w, a, "synthetic_gate");
  const launcher = addStaff(w, 20);
  grant(w, launcher.userId, "authorize_jurisdiction_launch", {
    jurisdiction_id: a,
  });
  const props = { params: Promise.resolve({ jurisdiction: a }) };
  const asLauncher = await render(
    "app/staff/launch/[jurisdiction]/page.tsx",
    sources(w, launcher),
    props,
  );
  assert.ok(asLauncher.text.includes("Grant launch authorization"));
  // DEV-001 release 4 (pass 15a): a gate change is not offered to the
  // launcher: it is shown only as not available, with the reason, and no
  // gate field of any kind is rendered.
  assert.equal(
    asLauncher.html.includes("<summary>Define a launch gate</summary>"),
    false,
  );
  assert.ok(
    asLauncher.text.includes(
      "Not available yet — you don't have permission to manage this jurisdiction's configuration.",
    ),
  );
  assert.equal(asLauncher.html.includes('name="gate_code"'), false);
  assert.equal(asLauncher.html.includes('name="evaluation_status"'), false);
  assert.ok(asLauncher.text.includes("0 of 1"));
  const asAdmin = await render(
    "app/staff/launch/[jurisdiction]/page.tsx",
    sources(w, admin),
    props,
  );
  assert.ok(asAdmin.html.includes("<summary>Define a launch gate</summary>"));
  assert.ok(asAdmin.html.includes('name="evaluation_status"'));
  const self = await render(
    "app/staff/capabilities/[member]/page.tsx",
    sources(w, admin),
    { params: Promise.resolve({ member: admin.userId }) },
  );
  assert.ok(self.text.includes("You cannot grant capabilities to yourself."));
  assert.equal(self.html.includes('name="capability_code"'), false);
  const otherMember = await render(
    "app/staff/capabilities/[member]/page.tsx",
    sources(w, admin),
    { params: Promise.resolve({ member: launcher.userId }) },
  );
  assert.ok(otherMember.html.includes('name="capability_code"'));
  assert.ok(otherMember.text.includes("authorize_jurisdiction_launch"));
});

test("SR-9. D-4: the verification queue page links to its neighbouring pages (DEV-001: the other staff tools are in the staff layout's navigation)", async () => {
  const w = createVerificationWorld();
  const a = addVerificationJurisdiction(w, 1, "SYN_A");
  for (let n = 0; n < 30; n += 1) {
    const attorney = addAttorney(w, 100 + n, "under_review");
    w.attorney_profiles.at(-1).updated_at = stamp(w.now - n * 1000);
    addLicense(w, attorney.attorneyId, a);
  }
  const reviewer = addVerificationStaff(w, 30);
  addVerificationGrant(w, reviewer.userId);
  const first = await render(
    "app/staff/verification/page.tsx",
    staffSources(w, reviewer.authId),
    firstPage,
  );
  assert.ok(first.text.includes("Page 1 of the queue."));
  assert.ok(first.text.includes("More of the queue is on the next page."));
  assert.ok(first.hrefs.includes("/staff/verification?page=2"));
  assert.equal(first.text.includes("Previous page"), false);
  // DEV-001: the owner's UI/UX design reaches the other staff tools through
  // the staff layout's navigation (SR-13), so the queue page itself links
  // only its rows and its neighbouring pages.
  // DEV-001 (journey fixes, S-APP-1): and the design's stage tabs.
  // DEV-001 release 4 (pass 15a): in the design's order (All first; Under
  // review stays the default), and each row opens its record in the panel
  // beside the list (?record=), keeping the tab and page.
  // DEV-001 release 6 (pass 18d) re-pin: each row opens the full-width
  // application review page (/staff/verification/<attorney>), the primary
  // view; no row link opens the side panel any more.
  const isRow = (h) => /^\/staff\/verification\/[0-9a-f-]{36}$/.test(h);
  assert.equal(first.hrefs.filter((h) => /[?&]record=/.test(h)).length, 0);
  assert.deepEqual(
    first.hrefs.filter((h) => !isRow(h)),
    [
      "/staff/verification?stage=all",
      "/staff/verification",
      "/staff/verification?stage=applicant",
      "/staff/verification?stage=approved",
      // DEV-001 release 6 (pass 18a): "Approved — not listed".
      "/staff/verification?stage=unlisted",
      "/staff/verification?stage=suspended",
      "/staff/verification?page=2",
    ],
  );
  assert.equal(first.hrefs.filter(isRow).length, 25);
  const second = await render(
    "app/staff/verification/page.tsx",
    staffSources(w, reviewer.authId),
    { searchParams: Promise.resolve({ page: "2" }) },
  );
  assert.ok(second.text.includes("This is the last page."));
  assert.ok(second.hrefs.includes("/staff/verification"));
  assert.equal(second.hrefs.includes("/staff/verification?page=3"), false);
  assert.equal(second.hrefs.filter(isRow).length, 5);
  assert.equal(second.hrefs.filter((h) => /[?&]record=/.test(h)).length, 0);
  // A page value the server does not accept shows the first page.
  const odd = await render(
    "app/staff/verification/page.tsx",
    staffSources(w, reviewer.authId),
    { searchParams: Promise.resolve({ page: ["2", "3"] }) },
  );
  assert.ok(odd.text.includes("Page 1 of the queue."));
});

// ---------------------------------------------------------------------------
// MVP-001 S2: the operational job view
// ---------------------------------------------------------------------------

function jobWorld() {
  const w = createWorld();
  const operator = addStaff(w, 50, { name: "Synthetic Operator" });
  grant(w, operator.userId, "manage_operational_jobs");
  const plain = addStaff(w, 51);
  const escalated = addJob(w, { state: "escalated" });
  const overdue = addJob(w, { available_at: stamp(w.now - 5_000) });
  const running = addJob(w, {
    state: "running",
    available_at: stamp(w.now + 90_000),
  });
  const done = addJob(w, { state: "completed" });
  const cancelled = addJob(w, { state: "cancelled" });
  return { w, operator, plain, escalated, overdue, running, done, cancelled };
}

const jobsPage = (query = {}) => ({ searchParams: Promise.resolve(query) });

test("SR-10. the job view is listed for its capability holders, shows escalated jobs first with retry and cancel, and never a message, worker, or subject data", async () => {
  const j = jobWorld();
  const home = await render("app/staff/page.tsx", sources(j.w, j.operator));
  // MVP-001 S11 PS-A6 re-pin: and the break-glass request surface every
  // active staff member sees.
  assert.deepEqual(home.hrefs, ["/staff/jobs", "/staff/break-glass"]);
  assert.ok(home.text.includes("Operational jobs"));
  const view = await render(
    "app/staff/jobs/page.tsx",
    sources(j.w, j.operator),
    jobsPage(),
  );
  assert.deepEqual(view.log, ["connection"]);
  assert.ok(view.metadata.robots.index === false);
  assert.ok(view.text.includes("Escalated jobs"));
  assert.ok(view.text.includes("synthetic.check"));
  assert.ok(view.text.includes("unknown_job_type"));
  assert.ok(view.text.includes("1 of 1"));
  assert.ok(view.text.includes(j.escalated.subject_id));
  assert.ok(view.text.includes("Retry this job"));
  assert.ok(view.text.includes("Cancel this job"));
  assert.equal(view.html.match(/<form/g).length, 2);
  assert.equal(
    view.html.match(new RegExp(`name="job" value="${j.escalated.id}"`, "g"))
      .length,
    2,
  );
  // Only the escalated group is listed: no other job's id appears.
  for (const other of [j.overdue, j.running, j.done, j.cancelled]) {
    assert.equal(view.html.includes(other.id), false);
  }
  assert.equal(view.text.includes("Synthetic message never shown"), false);
  assert.equal(view.html.includes("synthetic-worker"), false);
  // DEV-001: the owner's UI/UX design: the group tabs only (the other staff
  // tools are in the staff layout's navigation, SR-13), the current group
  // marked.
  assert.deepEqual(view.hrefs, [
    "/staff/jobs",
    "/staff/jobs?state=open",
    "/staff/jobs?state=finished",
  ]);
  assert.ok(
    view.html.includes(
      'class="w-tb on" href="/staff/jobs" aria-current="page"',
    ),
  );
  assert.equal(view.html.match(/aria-current="page"/g).length, 1);
});

test("SR-11. waiting and running jobs show that they wait for a worker run, finished jobs offer no change, and every group pages on its own address", async () => {
  const j = jobWorld();
  const open = await render(
    "app/staff/jobs/page.tsx",
    sources(j.w, j.operator),
    jobsPage({ state: "open" }),
  );
  assert.ok(open.text.includes("Waiting or running jobs"));
  assert.ok(open.text.includes("waiting for a worker run"));
  assert.ok(open.text.includes("lease until"));
  assert.equal(open.text.includes("Retry this job"), false);
  assert.equal(open.html.match(/<form/g).length, 2);
  assert.equal(open.html.includes(j.escalated.id), false);
  const finished = await render(
    "app/staff/jobs/page.tsx",
    sources(j.w, j.operator),
    jobsPage({ state: "finished" }),
  );
  assert.ok(finished.text.includes("Completed at"));
  assert.ok(finished.text.includes("Cancelled"));
  assert.equal(finished.html.includes("<form"), false);
  // A group with no jobs says so; paging keeps the group in its addresses.
  const empty = createWorld();
  const operator = addStaff(empty, 60);
  grant(empty, operator.userId, "manage_operational_jobs");
  const none = await render(
    "app/staff/jobs/page.tsx",
    sources(empty, operator),
    jobsPage({ state: "open" }),
  );
  assert.ok(none.text.includes("There are no waiting or running jobs."));
  for (let n = 0; n < 27; n += 1) {
    addJob(empty, { available_at: stamp(empty.now + 1_000 + n) });
  }
  const first = await render(
    "app/staff/jobs/page.tsx",
    sources(empty, operator),
    jobsPage({ state: "open" }),
  );
  // The markup escapes the separator.
  assert.ok(first.hrefs.includes("/staff/jobs?state=open&amp;page=2"));
  const second = await render(
    "app/staff/jobs/page.tsx",
    sources(empty, operator),
    jobsPage({ state: "open", page: "2" }),
  );
  assert.ok(second.hrefs.includes("/staff/jobs?state=open"));
  assert.ok(second.text.includes("There are no more jobs."));
  // A value the server does not accept shows the escalated group.
  const odd = await render(
    "app/staff/jobs/page.tsx",
    sources(j.w, j.operator),
    jobsPage({ state: ["open", "finished"], page: "x" }),
  );
  assert.ok(odd.text.includes("Escalated jobs"));
  // Without the capability nothing of the view is shown.
  const denied = await render(
    "app/staff/jobs/page.tsx",
    sources(j.w, j.plain),
    jobsPage({ state: "open" }),
  );
  assert.ok(denied.text.includes("No access"));
  assert.equal(denied.html.includes("synthetic.check"), false);
});

test("SR-12. MVP-001 S3 part 2: the jurisdiction assessment review lists the Intakes awaiting review with each in-scope assessment and its two decisions, shows several jurisdictions as several, and never a client, description or answer", async () => {
  const { w, a, admin, plain } = world();
  const b = addJurisdiction(w, 2, "SYN_B");
  const several = addReviewIntake(w);
  const inA = addAssessment(w, several.id, a);
  addAssessment(w, several.id, b, {
    review_status: "not_confirmed",
    reviewed_at: stamp(w.now - 1000),
    reviewed_by_user_id: admin.userId,
  });
  const none = addReviewIntake(w);
  const view = await render(
    "app/staff/jurisdiction-review/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.deepEqual(view.log, ["connection"]);
  assert.ok(view.metadata.robots.index === false);
  // DEV-001 release 4 (pass 15a): each Intake as a legal matter by its short
  // reference (the full id only under Technical details), its basis in
  // words.
  const ref = (id) =>
    `${id.replace(/-/g, "").slice(0, 4)}-${id.replace(/-/g, "").slice(4, 8)}`.toUpperCase();
  assert.ok(view.text.includes(`Legal matter · Ref. ${ref(several.id)}`));
  assert.equal(view.text.includes(`Intake ${several.id}`), false);
  assert.ok(view.text.includes("Several jurisdictions named; none is chosen"));
  // DEV-001 pass 15c: the jurisdiction by its name, never its code.
  assert.ok(view.text.includes("Synthetic SYN_A"));
  assert.equal(view.text.includes("(SYN_A)"), false);
  assert.ok(view.text.includes("Not reviewed"));
  assert.ok(view.text.includes("Not confirmed"));
  assert.ok(view.text.includes("By you ·"));
  assert.ok(view.text.includes("never decides which law applies"));
  // Exactly the two decision forms of the one unreviewed assessment.
  assert.equal(view.html.match(/<form/g).length, 2);
  assert.equal(
    view.html.match(new RegExp(`name="assessment" value="${inA.id}"`, "g"))
      .length,
    2,
  );
  assert.ok(view.html.includes('name="decision" value="confirmed"'));
  assert.ok(view.html.includes('name="decision" value="not_confirmed"'));
  assert.ok(view.text.includes("Confirm: may be relevant"));
  assert.equal(view.text.includes(none.id), false);
  assert.doesNotMatch(
    view.text,
    /description|answer|voice|client_id|governing law is|best match|recommended/i,
  );
  // DEV-001: the owner's UI/UX design: the group tabs only (the other staff
  // tools are in the staff layout's navigation, SR-13).
  assert.deepEqual(view.hrefs, [
    "/staff/jurisdiction-review",
    "/staff/jurisdiction-review?group=unnamed",
  ]);
  // The unnamed group: the Intake that names none, with nothing to choose.
  const unnamed = await render(
    "app/staff/jurisdiction-review/page.tsx",
    sources(w, admin),
    { searchParams: Promise.resolve({ group: "unnamed" }) },
  );
  assert.ok(unnamed.text.includes(`Legal matter · Ref. ${ref(none.id)}`));
  assert.ok(unnamed.text.includes("No jurisdiction named"));
  assert.ok(unnamed.text.includes("there is nothing to review"));
  assert.equal(unnamed.html.includes("<form"), false);
  // A scoped reviewer: its own jurisdiction only, and no unnamed group.
  const scoped = addStaff(w, 13);
  grant(w, scoped.userId, "manage_intake_configuration", {
    jurisdiction_id: b,
  });
  const scopedView = await render(
    "app/staff/jurisdiction-review/page.tsx",
    sources(w, scoped),
    firstPage,
  );
  assert.ok(scopedView.text.includes("No assessment waits for your review."));
  assert.deepEqual(scopedView.hrefs, ["/staff/jurisdiction-review"]);
  const refused = await render(
    "app/staff/jurisdiction-review/page.tsx",
    sources(w, plain),
    firstPage,
  );
  assert.ok(refused.text.includes("No access"));
});

// ---------------------------------------------------------------------------
// DEV-001: the staff workspace navigation (the owner's UI/UX design)
// ---------------------------------------------------------------------------

async function renderLayout(sources, path) {
  wiring.sources = sources;
  wiring.path = path;
  wiring.log.length = 0;
  const module = await page("app/staff/layout.tsx");
  const html = renderToStaticMarkup(
    await module.default({
      children: createElement("p", { id: "page-marker" }, "Page content"),
    }),
  );
  return {
    html,
    hrefs: [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    log: [...wiring.log],
  };
}

function sliceOf(html, open, close) {
  const start = html.indexOf(open);
  if (start < 0) {
    return null;
  }
  return html.slice(start, html.indexOf(close, start) + close.length);
}

const hrefsIn = (html) =>
  html === null ? [] : [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test("SR-13. DEV-001: the staff workspace navigation shows only the destinations whose surfaces the staff home's use case answered for the caller, marks where the caller is, and stands in for no page's own access decision", async () => {
  const { STAFF_SURFACES } = await import(
    real("src/application/staff-configuration.ts")
  );
  const shell = await import(build("src/presentation/staff-workspace.tsx"));
  // Every destination's view is an existing staff page, every staff surface
  // is one destination's view, and only the overview needs no surface.
  const views = shell.STAFF_NAVIGATION.flatMap((group) =>
    group.destinations.flatMap((destination) => destination.views),
  );
  for (const view of views) {
    assert.match(view.href, /^\/staff(\/[a-z-]+)*$/, view.href);
    assert.ok(
      statSync(
        new URL(`app${view.href}/page.tsx`.replace("//", "/"), appRoot),
      ).isFile(),
      view.href,
    );
  }
  assert.deepEqual(
    [...new Set(views.map((view) => view.surface).filter(Boolean))].sort(),
    [...STAFF_SURFACES].sort(),
  );
  // DEV-001 release 6 (pass 18d) re-pin: and the staff notifications (the
  // work waiting in the caller's scope, read from the staff home's own
  // surfaces and the queue counts), which needs no surface either.
  assert.deepEqual(
    views.filter((view) => view.surface === null).map((view) => view.href),
    ["/staff", "/staff/notifications"],
  );
  // Every view is listed once, under exactly one destination.
  assert.equal(new Set(views.map((view) => view.href)).size, views.length);
  // DEV-001 release 6 (pass 18d) re-pin: the owner's grouping (Overview;
  // People; Marketplace; Money; Approvals and Notifications; Settings); the
  // design's Readiness and access matrix are still not shipped.
  assert.deepEqual(
    shell.STAFF_NAVIGATION.map((group) => [
      group.id,
      group.hidden,
      group.destinations.map((destination) => destination.id),
    ]),
    [
      ["home", true, ["overview"]],
      ["people", false, ["applications", "attorneys", "clients"]],
      [
        "marketplace",
        false,
        ["consultations", "jurisdictions", "practice-areas"],
      ],
      ["money", false, ["payments", "refunds", "payment-reviews"]],
      ["attention", true, ["approvals", "notifications"]],
      [
        "settings",
        false,
        ["policies", "forms", "appearance", "staff", "activity", "system"],
      ],
    ],
  );

  const { w, admin, scoped, plain } = world();
  const nav = (html) => hrefsIn(sliceOf(html, '<nav class="st-nav"', "</nav>"));
  const tabs = (html) =>
    hrefsIn(sliceOf(html, '<nav class="w-tabs st-tabs st-vtabs"', "</nav>"));
  // A holder of every configuration capability: exactly the destinations
  // holding the surfaces the staff home answered, each to its first held
  // view, then the account link; the page follows unchanged.
  const full = await renderLayout(sources(w, admin), "/staff/launch");
  // DEV-001 pass 7: the layout asks the gate (without redirecting) first.
  assert.deepEqual(full.log, ["connection", "gate"]);
  // DEV-001 release 6 (pass 18d) re-pin: the owner's grouping, each
  // destination to its first held view: Applications, Attorneys,
  // Jurisdictions, Practice areas, Payments (its Payments & fees view, held
  // through the jurisdiction capabilities; the payments list itself needs
  // the finance grant this caller does not hold), Approvals, Notifications
  // (every staff member), Policies, Forms and Staff & permissions.
  assert.deepEqual(nav(full.html), [
    "/staff",
    "/staff/verification",
    "/staff/attorneys",
    "/staff/jurisdictions",
    "/staff/catalog",
    "/staff/finance/fees",
    "/staff/approvals",
    "/staff/notifications",
    "/staff/policies",
    "/staff/intake-configuration",
    "/staff/capabilities",
  ]);
  assert.equal(full.hrefs.includes("/staff/finance"), false);
  assert.deepEqual(full.hrefs, [
    "/",
    ...nav(full.html),
    "/account/security",
    ...tabs(full.html),
  ]);
  // DEV-001 registration and routing: the frame sits in the signed-in area
  // wrapper, below the account strip (drawn by its stand-in here).
  assert.ok(
    full.html.startsWith('<div class="rz-acct-area"><div class="rzw W st"'),
  );
  assert.ok(
    full.html.endsWith(
      '<p id="page-marker">Page content</p></div></div></div></div></div></div>',
    ),
  );
  // The current destination and its current view are marked, and the
  // destination's held views are its tabs.
  assert.equal(full.html.match(/aria-current="page"/g).length, 2);
  // DEV-001 release 6 (pass 18d) re-pin: Launch belongs to Jurisdictions,
  // whose held views (the directory, Launch, Jurisdiction review) are its
  // tabs.
  assert.ok(
    full.html.includes(
      'class="w-ni on" href="/staff/jurisdictions" aria-current="page"',
    ),
  );
  assert.deepEqual(tabs(full.html), [
    "/staff/jurisdictions",
    "/staff/launch",
    "/staff/jurisdiction-review",
  ]);
  assert.ok(
    full.html.includes(
      'class="w-tb on" href="/staff/launch" aria-current="page"',
    ),
  );
  // A record page belongs to its list's view.
  const record = await renderLayout(
    sources(w, admin),
    "/staff/capabilities/00000000-0000-4000-8000-000000000001",
  );
  assert.ok(
    record.html.includes(
      'class="w-ni on" href="/staff/capabilities" aria-current="page"',
    ),
  );
  // DEV-001 release 6 (pass 18d) re-pin: Staff & permissions holds the
  // staff members' page alone (break-glass access moved to Approvals and
  // the activity log is its own destination), so it shows no tabs.
  assert.deepEqual(tabs(record.html), []);
  assert.equal(record.html.match(/aria-current="page"/g).length, 1);
  // A destination with one held view shows no tabs.
  // DEV-001 release 6 (pass 18d) re-pin: Approvals opens the approvals
  // center (the policy surface), Notifications is every staff member's.
  const policies = await renderLayout(sources(w, scoped), "/staff/policies");
  assert.deepEqual(nav(policies.html), [
    "/staff",
    "/staff/approvals",
    "/staff/notifications",
    "/staff/policies",
  ]);
  assert.deepEqual(tabs(policies.html), []);
  // An active staff member without any grant: the dashboard and break-glass
  // access only.
  // DEV-001 release 6 (pass 18d) re-pin: break-glass access is Approvals'
  // one held view here; the notifications (the work waiting in the caller's
  // scope, none without a grant) are every staff member's.
  const none = await renderLayout(sources(w, plain), "/staff");
  assert.deepEqual(nav(none.html), [
    "/staff",
    "/staff/break-glass",
    "/staff/notifications",
  ]);
  assert.deepEqual(tabs(none.html), []);
  for (const forbidden of [
    "/staff/policies",
    "/staff/verification",
    "/staff/finance",
    "/staff/capabilities",
    "/staff/jobs",
  ]) {
    assert.equal(none.hrefs.includes(forbidden), false, forbidden);
  }
  // On a page the caller does not hold, nothing of it is advertised: the
  // page's own refusal decides, the navigation adds no way in.
  const elsewhere = await renderLayout(sources(w, plain), "/staff/catalog");
  assert.deepEqual(nav(elsewhere.html), [
    "/staff",
    "/staff/break-glass",
    "/staff/notifications",
  ]);
  assert.equal(elsewhere.html.includes('aria-current="page"'), false);
  assert.deepEqual(tabs(elsewhere.html), []);
  // DEV-001: website & appearance studio: a holder of the global
  // manage_site_appearance grant only sees Settings, opening the studio (its
  // one held view, so no tabs); a scoped grant opens nothing.
  const designer = addStaff(w, 13);
  grant(w, designer.userId, "manage_site_appearance");
  const studio = await renderLayout(sources(w, designer), "/staff/appearance");
  assert.deepEqual(nav(studio.html), [
    "/staff",
    "/staff/break-glass",
    "/staff/notifications",
    "/staff/appearance",
  ]);
  assert.ok(
    studio.html.includes(
      'class="w-ni on" href="/staff/appearance" aria-current="page"',
    ),
  );
  assert.deepEqual(tabs(studio.html), []);
  const scopedDesigner = addStaff(w, 14);
  grant(w, scopedDesigner.userId, "manage_site_appearance", {
    jurisdiction_id: addJurisdiction(w, 2, "SYN_B"),
  });
  const scopedStudio = await renderLayout(
    sources(w, scopedDesigner),
    "/staff/appearance",
  );
  assert.deepEqual(nav(scopedStudio.html), [
    "/staff",
    "/staff/break-glass",
    "/staff/notifications",
  ]);
  assert.equal(scopedStudio.html.includes("/staff/appearance"), false);
  const operator = jobWorld();
  const jobs = await renderLayout(
    sources(operator.w, operator.operator),
    "/staff/jobs",
  );
  assert.deepEqual(nav(jobs.html), [
    "/staff",
    "/staff/break-glass",
    "/staff/notifications",
    "/staff/jobs",
  ]);
  // A visitor the staff home does not admit, or a home that cannot be read:
  // the frame with the brand only, no navigation, no account link.
  for (const [name, refused] of [
    ["signed out", configurationSources(w, null)],
    ["unavailable", { ...sources(w, admin), reads: async () => null }],
  ]) {
    const frame = await renderLayout(refused, "/staff");
    assert.deepEqual(frame.hrefs, ["/"], name);
    assert.equal(frame.html.includes("<nav"), false, name);
    assert.ok(
      frame.html.includes('<p id="page-marker">Page content</p>'),
      name,
    );
  }
  // DEV-001 pass 7: a session the gate stops sees the same bare frame, and
  // the staff home is never read (no source is asked anything); the page's
  // own gate sends the request to the step-up page with its exact path.
  const { wiring: layoutWiring } = await import(target("wiring.mjs"));
  layoutWiring.stoppedLayout = true;
  try {
    const asked = [];
    const watched = new Proxy(sources(w, admin), {
      get: (object, key) => {
        asked.push(String(key));
        return object[key];
      },
    });
    const stopped = await renderLayout(watched, "/staff/finance");
    assert.deepEqual(stopped.log, ["connection", "gate"]);
    assert.deepEqual(stopped.hrefs, ["/"]);
    assert.equal(stopped.html.includes("<nav"), false);
    assert.ok(stopped.html.includes('<p id="page-marker">Page content</p>'));
    assert.deepEqual(asked, []);
  } finally {
    layoutWiring.stoppedLayout = false;
  }
  // The frame offers no form, field or button of its own.
  assert.doesNotMatch(full.html, /<form|<input|<select|<textarea|<button/);
});

// DEV-001: the owner's UI/UX design's Attorneys list, over the existing
// compliance workspace use case and its administration reads (synthetic).
function administration(w, who, records) {
  const calls = [];
  return {
    calls,
    sources: {
      staff: sources(w, who),
      reads: async () => ({
        complianceSummary: async () => ({ kind: "rows", rows: [] }),
        complianceRecords: async (section, offset) => {
          calls.push([section, offset]);
          return records === null ? null : { kind: "rows", rows: records };
        },
        // DEV-001 release 6 staging fixes: the database's search of a
        // profile stage's whole list (a literal, case-insensitive contains).
        profileStageMatching: async (section, search, offset) => {
          calls.push([section, search, offset]);
          return records === null
            ? null
            : {
                kind: "rows",
                rows: records.filter((row) =>
                  row.display_name
                    .toLocaleLowerCase()
                    .includes(search.toLocaleLowerCase()),
                ),
              };
        },
        policyChanges: async () => ({ kind: "rows", rows: [] }),
        jurisdictionNames: async () => ({ kind: "rows", rows: [] }),
      }),
      writes: async () => null,
      environment: () => null,
    },
  };
}

const profileRow = (w, n, state) => ({
  record_type: "attorney_profile",
  record_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  attorney_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  display_name: `Synthetic Attorney ${n}`,
  profile_state: state,
  jurisdiction_id: null,
  status_code: null,
  recorded_at: stamp(w.now - n * 1000),
  lapses_on: null,
});

test("SR-14. DEV-001: the Attorneys list shows the attorney records only to holders of manage_attorney_verification, one profile stage at a time, links a profile's lifecycle page only for the global grant, and refuses everyone else with no record", async () => {
  const { w, a, admin, plain } = world();
  const STAGE_HREFS = [
    "/staff/attorneys?section=under_review",
    "/staff/attorneys?section=approved",
    "/staff/attorneys?section=suspended",
    "/staff/attorneys?section=removed",
  ];
  // A global holder: the first stage, each row opening its lifecycle page.
  const global = administration(w, admin, [profileRow(w, 70, "under_review")]);
  const first = await render(
    "app/staff/attorneys/page.tsx",
    global.sources,
    firstPage,
  );
  assert.deepEqual(first.log, ["connection"]);
  assert.deepEqual(global.calls, [["under_review", 0]]);
  assert.ok(first.metadata.robots.index === false);
  assert.ok(first.text.includes("Applications under review"));
  assert.ok(first.text.includes("Synthetic Attorney 70"));
  assert.deepEqual(first.hrefs, [
    ...STAGE_HREFS,
    "/staff/attorneys/00000000-0000-4000-8000-000000000070",
  ]);
  assert.ok(
    first.html.includes(
      'class="w-tb on" href="/staff/attorneys?section=under_review" aria-current="page"',
    ),
  );
  // DEV-001 release 6 (pass 18d) re-pin: one form, the GET search (by
  // name) that narrows the page shown; no form posts anything.
  assert.equal(first.html.match(/<form\b/g).length, 1);
  assert.ok(first.html.includes('role="search" aria-label="Search attorneys"'));
  assert.doesNotMatch(first.html, /method="post"|name="\$ACTION/i);
  // DEV-001 release 6 staging fixes re-pin (the owner's decision of
  // 2026-12-07): the search is the database's, over the stage's whole list
  // (the trimmed text is sent, never filtered in the page), the pages carry
  // it, and a search matching nothing says so.
  const searched = administration(w, admin, [
    profileRow(w, 70, "under_review"),
    profileRow(w, 74, "under_review"),
  ]);
  const narrowed = await render(
    "app/staff/attorneys/page.tsx",
    searched.sources,
    {
      searchParams: Promise.resolve({ q: "  attorney 74 " }),
    },
  );
  assert.deepEqual(searched.calls, [["under_review", "attorney 74", 0]]);
  assert.ok(narrowed.text.includes("Synthetic Attorney 74"));
  assert.equal(narrowed.text.includes("Synthetic Attorney 70"), false);
  assert.ok(
    narrowed.text.includes(
      "Profiles at this stage whose name contains “attorney 74”, across every page.",
    ),
  );
  assert.ok(narrowed.hrefs.includes("/staff/attorneys?section=under_review"));
  const paged = administration(w, admin, [profileRow(w, 74, "under_review")]);
  const second = await render("app/staff/attorneys/page.tsx", paged.sources, {
    searchParams: Promise.resolve({ q: "74", page: "2" }),
  });
  assert.deepEqual(paged.calls, [["under_review", "74", 25]]);
  assert.ok(
    second.hrefs.includes(
      "/staff/attorneys?section=under_review&amp;q=74&amp;page=1",
    ),
  );
  const nothing = await render(
    "app/staff/attorneys/page.tsx",
    searched.sources,
    {
      searchParams: Promise.resolve({ q: ["70", "74"] }),
    },
  );
  assert.ok(nothing.text.includes("Synthetic Attorney 70"));
  assert.ok(nothing.text.includes("Synthetic Attorney 74"));
  const none = await render("app/staff/attorneys/page.tsx", searched.sources, {
    searchParams: Promise.resolve({ q: "nobody" }),
  });
  assert.ok(none.text.includes("No profile at this stage matches the search."));
  // A profile stage is read as asked; any other section shows the first
  // stage (the page lists attorney profiles only).
  const removed = administration(w, admin, [profileRow(w, 71, "removed")]);
  await render("app/staff/attorneys/page.tsx", removed.sources, {
    searchParams: Promise.resolve({ section: "removed", page: "2" }),
  });
  assert.deepEqual(removed.calls, [["removed", 25]]);
  const other = administration(w, admin, []);
  const fallback = await render("app/staff/attorneys/page.tsx", other.sources, {
    searchParams: Promise.resolve({ section: "waitlist" }),
  });
  assert.deepEqual(other.calls, [["under_review", 0]]);
  assert.ok(fallback.text.includes("There is nothing in this section."));
  // A jurisdiction-scoped holder reads the records but opens no lifecycle
  // page (it needs the global grant).
  const reviewer = addStaff(w, 14);
  grant(w, reviewer.userId, "manage_attorney_verification", {
    jurisdiction_id: a,
  });
  const scoped = administration(w, reviewer, [
    profileRow(w, 72, "under_review"),
  ]);
  const scopedView = await render(
    "app/staff/attorneys/page.tsx",
    scoped.sources,
    firstPage,
  );
  assert.ok(scopedView.text.includes("Synthetic Attorney 72"));
  assert.deepEqual(scopedView.hrefs, STAGE_HREFS);
  // A staff member holding none of the compliance capabilities, and one
  // holding another compliance capability but not the attorney records:
  // the fixed refusal, no record read and none shown.
  const holds = addStaff(w, 15);
  grant(w, holds.userId, "manage_legal_holds");
  for (const who of [plain, holds]) {
    const refused = administration(w, who, [profileRow(w, 73, "under_review")]);
    const view = await render(
      "app/staff/attorneys/page.tsx",
      refused.sources,
      firstPage,
    );
    assert.deepEqual(refused.calls, []);
    assert.ok(view.text.includes("Attorneys not available"));
    assert.ok(view.text.includes("No access"));
    assert.equal(view.text.includes("Synthetic Attorney"), false);
    assert.deepEqual(view.hrefs, ["/staff"]);
  }
  // Records that cannot be read: the unavailable page and its one log line.
  const broken = administration(w, admin, null);
  const unavailable = await render(
    "app/staff/attorneys/page.tsx",
    broken.sources,
    firstPage,
  );
  assert.ok(unavailable.text.includes("Attorneys unavailable"));
  assert.deepEqual(unavailable.hrefs, []);
  assert.deepEqual(unavailable.log, [
    "connection",
    {
      level: "warn",
      event: "staff_configuration.view_unavailable",
      fields: { route: "/staff/attorneys", outcome: "unavailable" },
    },
  ]);
  // The page asks only the compliance workspace use case, with the trusted
  // administration sources, and reads only its query values. DEV-001
  // release 6 (pass 18d) re-pin: three. DEV-001 release 6 staging fixes
  // re-pin: the search q goes to the use case, which trims and bounds it and
  // reads it only as text (any other shape searches nothing).
  const code = codeOf(read("app/staff/attorneys/page.tsx"));
  assert.ok(
    code.includes(
      "  const { section, page, q } = await searchParams;\n  const workspace = await resolveComplianceWorkspace(\n    ADMINISTRATION_SOURCES,\n    STAGES.some((stage) => stage === section) ? section : undefined,\n    page,\n    q,\n  );",
    ),
  );
  // DEV-001 release 6 staging fixes (L5) re-pin: and once more where the
  // page hands its query values to the step-up gate // DEV-001
  assert.equal(code.match(/\bsearchParams\b/g).length, 4);
  assert.equal(code.match(/await /g).length, 4);
  assert.doesNotMatch(code, /\bparams\b|STAFF_CONFIGURATION_SOURCES/);
});

// ---------------------------------------------------------------------------
// DEV-001 release 4 (pass 15b): the structured policy settings editor, the
// version page's summary, difference and history, and the list's filters.
// ---------------------------------------------------------------------------

const hiddenParameters = (html) => {
  const found = [
    ...html.matchAll(/<input type="hidden" name="parameters" value="([^"]*)"/g),
  ].map((m) =>
    m[1]
      .replaceAll("&quot;", '"')
      .replaceAll("&#x27;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&"),
  );
  return found;
};

async function editorHtml(props) {
  const editor = await page("app/staff/policies/parameter-editor.tsx");
  return renderToStaticMarkup(
    createElement(editor.ParameterEditor, {
      idPrefix: "t",
      areas: [{ code: "synthetic_area", name: "Synthetic area" }],
      ...props,
    }),
  );
}

test("SR-15. the settings editor posts exactly the stored settings it was given (every development test definition, unknown keys included), as the one hidden parameters field", async () => {
  for (const d of DEVELOPMENT_TEST_DEFINITIONS) {
    const html = await editorHtml({
      typeCode: d.policyTypeCode,
      jurisdictionScoped: d.scope === "jurisdiction",
      initial: d.parameters,
    });
    const posted = hiddenParameters(html);
    assert.equal(posted.length, 1, d.key);
    assert.deepEqual(JSON.parse(posted[0]), d.parameters, d.key);
    assert.equal(html.includes("style="), false, d.key);
    const defined =
      d.policyTypeCode !== "payment" &&
      d.policyTypeCode !== "cancellation" &&
      d.policyTypeCode !== "refund";
    assert.equal(html.includes("Settings not defined yet"), !defined, d.key);
    if (defined) {
      assert.ok(html.includes("Ready for approval"), d.key);
    }
    // The JSON is only under Technical details › Advanced.
    const technical = html.indexOf("<summary>Technical details</summary>");
    assert.ok(technical > 0, d.key);
    assert.ok(html.indexOf("Advanced: the settings as JSON") > technical);
  }
  // Settings the descriptor does not describe are kept as they are.
  const referral = {
    outcome_codes: ["synthetic_closed"],
    synthetic_kept: { a: [1, 2] },
  };
  const open = await editorHtml({
    typeCode: "referral",
    jurisdictionScoped: true,
    initial: referral,
  });
  assert.deepEqual(JSON.parse(hiddenParameters(open)[0]), referral);
  assert.ok(open.includes("Other settings, kept as they are"));
  const complaint = {
    category_codes: ["synthetic_category"],
    resolution_codes: ["synthetic_resolution"],
    synthetic_extra: true,
  };
  const exact = await editorHtml({
    typeCode: "complaint",
    jurisdictionScoped: true,
    initial: complaint,
  });
  assert.deepEqual(JSON.parse(hiddenParameters(exact)[0]), complaint);
  assert.ok(exact.includes("Settings this policy type doesn&#x27;t accept"));
});

test("SR-16. a new version's editor starts with nothing chosen: no amount, no list, no checked choice, no wording; only the fixed format markers are posted", async () => {
  for (const [type, scoped, posted] of [
    ["fee", true, {}],
    ["fee", false, {}],
    ["scheduling", true, {}],
    ["eligibility", true, { schema: "rosuno.attorney_eligibility.v1" }],
    [
      "practice_area_request",
      false,
      { schema: "rosuno.practice_area_request.v1" },
    ],
    ["profile_photo", false, { schema: "rosuno.profile_photo.v1" }],
    ["payment_flow", true, {}],
    ["engagement", true, {}],
    ["notification", false, {}],
    ["complaint", true, {}],
    ["referral", true, {}],
    ["bookability", false, {}],
    ["payment", true, {}],
  ]) {
    const html = await editorHtml({
      typeCode: type,
      jurisdictionScoped: scoped,
      initial: null,
    });
    assert.deepEqual(JSON.parse(hiddenParameters(html)[0]), posted, type);
    assert.equal(/\schecked=""/.test(html), false, type);
    // Every visible entry is empty: only the hidden field holds a value.
    for (const [input] of html.matchAll(/<input\b[^>]*>/g)) {
      if (!input.includes('type="hidden"')) {
        assert.match(input, /value=""|^(?!.*value=)/, `${type}: ${input}`);
      }
    }
    for (const [select] of html.matchAll(/<select\b[\s\S]*?<\/select>/g)) {
      const chosen = select.match(/<option[^>]*selected=""[^>]*>([^<]*)</);
      if (chosen !== null && !select.includes('aria-label="Unit"')) {
        // DEV-001 release 6 staging fixes (P4): an optional choice (the start
        // grid) starts unchosen as "Not set".
        assert.match(chosen[1], /^(Choose|Not set$)/, `${type}: ${chosen[1]}`);
      }
    }
    assert.equal(
      /<textarea[^>]*>[^<]+<\/textarea>/.test(
        html.replace(/<details class="st-tech">[\s\S]*$/, ""),
      ),
      false,
      type,
    );
  }
  const scheduling = await editorHtml({
    typeCode: "scheduling",
    jurisdictionScoped: true,
    initial: null,
  });
  assert.ok(scheduling.includes('placeholder="Not set"'));
  assert.ok(scheduling.includes("Leave empty for Not set."));
});

test("SR-17. the version page shows the settings in words, the regulatory mode, the superseded version as a link with the changes against it and the policy's other versions; the JSON only under Technical details", async () => {
  const { w, a, admin } = world();
  addPolicyType(w, "fee", "Fee");
  const fee = DEVELOPMENT_TEST_DEFINITIONS.find((d) => d.key === "fee");
  const before = addPolicyVersion(w, {
    policy_type_code: "fee",
    jurisdiction_id: a,
    version_label: "synthetic fee v1",
    parameters: fee.parameters,
    status: "approved",
    effective_from: stamp(w.now - 86_400_000),
  });
  const changed = JSON.parse(JSON.stringify(fee.parameters));
  changed.client_fee.maximum_minor = null;
  changed.rounding = "up";
  const after = addPolicyVersion(w, {
    policy_type_code: "fee",
    jurisdiction_id: a,
    version_label: "synthetic fee v2",
    parameters: changed,
    supersedes_policy_version_id: before.id,
  });
  addPolicyVersion(w, {
    policy_type_code: "fee",
    jurisdiction_id: null,
    version_label: "synthetic fee other scope",
    parameters: {},
  });
  const view = await render(
    "app/staff/policies/[version]/page.tsx",
    sources(w, admin),
    { params: Promise.resolve({ version: after.id }) },
  );
  assert.ok(
    view.text.includes("Client fee $0.50 + 2.5%, minimum $1.00, no maximum"),
  );
  assert.ok(view.text.includes("Rounding of percentage amounts Round up"));
  assert.ok(view.text.includes("Regulatory mode None (the whole scope)"));
  assert.ok(view.hrefs.includes(`/staff/policies/${before.id}`));
  assert.ok(view.text.includes("Changes from synthetic fee v1"));
  assert.ok(
    view.text.includes("Client fee › Maximum $20.00 No maximum"),
    view.text,
  );
  assert.ok(view.text.includes("Versions of this policy"));
  assert.ok(view.text.includes("synthetic fee v2 · this version"));
  assert.equal(view.text.includes("synthetic fee other scope"), false);
  assert.ok(view.text.includes("Ready for approval"));
  // The JSON is only inside Technical details.
  const technical = view.html.indexOf("<summary>Technical details</summary>");
  assert.ok(view.html.indexOf('id="policy-parameters"') > technical);
  assert.equal(view.html.slice(0, technical).includes("basis_points"), false);
  // The revision form's editor posts the stored settings unchanged.
  const posted = hiddenParameters(view.html);
  assert.ok(posted.length >= 2);
  for (const value of posted) {
    assert.deepEqual(JSON.parse(value), changed);
  }
  assert.equal(view.html.includes("style="), false);
});

test("SR-18. the list's filters narrow the caller's own rows by type, scope and status; an unknown value filters nothing; the pager keeps the filters", async () => {
  const { w, a, admin, scoped } = world();
  addPolicyType(w, "fee", "Fee");
  const feeA = addPolicyVersion(w, {
    policy_type_code: "fee",
    jurisdiction_id: a,
  });
  const feeGlobal = addPolicyVersion(w, {
    policy_type_code: "fee",
    jurisdiction_id: null,
  });
  const other = addPolicyVersion(w, { jurisdiction_id: a, status: "approved" });
  const dev = addPolicyVersion(w, {
    jurisdiction_id: a,
    development_only: true,
    effective_from: stamp(w.now - 1000),
  });
  const list = async (who, searchParams) =>
    render("app/staff/policies/page.tsx", sources(w, who), {
      searchParams: Promise.resolve(searchParams),
    });
  const ids = (view) =>
    view.hrefs
      .filter((h) => /^\/staff\/policies\/[0-9a-f-]{36}$/.test(h))
      .map((h) => h.slice("/staff/policies/".length))
      .sort();
  assert.deepEqual(
    ids(await list(admin, { type: "fee" })),
    [feeA.id, feeGlobal.id].sort(),
  );
  assert.deepEqual(ids(await list(admin, { type: "fee", scope: "global" })), [
    feeGlobal.id,
  ]);
  assert.deepEqual(ids(await list(admin, { status: "approved" })), [other.id]);
  assert.deepEqual(ids(await list(admin, { status: "development" })), [dev.id]);
  assert.deepEqual(
    ids(await list(admin, { status: "draft" })),
    [feeA.id, feeGlobal.id].sort(),
  );
  // Unknown values filter nothing.
  assert.deepEqual(
    ids(await list(admin, { type: "nonsense", scope: "x", status: "y" })),
    [feeA.id, feeGlobal.id, other.id, dev.id].sort(),
  );
  // A scoped caller's filter never widens its rows.
  assert.deepEqual(ids(await list(scoped, { type: "fee" })), [feeA.id]);
  const view = await list(admin, { type: "fee" });
  assert.ok(view.html.includes('<option value="fee" selected="">Fee</option>'));
  // DEV-001 release 6 (pass 18f; RECONCILE 17-4, 18-1, 18-2): one group per
  // type with its counts by status, each row led by its scope in words
  // ("All jurisdictions" or the jurisdiction's name) // DEV-001
  assert.ok(
    view.html.includes(
      '<h2 class="st-pol-gh">Fee<span class="st-pol-gc">2 Draft</span></h2>',
    ),
  );
  assert.equal(view.html.match(/class="st-pol-gh"/g).length, 1);
  assert.match(
    view.html,
    /data-k="Scope"><span class="st-cv" title="All jurisdictions">All jurisdictions<\/span>/,
  );
  assert.equal(view.text.includes("(no jurisdiction)"), false);
  const all = await list(admin, {});
  assert.ok(
    all.text.includes(
      "4 versions, newest first in each type: 2 Draft · 1 Approved · 1 development test.",
    ),
  );
  assert.equal(all.html.match(/class="st-pol-gh"/g).length, 2);
  assert.ok(view.hrefs.includes("/staff/policies"));
});

test("SR-19. a development configuration whose settings the database's approval check would refuse is refused before anything is sent; a complete one is sent exactly as entered", async () => {
  const { w, a, admin } = world();
  addPolicyType(w, "scheduling", "Scheduling");
  const count = w.writes.length;
  const refusedState = await createPolicyVersion(
    sources(w, admin),
    form({
      policy_type: "scheduling",
      scope: a,
      regulatory_mode: "",
      version_label: "synthetic dev",
      parameters: JSON.stringify({ pending_hold_cap: 0 }),
      effective_from: "2026-11-20T10:00",
      effective_until: "",
      development_only: "yes",
    }),
  );
  assert.equal(refusedState.status, "invalid");
  assert.equal(
    refusedState.fieldErrors.parameters[0],
    DEVELOPMENT_PARAMETERS_INCOMPLETE,
  );
  assert.match(
    refusedState.fieldErrors.parameters[1],
    /Most held times waiting at once/,
  );
  assert.equal(w.writes.length, count);
  const settings = { pending_hold_cap: 5, synthetic_kept: "x" };
  const sentState = await createPolicyVersion(
    sources(w, admin),
    form({
      policy_type: "scheduling",
      scope: a,
      regulatory_mode: "",
      version_label: "synthetic dev 2",
      parameters: JSON.stringify(settings),
      effective_from: "2026-11-20T10:00",
      effective_until: "",
      development_only: "yes",
    }),
  );
  assert.equal(sentState.status, "recorded");
  assert.deepEqual(w.writes.at(-1).args[0].parameters, settings);
  // A draft is never refused for its settings (the database checks them at
  // approval).
  const draftState = await createPolicyVersion(
    sources(w, admin),
    form({
      policy_type: "scheduling",
      scope: a,
      regulatory_mode: "",
      version_label: "synthetic draft",
      parameters: JSON.stringify({ pending_hold_cap: 0 }),
      effective_from: "",
      effective_until: "",
    }),
  );
  assert.equal(draftState.status, "recorded");
});

test("SR-20. Forms & intake: the builder lists the version in force, posts only the version key and the canonical definition to the existing publication, says the intake rules before publishing, and previews with the client's renderer outside the form", async () => {
  const { w, admin } = world();
  addQuestionSet(w, 1);
  const latest = addQuestionSet(w, 2);
  const view = await render(
    "app/staff/intake-configuration/page.tsx",
    sources(w, admin),
    firstPage,
  );
  assert.ok(view.text.includes("Client intake"));
  assert.ok(view.text.includes("Synthetic practice-area prompt"));
  assert.ok(view.text.includes("Synthetic choice prompt"));
  assert.ok(
    view.text.includes(
      "A new substantive question, or any question about other parties, needs the owner's authorization before it is published (intake rules).",
    ),
  );
  assert.ok(view.text.includes("Publish new version…"));
  // The one form posts exactly two named fields: the key made from the
  // current one, and the definition, unchanged until edited.
  const forms = [...view.html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(
    (m) => m[0],
  );
  assert.equal(forms.length, 1);
  assert.deepEqual(
    [...forms[0].matchAll(/name="([^"]+)"/g)].map((m) => m[1]),
    ["version_key", "definition"],
  );
  assert.ok(forms[0].includes('name="version_key" value="synthetic-v3"'));
  const posted = /name="definition" value="([^"]*)"/
    .exec(forms[0])[1]
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
  assert.deepEqual(JSON.parse(posted), latest.definition);
  // The JSON is shown only under Technical details.
  const technical = forms[0].indexOf("<summary>Technical details</summary>");
  assert.ok(forms[0].indexOf("The definition as JSON") > technical);
  // The preview is drawn with the client's question renderer, inert and
  // outside the form (its fields are never posted).
  const preview = view.html.slice(view.html.indexOf("What the client sees"));
  assert.match(preview, /<fieldset class="st-ib-frame" disabled="">/);
  assert.ok(preview.includes("Synthetic not sure"));
  assert.ok(preview.includes("Synthetic two"));
  assert.equal(view.html.includes("style="), false);
  // Nothing published yet: an empty builder (no question, no wording).
  const empty = createWorld();
  addJurisdiction(empty, 1, "SYN_A");
  const owner = addStaff(empty, 10);
  grant(empty, owner.userId, "manage_intake_configuration");
  const first = await render(
    "app/staff/intake-configuration/page.tsx",
    sources(empty, owner),
    firstPage,
  );
  assert.ok(first.text.includes("No question yet."));
  assert.ok(
    first.html.includes('name="version_key" value="intake-questions-v1"'),
  );
});

test("SR-21. a staff member's permissions: plain names in a compact list with scope, grantor and expiry, revoke behind a confirmation, codes only under Technical details, and the grant form posting the same fields", async () => {
  const { w, a, admin } = world();
  const member = addStaff(w, 20, { name: "Synthetic Member" });
  grant(w, member.userId, "authorize_jurisdiction_launch", {
    jurisdiction_id: a,
  });
  const view = await render(
    "app/staff/capabilities/[member]/page.tsx",
    sources(w, admin),
    { params: Promise.resolve({ member: member.userId }) },
  );
  assert.ok(view.text.includes("Permissions"));
  assert.ok(view.text.includes("Authorize a jurisdiction launch"));
  assert.ok(view.text.includes("Revoke…"));
  // The confirmation is closed until asked for; the revoke form posts only
  // the grant.
  assert.equal(view.text.includes("Revoke permission"), false);
  const technical = view.html.indexOf("<summary>Technical details</summary>");
  assert.ok(technical > 0);
  const beforeTechnical = view.html.slice(0, technical);
  assert.equal(
    beforeTechnical.includes("authorize_jurisdiction_launch"),
    false,
  );
  assert.equal(beforeTechnical.includes("Capability code"), false);
  // The picker names each permission in words only; the codes stay the
  // posted values.
  assert.ok(
    view.html.includes(
      '<option value="authorize_jurisdiction_launch">Authorize a jurisdiction launch</option>',
    ),
  );
  for (const name of ["member", "capability_code", "scope", "expires_at"]) {
    assert.ok(view.html.includes(`name="${name}"`), name);
  }
  assert.equal(view.html.includes('type="datetime-local" name='), false);
  assert.equal(view.html.includes("style="), false);
});
