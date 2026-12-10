// MVP-001 S2: step-up routes, gate wiring, and server actions (source
// contracts and rendering, fixture-only).
//
// The account pages, the gate, the account actions, and representative
// gated pages and actions are transpiled with the installed TypeScript
// compiler into temporary directories outside the repository and run with
// the installed React server renderer. Only their trusted wiring imports,
// the Next.js runtime calls, the request logger, and the gate (where a route
// is driven past it) are replaced by stand-ins; application modules load as
// they are. Every value is synthetic test data.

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

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  addAccount,
  createWorld,
  form,
  sourcesFor,
} from "./step-up-fixtures.mjs";
// DEV-001 pass 7: each page names its own route to the step-up gate.
import { stepUpPrefixOf } from "./step-up-gate-pins.mjs";
import { writeAppLink } from "./app-link-fixture.mjs";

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

function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}

// DEV-001 registration and routing: plus the account pages' layout (the
// signed-in account strip above each page), the signed-in account page (a
// read-only server page) and the strip itself (a server component the
// signed-in areas' layouts draw); none of them is a step-up surface.
const ACCOUNT_FILES = [
  "app/account/actions.ts",
  // DEV-001 release 6 pass 18g (owner decision #55): the replacement
  // authenticator link's page, client forms and server actions // DEV-001
  "app/account/authenticator/replace/actions.ts",
  "app/account/authenticator/replace/forms.tsx",
  "app/account/authenticator/replace/page.tsx",
  "app/account/gate.ts",
  "app/account/layout.tsx",
  "app/account/page.tsx",
  "app/account/security/forms.tsx",
  "app/account/security/page.tsx",
  "app/account/step-up/forms.tsx",
  "app/account/step-up/page.tsx",
  "app/account/strip.tsx",
];

const NEW_MODULES = [
  "src/application/session-assurance.ts",
  "src/application/totp-step-up.ts",
  "src/infrastructure/identity/authenticator-provider.ts",
  "src/presentation/authenticator-labels.ts",
];

// Every attorney and staff page, and the principal kind its gate serves.
const GATED_PAGES = [
  ...filesIn("app/attorney/").filter((f) => f.endsWith("/page.tsx")),
  ...filesIn("app/staff/").filter((f) => f.endsWith("/page.tsx")),
];

// The gated server action modules and the kind each serves.
// DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): the attorney
// action files whose gate call names the single-factor scope.
const SINGLE_FACTOR_ACTIONS = Object.freeze({
  "app/attorney/professional/actions.ts":
    'stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE)',
  "app/attorney/practice-areas/actions.ts":
    'stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE)',
  "app/attorney/offers/actions.ts":
    'stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE)',
  // DEV-001 (application identity): the applicant's own identity step.
  "app/attorney/identity/actions.ts":
    'stepUpRefusal("attorney", SINGLE_FACTOR_SCOPE)',
  "app/attorney/schedule/actions.ts":
    'stepUpRefusal("attorney", scope ?? undefined)',
});

const GATED_ACTIONS = {
  "app/attorney/professional/actions.ts": "attorney",
  // DEV-001 (application identity): the applicant's identity step and the
  // staff setting and decision.
  "app/attorney/identity/actions.ts": "attorney",
  "app/staff/verification/identity-actions.ts": "staff",
  // MVP-001 S4: the attorney schedule changes and its heartbeat.
  "app/attorney/schedule/actions.ts": "attorney",
  // MVP-001 S6 PS-A3: the attorney's offer price and withdrawal changes.
  "app/attorney/offers/actions.ts": "attorney",
  // MVP-001 S8: the attorney's acceptance and decline of a request.
  "app/attorney/requests/actions.ts": "attorney",
  // DEV-001: the attorney's access to a client's booking materials, and the
  // staff switch that enables it.
  "app/attorney/requests/materials-actions.ts": "attorney",
  "app/staff/policies/disclosure-actions.ts": "staff",
  // DEV-001: the attorney's report of a published review.
  "app/attorney/reviews/report-actions.ts": "attorney",
  // MVP-001 S9: the attorney's consultation room access, start and end.
  // MVP-001 S10: and its Message, document upload, grant revocation and
  // document download.
  "app/attorney/consultations/actions.ts": "attorney",
  // MVP-001 S10: the attorney's notification acknowledgement.
  "app/attorney/notifications/actions.ts": "attorney",
  // MVP-001 S11: the attorney's report of a problem.
  "app/attorney/complaints/actions.ts": "attorney",
  // DEV-001 release 6 (pass 18a): the attorney's Go live and Pause.
  "app/attorney/activation-actions.ts": "attorney",
  "app/staff/actions.ts": "staff",
  // MVP-001 S7: the finance workspace changes.
  "app/staff/finance/actions.ts": "staff",
  "app/staff/verification/actions.ts": "staff",
  // MVP-001 S11: consultation operations (outcome recording and the
  // operations review items), the compliance review items, review
  // moderation, the complaint workspace and Legal Holds.
  "app/staff/consultations/actions.ts": "staff",
  "app/staff/compliance/actions.ts": "staff",
  "app/staff/reviews/actions.ts": "staff",
  "app/staff/complaints/actions.ts": "staff",
  "app/staff/legal-holds/actions.ts": "staff",
  // MVP-001 S11 pass 2: attorney reinstatement and removal, and the client
  // account-state change.
  "app/staff/attorneys/actions.ts": "staff",
  // MVP-001 S11 PS-A6: break-glass access and data requests.
  "app/staff/break-glass/actions.ts": "staff",
  "app/staff/data-requests/actions.ts": "staff",
  "app/staff/clients/actions.ts": "staff",
  // DEV-001: website & appearance studio: its save, publication, restore,
  // reset, discard and upload, and its reads of the studio, versions and
  // images.
  "app/staff/appearance/actions.ts": "staff",
  // DEV-001 pass 5: the attorney's practice-area requests and
  // specializations, and the staff practice-area review.
  "app/attorney/practice-areas/actions.ts": "attorney",
  "app/staff/verification/practice-areas/actions.ts": "staff",
  // DEV-001 release 6 (pass 18c): the reference catalogs' renames and
  // deletions and the staff-assisted authenticator reset // DEV-001
  "app/staff/catalog-actions.ts": "staff",
};

// ---------------------------------------------------------------------------
// Source contracts
// ---------------------------------------------------------------------------

test("S2-R1. the account routes are exactly these files: two server pages, two client forms, one server action module, and one server-only gate", () => {
  assert.deepEqual(filesIn("app/account/"), ACCOUNT_FILES);
  for (const file of [
    "app/account/security/page.tsx",
    "app/account/step-up/page.tsx",
  ]) {
    const source = read(file);
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    assert.match(code, /robots: \{ index: false, follow: false \},/, file);
    // Opts out of prerendering first, then reads only the one query value.
    assert.ok(
      code.includes(
        "  await connection();\n  const { to } = await searchParams;\n",
      ),
      file,
    );
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{ readonly to?: string | string[] }>;",
      ),
      file,
    );
    assert.equal(code.match(/\bsearchParams\b/g).length, 3, file);
    assert.doesNotMatch(
      code,
      /\bparams\b|headers\(|cookies\(|process\.env|\bconsole\b|redirect|\.from\(|getUser|getSession|\.mfa\b/,
      file,
    );
    // Every destination is a fixed address or one of the fixed tables.
    for (const href of code.matchAll(/href=(\{[^}]*\}|"[^"]*")/g)) {
      assert.match(
        href[1],
        // DEV-001 (hosted E2E D2): or the step-up view's destination,
        // which the application checks (stepUpDestinationOf, step-up.test
        // S2-A5): a protected page in the served workspace or the central
        // workspace routing, never an open redirect.
        // DEV-001 pass 7: or the security view's code confirmation page,
        // which the application builds by the same checked rule
        // (stepUpPathOf over stepUpTargetOf; step-up.test S2-A4).
        // DEV-001 release 6 staging fixes (D4): or the sign-in page that
        // continues to this page (a fixed address).
        /^(?:"\/sign-in"|"\/sign-in\?continuation=%2Faccount%2Fsecurity"|"\/"|\{ACCOUNT_PAGES\[view\.kind\]\.(?:stepUp|security)\}|\{STEP_UP_DESTINATIONS\[view\.kind\]\}|\{view\.destination\}|\{view\.stepUp\})$/,
        `${file}: ${href[1]}`,
      );
    }
  }
  for (const file of [
    "app/account/security/forms.tsx",
    "app/account/step-up/forms.tsx",
    // DEV-001 release 6 pass 18g // DEV-001
    "app/account/authenticator/replace/forms.tsx",
  ]) {
    const source = read(file);
    assert.match(source, /^"use client";\n/, file);
    assert.ok(
      importsOf(source).every((s) => !/infrastructure|gate\.ts/.test(s)),
      file,
    );
  }
  // DEV-001 release 6 pass 18g (owner decision #55): the replacement link's
  // page is a server page rendered per request, unindexed and sending no
  // referrer (the token is in its address); it opts out of prerendering
  // first, reads only the one query value (the token), and links only to
  // fixed addresses. Its actions are one server module that hands the form
  // to the application boundary and reads nothing else // DEV-001
  {
    const source = read("app/account/authenticator/replace/page.tsx");
    const code = codeOf(source);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/);
    assert.match(code, /robots: \{ index: false, follow: false \},/);
    assert.match(code, /referrer: "no-referrer",/);
    assert.ok(
      code.includes(
        "  await connection();\n  const { token } = await searchParams;\n",
      ),
    );
    assert.ok(
      code.includes(
        "readonly searchParams: Promise<{ readonly token?: string | string[] }>;",
      ),
    );
    assert.equal(code.match(/\bsearchParams\b/g).length, 3);
    assert.doesNotMatch(
      code,
      /\bparams\b|headers\(|cookies\(|process\.env|\bconsole\b|redirect|\.from\(|\.rpc\(|getUser|getSession|\.mfa\b/,
    );
    assert.deepEqual(
      [
        ...new Set(
          [...code.matchAll(/href=("[^"]*"|\{[^}]*\})/g)].map((m) => m[1]),
        ),
      ],
      ['"/attorney/dashboard"', '"/sign-in"'],
    );
    const actions = read("app/account/authenticator/replace/actions.ts");
    assert.match(actions, /^"use server";\n/);
    assert.deepEqual(
      [...codeOf(actions).matchAll(/^export async function (\w+)\(/gm)].map(
        (m) => m[1],
      ),
      [
        "beginReplacementAction",
        "confirmReplacementAction",
        "finishReplacementAction",
      ],
    );
    for (const [action, useCase] of [
      ["beginReplacementAction", "beginReplacement"],
      ["confirmReplacementAction", "confirmReplacement"],
      ["finishReplacementAction", "finishReplacement"],
    ]) {
      assert.ok(
        codeOf(actions).includes(
          `  return ${useCase}(REPLACEMENT_SOURCES, formData);\n`,
        ),
        action,
      );
    }
    assert.doesNotMatch(
      codeOf(actions),
      /_previous\.|process\.env|\bconsole\b|headers\(|cookies\(|redirect\(/,
    );
  }
});

test("S2-R2. no provider picture, embedded markup, or image is ever rendered; the QR code is drawn from numbers only; and the setup key and link are read-only and never posted", () => {
  // DEV-001 release 4: the provider's picture travels only from the adapter
  // (exactly as reported) to the application's strict reader, which keeps
  // numbers only (tests/authenticator-qr.test.mjs); nothing else names it.
  const CARRIED = {
    "src/infrastructure/identity/authenticator-provider.ts": [
      'qrCode: ownField(totp, "qr_code"),',
    ],
    "src/application/totp-step-up.ts": [
      "readonly qrCode: unknown;",
      '"qrCode",',
      'qr: qrModulesOf(enrolled.get("qrCode")),',
    ],
  };
  for (const file of [...ACCOUNT_FILES, ...NEW_MODULES]) {
    let code = codeOf(read(file));
    for (const line of CARRIED[file] ?? []) {
      assert.equal(code.split(line).length, 2, `${file}: ${line}`);
      code = code.replace(line, "");
    }
    assert.doesNotMatch(
      code,
      /dangerouslySetInnerHTML|<img\b|qr_?code|data:image|\bsrc=|innerHTML/i,
      file,
    );
  }
  const forms = codeOf(read("app/account/security/forms.tsx"));
  // The QR code is drawn by the presentation module from the grid alone.
  assert.equal(
    forms.match(
      /<AuthenticatorQr\n\s+qr=\{setup\.qr\}\n\s+label="QR code that adds your Rosuno account to an authenticator app"\n\s+\/>/g,
    ).length,
    1,
  );
  assert.equal(forms.match(/\bsetup\.qr\b/g).length, 4);
  // The setup key is a read-only field with no name, outside any form.
  const id = "authenticator-setup-key";
  const field = forms.slice(
    forms.lastIndexOf("<input", forms.indexOf(`id="${id}"`)),
    forms.indexOf("/>", forms.indexOf(`id="${id}"`)),
  );
  assert.match(field, /\breadOnly\b/, id);
  assert.doesNotMatch(field, /\bname=/, id);
  assert.equal(forms.match(/value=\{groupedKey\(setup\.secret\)\}/g).length, 1);
  // The setup link is only the phone's "Open in authenticator app" link: no
  // field holds it and no form posts it.
  assert.equal(forms.match(/href=\{setup\.uri\}/g).length, 1);
  assert.equal(forms.match(/\bsetup\.uri\b/g).length, 1);
  assert.doesNotMatch(
    forms,
    /value=\{setup\.(?:uri|secret)\}|authenticator-setup-link/,
  );
  // The key is copied only to the browser's own clipboard.
  assert.equal(forms.match(/\bsetup\.secret\b/g).length, 2);
  assert.equal(
    forms.match(/navigator\.clipboard\.writeText\(keyText\)/g).length,
    1,
  );
  assert.doesNotMatch(forms, /\bfetch\s*\(|localStorage|sessionStorage/);
  // The setup key is shown only by the pending-setup branch, outside any form.
  const pending = forms.slice(forms.indexOf('if (setup.status !== "pending")'));
  assert.ok(
    pending.indexOf("setup.secret") <
      pending.indexOf("<form action={confirmAction}>"),
  );
});

test("S2-R3. every attorney page and every staff page asks the step-up gate first, right after opting out of prerendering", () => {
  // MVP-001 S2: sixteen pages, and the operational job view. MVP-001 S3
  // part 2: and the jurisdiction assessment review. MVP-001 S4: and the
  // attorney schedule. MVP-001 S6 PS-A3: and the attorney's offers. MVP-001
  // S7: and the attorney's earnings and the three finance pages. MVP-001 S8:
  // and the attorney's request queue and request page. MVP-001 S9: and the
  // attorney's consultation list and consultation page. MVP-001 S10: and the
  // attorney's notification center. MVP-001 S11: and the attorney's reviews
  // and reported problems, and the seven staff completion pages. MVP-001 S11
  // pass 2: and the nine staff operations and administration pages. MVP-001
  // S11 pass 2B: and the attorney's dashboard, past consultations, week
  // view, messages, documents and compliance pages. MVP-001 S11 PS-A6: and
  // the four staff break-glass and data request pages. DEV-001: and the
  // owner's UI/UX design's staff Attorneys list. DEV-001: website &
  // appearance studio: and the studio page. DEV-001 registration and
  // routing: and the attorney application status page.
  // DEV-001 pass 5: and the attorney's practice areas and one request, and
  // the staff practice-area queue and one membership's review.
  // DEV-001 release 6 (pass 18c) re-pin: and one practice area's page and
  // one attorney's authenticator reset (each checked below) // DEV-001
  // DEV-001 release 6 (pass 18d) re-pin: and the approvals center, the
  // payments & fees page, the refunds list and the staff notifications page
  // (each checked below) // DEV-001
  // DEV-001: and the staff marketplace analytics page and the reported
  // reviews page.
  assert.equal(GATED_PAGES.length, 72);
  for (const file of [
    "app/staff/approvals/page.tsx",
    "app/staff/finance/fees/page.tsx",
    "app/staff/finance/refunds/page.tsx",
    "app/staff/notifications/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/staff/catalog/[area]/page.tsx",
    "app/staff/attorneys/[attorney]/authenticator/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/attorney/practice-areas/page.tsx",
    "app/attorney/practice-areas/requests/[request]/page.tsx",
    "app/staff/verification/practice-areas/page.tsx",
    "app/staff/verification/practice-areas/[authorisation]/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  assert.ok(GATED_PAGES.includes("app/attorney/application/page.tsx"));
  assert.ok(GATED_PAGES.includes("app/staff/attorneys/page.tsx"));
  assert.ok(GATED_PAGES.includes("app/staff/appearance/page.tsx"));
  for (const file of [
    "app/staff/break-glass/page.tsx",
    "app/staff/break-glass/[grant]/page.tsx",
    "app/staff/data-requests/page.tsx",
    "app/staff/data-requests/[request]/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/attorney/dashboard/page.tsx",
    "app/attorney/consultations/history/page.tsx",
    "app/attorney/schedule/week/page.tsx",
    "app/attorney/messages/page.tsx",
    "app/attorney/documents/page.tsx",
    "app/attorney/compliance/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/staff/operations/page.tsx",
    "app/staff/system-health/page.tsx",
    "app/staff/analytics/page.tsx",
    "app/staff/audit/page.tsx",
    "app/staff/audit/[event]/page.tsx",
    "app/staff/referrals/page.tsx",
    "app/staff/finance/summary/page.tsx",
    "app/staff/clients/page.tsx",
    "app/staff/clients/[client]/page.tsx",
    "app/staff/attorneys/[attorney]/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/attorney/reviews/page.tsx",
    "app/attorney/complaints/page.tsx",
    "app/staff/consultations/page.tsx",
    "app/staff/consultations/[consultation]/page.tsx",
    "app/staff/compliance/page.tsx",
    "app/staff/reviews/page.tsx",
    "app/staff/reviews/reported/page.tsx",
    "app/staff/complaints/page.tsx",
    "app/staff/complaints/[case]/page.tsx",
    "app/staff/legal-holds/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  assert.ok(GATED_PAGES.includes("app/attorney/notifications/page.tsx"));
  for (const file of [
    "app/attorney/consultations/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/attorney/requests/page.tsx",
    "app/attorney/requests/[request]/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  for (const file of [
    "app/attorney/earnings/page.tsx",
    "app/staff/finance/page.tsx",
    "app/staff/finance/[payment]/page.tsx",
    "app/staff/finance/exceptions/page.tsx",
  ]) {
    assert.ok(GATED_PAGES.includes(file), file);
  }
  assert.ok(GATED_PAGES.includes("app/attorney/offers/page.tsx"));
  assert.ok(GATED_PAGES.includes("app/staff/jurisdiction-review/page.tsx"));
  assert.ok(GATED_PAGES.includes("app/attorney/schedule/page.tsx"));
  for (const file of GATED_PAGES) {
    const kind = file.startsWith("app/staff/") ? "staff" : "attorney";
    const code = codeOf(read(file));
    const depth = file.split("/").length - 2;
    const specifier = `${"../".repeat(depth)}account/gate.ts`;
    // DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION) re-pin: the
    // applicant workspace also reads, from the same gate, the account's
    // two-step sign-in as this render's gate answered it (nothing else).
    assert.ok(
      code.includes(
        file === "app/attorney/application/page.tsx"
          ? `import { attorneyTwoStepState, requireSteppedUp } from "${specifier}";`
          : `import { requireSteppedUp } from "${specifier}";`,
      ),
      file,
    );
    // DEV-001 pass 7 (hosted E2E D2 residual): the gate call names exactly
    // the page's own route (its location under app/), and only a dynamic
    // route hands over its route values (params), so a step-up returns to
    // exactly this page.
    const gate = stepUpPrefixOf(file);
    assert.equal(code.split(gate).length, 2, file);
    assert.equal(code.match(/requireSteppedUp\(/g).length, 1, file);
    assert.equal(
      /requireSteppedUp\([^)]*\bparams\b/.test(code),
      file.includes("["),
      file,
    );
    // Nothing else is awaited before the gate.
    const beforeGate = code.slice(0, code.indexOf(gate));
    assert.doesNotMatch(
      beforeGate.slice(beforeGate.lastIndexOf("{")),
      /await /,
      file,
    );
  }
});

test("S2-R4. every attorney and staff server action asks the gate before its use case and returns the gate's refusal unchanged", () => {
  for (const [file, kind] of Object.entries(GATED_ACTIONS)) {
    const code = codeOf(read(file));
    assert.match(read(file), /^"use server";\n/, file);
    const depth = file.split("/").length - 2;
    assert.ok(
      code.includes(
        `import { stepUpRefusal } from "${"../".repeat(depth)}account/gate.ts";`,
      ),
      file,
    );
    // DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION) re-pin:
    // exactly the application, practice-area, fee and schedule actions name
    // the single-factor scope (a never-enrolled attorney account's own
    // application and account preparation; the schedule's Talk Now switch
    // passes none, pinned below); every other action asks as before.
    const call = SINGLE_FACTOR_ACTIONS[file] ?? `stepUpRefusal("${kind}")`;
    const guard = `  const refusal = await ${call};\n  if (refusal !== null) {\n    return refusal;\n  }\n`;
    assert.equal(code.split(guard).length, 2, file);
    if (file === "app/attorney/schedule/actions.ts") {
      // DEV-001 release 6 (pass 18a) re-pin (security review L2): the scope
      // is opt-in; Talk Now names none, each of the ten preparation actions
      // names it. DEV-001 release 6 staging fixes (F6): and the two
      // preferred time zone actions (twelve). DEV-001 release 6 staging
      // fixes (P4): and the booking settings and the response hours
      // confirmation (fourteen). DEV-001 release 6 staging fixes (P4, F12):
      // and the draft's preview and publication (sixteen).
      assert.ok(
        code.includes("  scope: typeof SINGLE_FACTOR_SCOPE | null = null,\n"),
      );
      assert.ok(
        code.includes(
          "  return gated(() => switchInstantMode(ATTORNEY_SCHEDULE_SOURCES, formData));",
        ),
      );
      assert.equal(
        code.match(/ {4}SINGLE_FACTOR_SCOPE,\n {2}\);/g).length,
        16,
        file,
      );
    }
    if (file in SINGLE_FACTOR_ACTIONS) {
      assert.ok(
        code.includes(
          'import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";',
        ),
        file,
      );
    }
    assert.equal(code.match(/stepUpRefusal\(/g).length, 1, file);
    const after = code.slice(code.indexOf(guard) + guard.length);
    if (file === "app/staff/actions.ts") {
      assert.ok(
        after.startsWith(
          "  const state = await operation(STAFF_CONFIGURATION_SOURCES, formData);",
        ),
        file,
      );
      continue;
    }
    // DEV-001 release 6 (pass 18c): the catalog actions, the same runner
    // as the configuration actions with the catalog sources: five actions,
    // each through it // DEV-001
    if (file === "app/staff/catalog-actions.ts") {
      assert.ok(
        after.startsWith(
          "  const state = await operation(STAFF_CATALOG_SOURCES, formData);",
        ),
        file,
      );
      const exported = [...code.matchAll(/^export async function (\w+)\(/gm)];
      // DEV-001 release 6 (pass 18d) re-pin: and the identity check's
      // record action (recordAuthenticatorRecoveryCheckAction), the same way:
      // six actions, each through the runner // DEV-001
      // DEV-001 release 6 (pass 18g) re-pin: the phone check record, the
      // email code start and the email code check in place of the one
      // identity check record: eight actions, each through the runner
      // // DEV-001
      assert.equal(exported.length, 8, file);
      assert.equal(
        code.replace(/\s+/g, " ").match(/ return run\( ?"/g).length,
        8,
        file,
      );
      assert.doesNotMatch(code, /return (?!run|refusal|state)\w/, file);
      continue;
    }
    // DEV-001 release 6 (pass 18a): Go live and Pause, one action, straight
    // to its use case with the activation sources (no single-factor scope:
    // a verified session only, which the database requires again).
    if (file === "app/attorney/activation-actions.ts") {
      assert.ok(
        after.startsWith(
          "  const state = await setMarketplaceListing(ACTIVATION_SOURCES, formData);",
        ),
        file,
      );
      assert.equal(
        [...code.matchAll(/^export async function (\w+)\(/gm)].length,
        1,
        file,
      );
      continue;
    }
    // MVP-001 S7: every finance action goes through the one guarded helper
    // with the finance sources: four changes (refund, assignment,
    // resolution and reconciliation). DEV-001 (journey fixes, S-FIN-1): and
    // the release of an uncaptured authorization.
    if (file === "app/staff/finance/actions.ts") {
      assert.ok(
        after.startsWith(
          "  const state = await operation(FINANCE_SOURCES, formData);",
        ),
        file,
      );
      const exported = [...code.matchAll(/^export async function (\w+)\(/gm)];
      assert.equal(exported.length, 5, file);
      assert.equal(code.match(/ {2}return gated\("/g).length, 5, file);
      assert.doesNotMatch(code, /return (?!gated|refusal|state)\w/, file);
      continue;
    }
    assert.ok(after.startsWith("  const state = await operation();"), file);
    // Every exported action goes through the one guarded helper: the six
    // verification changes and (MVP-001 S3) opening an uploaded document.
    // MVP-001 S4: the schedule's five changes and its heartbeat, the
    // heartbeat answering the gate's refusal unchanged like every change.
    // MVP-001 S6 PS-A3: the offers' two changes (price and withdrawal).
    // MVP-001 S8: the request decision's two changes (accept and decline).
    // MVP-001 S9: the consultation's room access, start and end. MVP-001
    // S10: and the consultation's Message, document upload, grant revocation
    // and document download; and the notification center's one
    // acknowledgement. MVP-001 S10 PS-A5: and the document replacement.
    // MVP-001 S11: and the consultation's cancellation and early end; the
    // attorney's report of a problem; the staff outcome recording and the
    // operations items' assignment and resolution; the compliance items'
    // assignment and resolution; review moderation; the complaint case step,
    // classification and resolution; and placing and releasing a Legal Hold.
    const s11 = {
      // DEV-001: the booking materials' attestation and opening, and the
      // disclosure switch.
      "app/attorney/requests/materials-actions.ts": 2,
      "app/staff/policies/disclosure-actions.ts": 2,
      "app/attorney/reviews/report-actions.ts": 1,
      "app/attorney/complaints/actions.ts": 1,
      // DEV-001 release 6 staging fixes (P2): and the timeline's audited
      // "Other" description (one more).
      "app/staff/consultations/actions.ts": 4,
      "app/staff/compliance/actions.ts": 2,
      "app/staff/reviews/actions.ts": 1,
      "app/staff/complaints/actions.ts": 3,
      "app/staff/legal-holds/actions.ts": 2,
      // MVP-001 S11 pass 2: reinstatement and removal (one action), and the
      // client account-state change (one action).
      "app/staff/attorneys/actions.ts": 1,
      "app/staff/clients/actions.ts": 1,
      // MVP-001 S11 PS-A6: the break-glass request, approval and revocation,
      // and the data request assignment and decision.
      "app/staff/break-glass/actions.ts": 3,
      "app/staff/data-requests/actions.ts": 2,
      // DEV-001: website & appearance studio: the six changes (save,
      // publish, restore, reset, discard, upload) and the four reads (the
      // studio, a page of versions, one version, a page of images).
      "app/staff/appearance/actions.ts": 10,
      // DEV-001 pass 5: the attorney's practice-area requests (start, save,
      // submit, withdraw) and specializations; the professional setup no
      // longer requests or changes practice areas (four changes); the staff
      // practice-area review (one action); the verification workspace no
      // longer decides practice areas (six).
      // DEV-001 pass 6: and a request's supporting documents (upload,
      // removal and opening), and the staff opening of one (one more).
      // DEV-001 release 4: and the catalog picker's several areas at once
      // (one more).
      "app/attorney/practice-areas/actions.ts": 9,
      "app/staff/verification/practice-areas/actions.ts": 2,
      // DEV-001 pass 5 (Feature 4): and the profile photo's upload and
      // removal (two more), and the photo decision (one more).
      // DEV-001 release 5: and the correction of a flagged claim (one
      // more: withdraw or replace).
      "app/attorney/professional/actions.ts": 7, // DEV-001
      // DEV-001 release 4 (pass 15a): and the record's one evidence form and
      // its prepared information request (two more), each mapped by its use
      // case onto the existing changes.
      "app/staff/verification/actions.ts": 9, // DEV-001
      // DEV-001 release 4: the schedule's five changes, its heartbeat and
      // the Talk Now switch's listing status read (one more), every one
      // through the same guarded helper. DEV-001 release 4 (pass 14b): and
      // the availability tool's six composed changes (a weekly chip, a
      // weekday off, Copy to Mon–Fri, Set hours on a date, Add time off, the
      // time zone move), each a sequence of the existing writes.
      // DEV-001 release 6 (pass 17a): the heartbeat and the listing status
      // moved into the presence's one gated call per tick (two fewer here;
      // presenceTick in app/attorney/requests/actions.ts).
      // DEV-001 release 6 staging fixes (F6): and the preferred time zone,
      // chosen or the browser's saved once (two more), through the same
      // guarded helper. DEV-001 release 6 staging fixes (P4): and the
      // booking settings and the response hours confirmation (two more).
      // DEV-001 release 6 staging fixes (P4, F12): and the draft's preview
      // and publication as one set (two more).
      "app/attorney/schedule/actions.ts": 17,
      // DEV-001 release 4 (pass 14b): the offers' two changes and "Publish
      // changes" (one plan of the same two writes).
      "app/attorney/offers/actions.ts": 3,
      // DEV-001 (application identity): the applicant's type, file, correction
      // and opening (four) and the staff setting, decision and opening (three).
      "app/attorney/identity/actions.ts": 4,
      "app/staff/verification/identity-actions.ts": 3,
    };
    const verification = file === "app/staff/verification/actions.ts";
    const offers = file === "app/attorney/offers/actions.ts";
    const requests = file === "app/attorney/requests/actions.ts";
    const consultations = file === "app/attorney/consultations/actions.ts";
    const notifications = file === "app/attorney/notifications/actions.ts";
    const expected = Object.hasOwn(s11, file)
      ? s11[file]
      : verification
        ? 7
        : offers
          ? 2
          : requests
            ? // DEV-001: and the workspace presence's incoming poll.
              // DEV-001 release 6 (pass 17a): now its one call per tick
              // (presenceTick), the same count. DEV-001 release 6 staging
              // fixes (P3): and the time change decision
              // (decideTimeChangeAction), through the same guarded helper.
              4
            : consultations
              ? // DEV-001 release 6 staging fixes (P2): and the reference
                // model's join, presence tick and timing commands (three
                // more), through the same guarded helper.
                13
              : notifications
                ? // DEV-001 pass 8: and marking the shown ones read.
                  // DEV-001 release 6 staging fixes (P4): and the reminder
                  // email preference.
                  3
                : 6;
    const exported = [...code.matchAll(/^export async function (\w+)\(/gm)];
    assert.equal(exported.length, expected, file);
    // DEV-001 release 6 (pass 18a) re-pin (security review L2): the
    // schedule's ten preparation changes name the single-factor scope, each
    // written over four lines, and its Talk Now switch names none, on one
    // line (pinned above).
    assert.equal(
      code.match(/return gated\(\(\) =>/g).length,
      file === "app/attorney/schedule/actions.ts" ? 1 : expected,
      file,
    );
    assert.equal(
      code.includes(
        "export async function openArtifact(\n  _previous: ArtifactAccessState,\n  formData: FormData,\n): Promise<ArtifactAccessState> {\n  return gated(() => observedArtifact(formData));\n}",
      ),
      verification,
      file,
    );
    // DEV-001 release 6 (pass 17a): a new practice-area draft's state is
    // returned with its own page as the destination (built only from the
    // server's own request id), in exactly this one statement, instead of a
    // redirect; every other return is still the gate's, the refusal or the
    // state.
    const DRAFT_DESTINATION =
      "return Object.freeze({\n        ...state,\n        destination: `/attorney/practice-areas/requests/${state.requestId}`,\n      });";
    assert.equal(
      code.split(DRAFT_DESTINATION).length,
      file === "app/attorney/practice-areas/actions.ts" ? 2 : 1,
      file,
    );
    assert.doesNotMatch(
      code.replace(DRAFT_DESTINATION, ""),
      /return (?!gated|refusal|state)\w/,
      file,
    );
    assert.doesNotMatch(code, /\bredirect\(/, file);
  }
  // The one attorney or staff action left outside the gate is the
  // application start: it creates an applicant profile for an account that
  // holds none yet (no professional write and no staff operation), and it
  // returns only to the gated application page.
  const otherActions = [
    ...filesIn("app/attorney/"),
    ...filesIn("app/staff/"),
  ].filter(
    (f) =>
      /["']use server["']/.test(read(f)) && !Object.hasOwn(GATED_ACTIONS, f),
  );
  assert.deepEqual(otherActions, ["app/attorney/apply/actions.ts"]);
});

test("S2-R5. the gate and the account actions read no request input and return only to fixed addresses", () => {
  const gate = codeOf(read("app/account/gate.ts"));
  assert.doesNotMatch(
    read("app/account/gate.ts"),
    /["']use (?:client|server)["']/,
  );
  // DEV-001 release 6 (pass 17a) re-pin: and React's request-scoped cache:
  // a page's and a layout's gate answer is read once per server render;
  // a server action's refusal is always asked afresh.
  assert.deepEqual(importsOf(read("app/account/gate.ts")), [
    "next/navigation",
    "react",
    "../../src/application/session-assurance.ts",
    "../../src/infrastructure/identity/authenticator-provider.ts",
  ]);
  assert.match(
    gate,
    /const gateOfThisRender = cache\(\(kind: PrincipalKind\) =>\n {2}resolveStepUpGate\(STEP_UP_SOURCES, kind\),\n\);/,
  );
  // DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION) re-pin: the
  // single-factor pages' own actions name their scope, passed through.
  assert.match(
    gate,
    /export async function stepUpRefusal\(kind: PrincipalKind, scope\?: StepUpScope\) \{\n {2}return stepUpRefusalOf\(\n {4}await resolveStepUpGate\(STEP_UP_SOURCES, kind\),\n {4}scope \?\? null,\n {2}\);\n\}/,
  );
  // DEV-001 release 6: and the account's two-step sign-in, as this render's
  // gate answered it, for the applicant workspace's preparation task.
  assert.match(
    gate,
    /export async function attorneyTwoStepState\(\): Promise<\n {2}"on" \| "off" \| "unknown"\n> \{\n {2}const gate = await gateOfThisRender\("attorney"\);\n {2}return gate\.status === "pass"\n {4}\? "on"\n {4}: gate\.status === "never-enrolled"\n {6}\? "off"\n {6}: "unknown";\n\}/,
  );
  assert.equal(gate.match(/\bredirect\(/g).length, 1);
  assert.match(gate, /if \(path !== null\) \{\n {4}redirect\(path\);\n {2}\}/);
  // DEV-001 pass 7: with the page's own route, built by the application
  // (routePathOf) and checked again there (stepUpPathOf).
  // DEV-001 release 6 (pass 17c1) re-pin: and the page's own route pattern,
  // against which a never-enrolled attorney account's single-factor pages
  // are matched (SINGLE_FACTOR_ROUTES).
  // DEV-001 release 6 staging fixes (L5) re-pin: with the page's own query
  // values in their checked canonical form (stepUpQueryOf), checked again
  // with the path by stepUpPathOf // DEV-001
  assert.match(
    gate,
    /const path = stepUpPathOf\(\n {4}await gateOfThisRender\(kind\),\n {4}kind,\n {4}returnPathOf\(\n {6}routePathOf\(route, \(await routeValues\) \?\? undefined\),\n {6}stepUpQueryOf\(await query\),\n {4}\),\n {4}route,\n {2}\);/,
  );
  // DEV-001 pass 7: the layout's question redirects nowhere.
  assert.match(
    gate,
    /export async function steppedUp\(kind: PrincipalKind\): Promise<boolean> \{\n {2}return stepUpPathOf\(await gateOfThisRender\(kind\), kind\) === null;\n\}/,
  );
  assert.doesNotMatch(
    gate,
    /headers|cookies|searchParams|formData|process\.env|\bconsole\b/,
  );
  const actions = read("app/account/actions.ts");
  const code = codeOf(actions);
  assert.match(actions, /^"use server";\n/);
  // DEV-001 release 6 (pass 17a) re-pin: a confirmed code answers with the
  // application boundary's own destination (the verified state carries it,
  // and the form opens it with the App Router) instead of redirecting; the
  // destination is still revalidated, and nothing else is returned.
  assert.deepEqual(importsOf(actions), [
    "next/cache",
    "../../src/application/totp-step-up.ts",
    "../../src/infrastructure/identity/authenticator-provider.ts",
  ]);
  assert.deepEqual(
    [...code.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1]),
    ["startEnrollment", "confirmEnrollment", "confirmStepUp"],
  );
  assert.equal(code.match(/\bexport\b/g).length, 3);
  assert.equal(code.match(/\bredirect\(/g), null);
  assert.match(
    code,
    /function settled\(state: CodeState\): CodeState \{\n {2}if \(state\.status === "verified"\) \{\n {4}revalidatePath\(state\.destination\);\n {2}\}\n {2}return state;\n\}/,
  );
  assert.doesNotMatch(
    code,
    /_previous\.|formData\.|headers|cookies|searchParams|process\.env|\bconsole\b/,
  );
});

test("S2-R6. the new modules stay layered: the application boundary is provider-neutral, and only the adapter talks to Auth, without privileged access", () => {
  for (const file of [
    "src/application/session-assurance.ts",
    "src/application/totp-step-up.ts",
  ]) {
    const source = read(file);
    for (const specifier of importsOf(source)) {
      assert.match(specifier, /^\.\/[a-z-]+\.ts$/, `${file}: ${specifier}`);
    }
    assert.doesNotMatch(
      codeOf(source),
      /supabase|next|react|\bprocess\b|\bconsole\b|\bfetch\s*\(|Date\.now|new Date|Math\.random|cookie|header|localStorage|sessionStorage|\bmfa\b/i,
      file,
    );
    assert.doesNotMatch(codeOf(source), /^(?:let|var) /m, file);
  }
  const adapter = codeOf(
    read("src/infrastructure/identity/authenticator-provider.ts"),
  );
  assert.doesNotMatch(
    adapter,
    /service_role|sb_secret_|ROSUNO_SUPABASE|createClient\b|adminKey|auth\.admin|\.rpc\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|process\.env|\bconsole\b/,
  );
  // Exactly these Auth calls, each once.
  for (const call of [
    "client.auth.getSession()",
    "client.auth.mfa.getAuthenticatorAssuranceLevel(accessJwt)",
    "client.auth.mfa.unenroll({ factorId })",
    "client.auth.mfa.challenge({ factorId })",
    "client.auth.mfa.verify({ factorId, challengeId, code })",
  ]) {
    assert.equal(adapter.split(call).length, 2, call);
  }
  assert.equal(adapter.split("client.auth.mfa.listFactors()").length, 3);
  assert.equal(adapter.match(/client\.auth\.mfa\.enroll\(\{/g).length, 1);
  assert.deepEqual(
    [
      ...new Set(
        [...adapter.matchAll(/\.auth\.(?:mfa\.)?(\w+)\(/g)].map((m) => m[1]),
      ),
    ].sort(),
    [
      "challenge",
      "enroll",
      "getAuthenticatorAssuranceLevel",
      "getSession",
      "listFactors",
      "unenroll",
      "verify",
    ],
  );
  // No log line is handed a code, a key, a link, a token, or an id.
  for (const [call] of adapter.matchAll(/logRequestEvent\([^;]*;/g)) {
    assert.doesNotMatch(
      call,
      /\bcode\b|secret|uri|accessJwt|access_token|factorId|challengeId|\bdata\b/,
      call,
    );
  }
});

// ---------------------------------------------------------------------------
// Rendering and running from source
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

const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

const WIRING = `export const wiring = { sources: null, touched: [], log: [], stop: null, refusal: null };
const delegate = new Proxy({}, {
  get: (_t, key) => {
    wiring.touched.push(String(key));
    if (wiring.sources === null) {
      throw new Error("sources must not be read");
    }
    return wiring.sources[key];
  },
});
export const AUTHENTICATOR_SOURCES = delegate;
export const STEP_UP_SOURCES = delegate;
export const STAFF_CONFIGURATION_SOURCES = delegate;
export const STAFF_VERIFICATION_SOURCES = delegate;
export const ATTORNEY_PROFESSIONAL_SOURCES = delegate;
export const ATTORNEY_PRINCIPAL_SOURCE = delegate;
export const SUPABASE_SERVER_SESSION_SOURCE = delegate;
export const DISCOVERY_SOURCES = delegate;
export const OFFER_SOURCES = delegate;
export const ATTORNEY_SCHEDULE_SOURCES = delegate;
export const PRACTICE_AREA_SOURCES = delegate;
export const ATTORNEY_PHOTO_SOURCES = delegate;
// DEV-001 pass 6: the staff dashboard's sources (a stopped page reads none).
export const STAFF_DASHBOARD_SOURCES = delegate;
// DEV-001 pass 15c: the account standing the guided application reads for
// the account's own name (a stopped page reads none).
export const ACCOUNT_STANDING_SOURCES = delegate;
// DEV-001 release 5 (pass 16b): the practice-area reviews the staff record
// decides in place (a stopped page reads none).
export const STAFF_PRACTICE_AREA_SOURCES = delegate;
// DEV-001 (application identity): the applicant's identity step and the
// staff identity items (a stopped page reads none).
export const IDENTITY_SOURCES = delegate;
export const STAFF_IDENTITY_SOURCES = delegate;
// DEV-001 release 6 (pass 18a): the activation read and command, and
// whether this is Staging or development (each asked only past the gate).
export const ACTIVATION_SOURCES = delegate;
export const isPreProductionEnvironment = () => {
  wiring.touched.push("environment");
  return false;
};
// DEV-001 release 6 (pass 18c; owner decision #40): the attorney's own
// authenticator-reset notice, asked only on an attorney's set-up; it answers
// what the test gives (nothing by default) // DEV-001
export const AUTHENTICATOR_RESET_NOTICE_SOURCE = async () => {
  wiring.touched.push("reset_notice");
  return wiring.resetNotice ?? null;
};
// DEV-001 release 6 (pass 18g; owner decision #55): the attorney's own
// pending replacement link, asked only on an attorney's security page; it
// answers what the test gives (none by default) // DEV-001
export const REPLACEMENT_SOURCES = Object.freeze({
  port: async () => {
    wiring.touched.push("replacement");
    return Object.freeze({ pending: async () => wiring.replacement ?? [] });
  },
});
`;
const NEXT_SERVER = `import { wiring } from "./wiring.mjs";
export async function connection() { wiring.log.push("connection"); }
`;
// DEV-001 release 6 (pass 17a): and the client router the profile editor
// follows "Save and continue" with (never called while rendering).
const NEXT_NAVIGATION = `import { wiring } from "./wiring.mjs";
export class SyntheticRedirect extends Error {}
export function redirect(path) {
  wiring.log.push(["redirect", path]);
  throw new SyntheticRedirect(path);
}
export function useRouter() {
  return { push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} };
}
`;
const NEXT_CACHE = `import { wiring } from "./wiring.mjs";
export function revalidatePath(path) { wiring.log.push(["revalidatePath", path]); }
`;
const REQUEST_LOG = `import { wiring } from "./wiring.mjs";
export async function logRequestEvent(level, event) { wiring.log.push(["log", level, event]); }
`;
// DEV-001 release 6 (pass 18b): the read-path drain's stand-in records each
// schedule (a stopped page schedules none).
const READ_PATH_DRAIN = `import { wiring } from "./wiring.mjs";
export async function scheduleReadPathDrains(scope) { wiring.log.push(["drain", scope ?? null]); }
`;
// A gate stand-in: a page stops when wiring.stop names a path, and an action
// gets wiring.refusal.
const GATE = `import { wiring } from "./wiring.mjs";
import { redirect } from "./next-navigation.mjs";
export async function requireSteppedUp(kind) {
  wiring.log.push(["gate", kind]);
  if (wiring.stop !== null) {
    redirect(wiring.stop);
  }
}
export async function stepUpRefusal(kind) {
  wiring.log.push(["gate", kind]);
  return wiring.refusal;
}
`;

// A transpiling loader: app and presentation modules are transpiled with
// their imports relinked; application modules load as they are; the named
// paths are stand-ins; anything else in infrastructure is refused.
function harness(prefix, stubbed) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(directory, { recursive: true, force: true }));
  const target = (name) => pathToFileURL(join(directory, name)).href;
  const write = (name, text) => writeFileSync(join(directory, name), text);
  // DEV-001 release 6 (pass 17a): the first-party link, linked to the
  // stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
  const appLink = writeAppLink(directory);
  write("wiring.mjs", WIRING);
  write("next-server.mjs", NEXT_SERVER);
  write("next-navigation.mjs", NEXT_NAVIGATION);
  write("next-cache.mjs", NEXT_CACHE);
  write("request-log.mjs", REQUEST_LOG);
  write("gate.mjs", GATE);
  write("read-path-drain.mjs", READ_PATH_DRAIN);
  const stubs = {
    "next/server": "next-server.mjs",
    "next/navigation": "next-navigation.mjs",
    "next/cache": "next-cache.mjs",
    "src/infrastructure/observability/request-log.ts": "request-log.mjs",
    ...stubbed,
  };
  const built = new Map();
  function targetOf(from, specifier) {
    if (specifier === "react") return react;
    if (specifier === "react/jsx-runtime") return jsxRuntime;
    if (Object.hasOwn(stubs, specifier)) return target(stubs[specifier]);
    assert.ok(specifier.startsWith("."), `${from}: ${specifier}`);
    const path = posix.normalize(posix.join(posix.dirname(from), specifier));
    if (path === "src/presentation/app-link.tsx") return appLink;
    if (Object.hasOwn(stubs, path)) return target(stubs[path]);
    assert.ok(!path.startsWith("src/infrastructure/"), `${from}: ${path}`);
    return path.startsWith("src/application/") ? real(path) : build(path);
  }
  function build(path) {
    if (built.has(path)) return built.get(path);
    const code = transpile(read(path), path).replace(
      /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
      (_m, keyword, specifier) => `${keyword}"${targetOf(path, specifier)}"`,
    );
    const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
    write(name, code);
    built.set(path, target(name));
    return target(name);
  }
  return { load: async (path) => import(build(path)), target };
}

const WIRED = {
  "src/infrastructure/identity/authenticator-provider.ts": "wiring.mjs",
  "src/infrastructure/staff/staff-configuration-adapter.ts": "wiring.mjs",
  "src/infrastructure/staff/staff-verification-adapter.ts": "wiring.mjs",
  "src/infrastructure/professional/attorney-professional-adapter.ts":
    "wiring.mjs",
  "src/infrastructure/identity/attorney-principal-source.ts": "wiring.mjs",
  "src/infrastructure/identity/server-session-source.ts": "wiring.mjs",
  // DEV-001 (journey fixes): the professional page's listing and "To
  // finish" reads after approval (a stopped page reads none of them).
  "src/infrastructure/discovery/discovery-adapter.ts": "wiring.mjs",
  "src/infrastructure/offers/consultation-offer-adapter.ts": "wiring.mjs",
  "src/infrastructure/scheduling/attorney-schedule-adapter.ts": "wiring.mjs",
  // DEV-001 pass 5: the professional page's practice-area summary (a stopped
  // page reads none of it).
  "src/infrastructure/professional/practice-area-adapter.ts": "wiring.mjs",
  // DEV-001 pass 5 (Feature 4): the professional page's profile photo and
  // the verification review's photo decision (a stopped page or refused
  // action reads none of it).
  "src/infrastructure/professional/attorney-photo-adapter.ts": "wiring.mjs",
  // DEV-001 pass 6: the staff dashboard's reads (a stopped page reads none).
  "src/infrastructure/staff/staff-dashboard-adapter.ts": "wiring.mjs",
  // DEV-001 pass 15c: the guided application's account standing read (a
  // stopped page reads none of it).
  "src/infrastructure/identity/account-standing-source.ts": "wiring.mjs",
  // DEV-001 release 5 (pass 16b): the staff record's practice-area reviews
  // (a stopped page reads none of them).
  "src/infrastructure/staff/staff-practice-area-adapter.ts": "wiring.mjs",
  // DEV-001 (application identity): the applicant's identity step and the
  // staff record's identity items (a stopped page reads none).
  "src/infrastructure/professional/identity-adapter.ts": "wiring.mjs",
  "src/infrastructure/staff/staff-identity-adapter.ts": "wiring.mjs",
  // DEV-001 release 6 (pass 18b): the staff dashboard's and finance view's
  // read-path drain (a stopped page schedules none).
  "src/infrastructure/jobs/read-path-drain.ts": "read-path-drain.mjs",
  // DEV-001 release 6 (pass 18a): the activation read and command, and the
  // environment class (a stopped page or refused action asks none).
  "src/infrastructure/professional/marketplace-activation-adapter.ts":
    "wiring.mjs",
  "src/infrastructure/environment/environment-configuration.ts": "wiring.mjs",
  // DEV-001 release 6 (pass 18c): the authenticator-reset notice the
  // attorney's set-up asks (a stopped page asks nothing) // DEV-001
  "src/infrastructure/identity/authenticator-reset-notice-adapter.ts":
    "wiring.mjs",
};

// Account pages and the real gate and account actions, over synthetic
// sources.
const accountHarness = harness("rosuno-s2-account-", WIRED);
const { wiring } = await import(accountHarness.target("wiring.mjs"));
const { SyntheticRedirect } = await import(
  accountHarness.target("next-navigation.mjs")
);

function resetWiring(target, sources) {
  target.sources = sources;
  target.resetNotice = null;
  target.touched.length = 0;
  target.log.length = 0;
  target.stop = null;
  target.refusal = null;
}
const reset = (sources = null) => resetWiring(wiring, sources);

// DEV-001 release 6 (pass 18c): a render may give the attorney's reset
// notice (nothing by default) // DEV-001
async function render(path, sources, props, resetNotice = null) {
  reset(sources);
  wiring.resetNotice = resetNotice;
  const module = await accountHarness.load(path);
  const html = renderToStaticMarkup(await module.default(props));
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ")
      .trim(),
    hrefs: [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    metadata: module.metadata,
  };
}

const query = (to) => ({
  searchParams: Promise.resolve(to === undefined ? {} : { to }),
});

test("S2-R7. the security page shows one fixed state per principal and assurance, and links only to fixed addresses", async () => {
  const w = createWorld();
  const fresh = addAccount(w, 1, { staff: "active" });
  const enrolled = addAccount(w, 2, { attorney: "applicant", factors: [{}] });
  const stepped = addAccount(w, 3, {
    staff: "active",
    level: "aal2",
    factors: [{}],
  });
  const client = addAccount(w, 4);
  const page = "app/account/security/page.tsx";
  const setUp = await render(page, sourcesFor(w, fresh.authId), query("staff"));
  assert.ok(setUp.text.includes("Set up an authenticator app"));
  assert.ok(setUp.html.includes("<form"));
  assert.ok(setUp.html.includes('value="start-authenticator-setup"'));
  // DEV-001 release 4 (pass 15c; the owner's directive: administrators never
  // appear as clients while signing in): a staff member's states are drawn
  // in the staff frame without its navigation; its one link is the frame's
  // brand (the public home page), and no other workspace is offered.
  const staffFramed = (view) => {
    assert.ok(view.html.includes('data-rz="staff.workspace"'));
    assert.ok(view.text.includes("Admin · Sign-in security"));
    assert.equal(view.hrefs[0], "/");
    assert.doesNotMatch(view.html, /href="\/client|Client workspace/);
  };
  staffFramed(setUp);
  assert.deepEqual(setUp.hrefs, ["/"]);
  assert.equal(setUp.metadata.robots.index, false);
  assert.equal(setUp.metadata.robots.follow, false);
  assert.equal(setUp.html.includes("<img"), false);
  const step = await render(
    page,
    sourcesFor(w, enrolled.authId),
    query("staff"),
  );
  assert.ok(step.text.includes("Authenticator app set up"));
  assert.deepEqual(step.hrefs, ["/account/step-up?to=attorney"]);
  assert.equal(step.html.includes("<form"), false);
  const done = await render(
    page,
    sourcesFor(w, stepped.authId),
    query("//elsewhere.invalid"),
  );
  assert.ok(done.text.includes("Sign-in confirmed"));
  staffFramed(done);
  assert.deepEqual(done.hrefs, ["/", "/staff"]);
  // An attorney's states keep the account card (no staff frame).
  assert.equal(step.html.includes('data-rz="staff.workspace"'), false);
  // DEV-001 release 6 (pass 18c; owner decision #40): an attorney whose
  // authenticator staff reset is told to set up a new one; the notice is
  // asked only on an attorney's set-up, and its answer changes the wording
  // only, never what is offered // DEV-001
  const attorney = addAccount(w, 5, { attorney: "approved" });
  const ordinary = await render(page, sourcesFor(w, attorney.authId), query());
  assert.ok(wiring.touched.includes("reset_notice"));
  assert.equal(ordinary.text.includes("Set up your new authenticator"), false);
  const afterReset = await render(
    page,
    sourcesFor(w, attorney.authId),
    query(),
    "2026-12-05T10:00:00.000000+00:00",
  );
  assert.ok(afterReset.text.includes("Set up your new authenticator"));
  assert.ok(afterReset.html.includes('value="start-authenticator-setup"'));
  assert.equal(
    afterReset.html.replace(/<[^>]*>/g, "").includes("2026-12-05T10:00"),
    false,
  );
  const unreadable = await render(
    page,
    sourcesFor(w, attorney.authId),
    query(),
    "soon",
  );
  assert.equal(
    unreadable.text.includes("Set up your new authenticator"),
    false,
  );
  const staffNotice = await render(
    page,
    sourcesFor(w, fresh.authId),
    query("staff"),
    "2026-12-05T10:00:00.000000+00:00",
  );
  assert.equal(wiring.touched.includes("reset_notice"), false);
  assert.equal(
    staffNotice.text.includes("Set up your new authenticator"),
    false,
  );
  const denied = await render(page, sourcesFor(w, client.authId), query());
  assert.ok(denied.text.includes("Sign-in security not available"));
  // DEV-001 release 6 (pass 18f; RECONCILE T5) re-pin: no home-return link
  // (the header's own navigation leaves the page); as strict // DEV-001
  assert.deepEqual(denied.hrefs, []);
  const anonymous = await render(page, sourcesFor(w, null), query());
  assert.ok(anonymous.text.includes("Sign in to continue"));
  // DEV-001 release 6 staging fixes (D4) re-pin: signing in continues to
  // this page (a fixed address) // DEV-001
  assert.deepEqual(anonymous.hrefs, [
    "/sign-in?continuation=%2Faccount%2Fsecurity",
  ]);
  // D4: a session ended by a reset (the token still verifies, the provider
  // says its session no longer exists) is signed out, not unavailable.
  const ended = await render(
    page,
    sourcesFor(w, fresh.authId, {
      sources: {
        account: { currentAccount: async () => ({ kind: "signed-out" }) },
      },
    }),
    query(),
  );
  assert.ok(ended.text.includes("Sign in to continue"));
  assert.equal(ended.text.includes("Sign-in security unavailable"), false);
  assert.deepEqual(ended.hrefs, [
    "/sign-in?continuation=%2Faccount%2Fsecurity",
  ]);
  const unavailable = await render(
    page,
    sourcesFor(w, fresh.authId, {
      sources: {
        assurance: { currentAssurance: async () => ({ kind: "unreadable" }) },
      },
    }),
    query(),
  );
  assert.ok(unavailable.text.includes("Sign-in security unavailable"));
  assert.deepEqual(unavailable.hrefs, []);
  assert.equal(unavailable.html.includes("<form"), false);
  assert.deepEqual(wiring.log, ["connection"]);
});

test("S2-R8. the step-up page offers the code form only to a principal at aal1 with a verified factor", async () => {
  const w = createWorld();
  const enrolled = addAccount(w, 1, { staff: "active", factors: [{}] });
  const fresh = addAccount(w, 2, { attorney: "approved" });
  const stepped = addAccount(w, 3, {
    attorney: "approved",
    level: "aal2",
    factors: [{}],
  });
  const client = addAccount(w, 4);
  const page = "app/account/step-up/page.tsx";
  const ready = await render(
    page,
    sourcesFor(w, enrolled.authId),
    query("staff"),
  );
  // DEV-001 release 4 (pass 15c): a staff member confirms in the staff frame
  // with staff wording; the frame's one link is its brand (the public home
  // page), and no client workspace is offered.
  assert.ok(ready.text.includes("Confirm your staff sign-in"));
  assert.ok(ready.text.includes("Admin · Sign-in security"));
  assert.ok(ready.html.includes('data-rz="staff.workspace"'));
  assert.doesNotMatch(ready.html, /href="\/client|Client workspace/);
  assert.ok(ready.html.includes('name="code"'));
  assert.ok(
    ready.html.includes('autoComplete="one-time-code"') ||
      ready.html.includes('autocomplete="one-time-code"'),
  );
  assert.ok(ready.html.includes('name="to" value="staff"'));
  assert.deepEqual(ready.hrefs, ["/"]);
  const setUp = await render(
    page,
    sourcesFor(w, fresh.authId),
    query("attorney"),
  );
  assert.deepEqual(setUp.hrefs, ["/account/security?to=attorney"]);
  assert.equal(setUp.html.includes("<form"), false);
  // An attorney keeps the account card and its own wording.
  assert.equal(setUp.html.includes('data-rz="staff.workspace"'), false);
  const done = await render(
    page,
    sourcesFor(w, stepped.authId),
    query("staff"),
  );
  // DEV-001 (hosted E2E D2): an attorney who is not also staff continues
  // through the central workspace routing.
  assert.deepEqual(done.hrefs, ["/workspace"]);
  assert.ok(
    (await render(page, sourcesFor(w, client.authId), query())).text.includes(
      "Not available",
    ),
  );
  assert.deepEqual((await render(page, sourcesFor(w, null), query())).hrefs, [
    "/sign-in",
  ]);
  // A hostile destination never reaches the form or a link.
  const hostile = await render(
    page,
    sourcesFor(w, enrolled.authId),
    query("https://elsewhere.invalid"),
  );
  assert.ok(hostile.html.includes('name="to" value="staff"'));
  assert.equal(hostile.html.includes("elsewhere"), false);
});

test("S2-R9. the real gate sends a principal at aal1 to a fixed account page, passes everyone else, and refuses a gated change", async () => {
  const gate = await accountHarness.load("app/account/gate.ts");
  const w = createWorld();
  const enrolled = addAccount(w, 1, { staff: "active", factors: [{}] });
  const fresh = addAccount(w, 2, { attorney: "applicant" });
  const stepped = addAccount(w, 3, {
    staff: "active",
    level: "aal2",
    factors: [{}],
  });
  const client = addAccount(w, 4);
  const stopped = async (account, kind) => {
    reset(sourcesFor(w, account?.authId ?? null));
    try {
      await gate.requireSteppedUp(kind);
      return null;
    } catch (error) {
      assert.ok(error instanceof SyntheticRedirect);
      return error.message;
    }
  };
  assert.equal(await stopped(enrolled, "staff"), "/account/step-up?to=staff");
  assert.equal(
    await stopped(fresh, "attorney"),
    "/account/security?to=attorney",
  );
  // DEV-001 pass 7 (hosted E2E D2 residual): a page naming its own route
  // (with its route values) is returned to exactly; anything the checked
  // rule refuses leaves the fixed account page.
  const stoppedAt = async (account, kind, route, values) => {
    reset(sourcesFor(w, account?.authId ?? null));
    try {
      await gate.requireSteppedUp(
        kind,
        route,
        values === undefined ? undefined : Promise.resolve(values),
      );
      return null;
    } catch (error) {
      assert.ok(error instanceof SyntheticRedirect);
      return error.message;
    }
  };
  assert.equal(
    await stoppedAt(enrolled, "staff", "/staff/finance"),
    "/account/step-up?to=%2Fstaff%2Ffinance",
  );
  assert.equal(
    await stoppedAt(enrolled, "staff", "/staff/finance/[payment]", {
      payment: "00000000-0000-4000-8000-000000000001",
    }),
    "/account/step-up?to=%2Fstaff%2Ffinance%2F00000000-0000-4000-8000-000000000001",
  );
  assert.equal(
    await stoppedAt(fresh, "attorney", "/attorney/offers"),
    "/account/security?to=%2Fattorney%2Foffers",
  );
  for (const [kind, route, values] of [
    ["staff", "/attorney/offers"],
    ["staff", "https://elsewhere.invalid/staff"],
    ["staff", "//elsewhere.invalid/staff"],
    ["staff", "/staff/../account"],
    ["staff", "/staff/finance?x=1"],
    ["staff", "/staff/finance#x"],
    ["staff", "/staff/%2e%2e"],
    ["staff", "/staff/finance/[payment]", {}],
    ["staff", "/staff/finance/[payment]", { payment: "../account" }],
    ["staff", "/staff/finance/[payment]", { payment: "a/b" }],
    ["staff", "/staff/finance/[payment]", { payment: ["a", "b"] }],
    ["staff", "/staff/finance/[payment]", { payment: "x?to=//e" }],
  ]) {
    assert.equal(
      await stoppedAt(enrolled, kind, route, values),
      "/account/step-up?to=staff",
      `${route} ${JSON.stringify(values)}`,
    );
  }
  assert.equal(await stoppedAt(stepped, "staff", "/staff/finance"), null);
  assert.equal(await stopped(stepped, "staff"), null);
  assert.equal(await stopped(client, "staff"), null);
  assert.equal(await stopped(null, "attorney"), null);
  assert.equal(await stopped(fresh, "staff"), null);
  reset(sourcesFor(w, enrolled.authId));
  assert.deepEqual(await gate.stepUpRefusal("staff"), {
    status: "step-up-required",
  });
  reset(sourcesFor(w, stepped.authId));
  assert.equal(await gate.stepUpRefusal("staff"), null);
  reset(
    sourcesFor(w, enrolled.authId, {
      sources: {
        assurance: { currentAssurance: async () => ({ kind: "unreadable" }) },
      },
    }),
  );
  assert.deepEqual(await gate.stepUpRefusal("staff"), {
    status: "unavailable",
  });
  assert.equal(await stopped(enrolled, "staff"), "/account/step-up?to=staff");
});

test("S2-R10. a confirmed code returns only to the fixed workspace; any other outcome stays on the page and redirects nowhere", async () => {
  const actions = await accountHarness.load("app/account/actions.ts");
  const run = async (sources, action, formData) => {
    reset(sources);
    try {
      return {
        state: await actions[action]({ status: "idle" }, formData),
        log: [...wiring.log],
      };
    } catch (error) {
      assert.ok(error instanceof SyntheticRedirect);
      return { redirected: error.message, log: [...wiring.log] };
    }
  };
  const w = createWorld();
  const staff = addAccount(w, 1, {
    staff: "active",
    attorney: "approved",
    factors: [{}],
  });
  // DEV-001 release 6 (pass 17a) re-pin: the fixed destination is the
  // verified state's (the form opens it), never a redirect.
  assert.deepEqual(
    await run(
      sourcesFor(w, staff.authId),
      "confirmStepUp",
      form({ code: "123456", to: "https://elsewhere.invalid" }),
    ),
    {
      // DEV-001 pass 7 (O1): the attorney workspace's Overview.
      state: { status: "verified", destination: "/attorney/dashboard" },
      log: [["revalidatePath", "/attorney/dashboard"]],
    },
  );
  w.accounts.get(staff.authId).level = "aal1";
  assert.deepEqual(
    (
      await run(
        sourcesFor(w, staff.authId),
        "confirmStepUp",
        form({ code: "123456", to: "staff" }),
      )
    ).state,
    { status: "verified", destination: "/staff" },
  );
  w.accounts.get(staff.authId).level = "aal1";
  assert.deepEqual(
    await run(
      sourcesFor(w, staff.authId),
      "confirmStepUp",
      form({ code: "000000", to: "staff" }),
    ),
    { state: { status: "wrong-code" }, log: [] },
  );
  const fresh = addAccount(w, 2, { staff: "active" });
  const started = await run(
    sourcesFor(w, fresh.authId),
    "startEnrollment",
    form({ intent: "start-authenticator-setup" }),
  );
  assert.equal(started.state.status, "pending");
  assert.deepEqual(started.log, []);
  assert.deepEqual(
    (
      await run(
        sourcesFor(w, fresh.authId),
        "confirmEnrollment",
        form({ code: "123456", to: "staff" }),
      )
    ).state,
    { status: "verified", destination: "/staff" },
  );
});

// Gated pages and actions, driven with a gate stand-in.
const gatedHarness = harness("rosuno-s2-gated-", {
  ...WIRED,
  "app/account/gate.ts": "gate.mjs",
});
const { wiring: gated } = await import(gatedHarness.target("wiring.mjs"));
const { SyntheticRedirect: GatedRedirect } = await import(
  gatedHarness.target("next-navigation.mjs")
);
const resetGated = (sources = null) => resetWiring(gated, sources);

test("S2-R11. a stopped attorney or staff page redirects before it reads anything, and a passing one goes on to its own decision", async () => {
  for (const [path, kind, props] of [
    ["app/staff/page.tsx", "staff", undefined],
    [
      "app/staff/verification/page.tsx",
      "staff",
      { searchParams: Promise.resolve({}) },
    ],
    [
      "app/staff/policies/[version]/page.tsx",
      "staff",
      { params: Promise.resolve({ version: "x" }) },
    ],
    ["app/attorney/page.tsx", "attorney", undefined],
    // DEV-001 release 4: with its query values, as Next.js always passes
    // them (the guided application's step). DEV-001 pass 16b: its section.
    [
      "app/attorney/professional/page.tsx",
      "attorney",
      { searchParams: Promise.resolve({ section: "credentials" }) },
    ],
  ]) {
    const page = await gatedHarness.load(path);
    resetGated();
    gated.stop = `/account/step-up?to=${kind}`;
    await assert.rejects(() => page.default(props), GatedRedirect, path);
    assert.deepEqual(gated.log, [
      "connection",
      ["gate", kind],
      ["redirect", `/account/step-up?to=${kind}`],
    ]);
    assert.deepEqual(gated.touched, [], path);
  }
});

test("S2-R12. a gated server action returns the fixed step-up refusal before its use case or any source is reached", async () => {
  const cases = [
    ["app/staff/actions.ts", "createPolicyVersionAction", "staff"],
    ["app/staff/actions.ts", "grantCapabilityAction", "staff"],
    ["app/staff/verification/actions.ts", "recordFinding", "staff"],
    ["app/staff/verification/actions.ts", "changeStage", "staff"],
    ["app/attorney/professional/actions.ts", "saveDetails", "attorney"],
    ["app/attorney/professional/actions.ts", "submitForReview", "attorney"],
  ];
  for (const [path, name, kind] of cases) {
    const actions = await gatedHarness.load(path);
    for (const refusal of [
      { status: "step-up-required" },
      { status: "unavailable" },
    ]) {
      resetGated();
      gated.refusal = refusal;
      const state = await actions[name](
        { status: "idle" },
        form({ code: "x" }),
      );
      assert.equal(state, refusal, `${path} ${name}`);
      assert.deepEqual(gated.log, [["gate", kind]], `${path} ${name}`);
      assert.deepEqual(gated.touched, [], `${path} ${name}`);
    }
    // Let through, the use case runs and answers for itself.
    resetGated({});
    gated.refusal = null;
    const answered = await actions[name]({ status: "idle" }, form({}));
    assert.notEqual(answered.status, "step-up-required", `${path} ${name}`);
    assert.deepEqual(gated.log[0], ["gate", kind], `${path} ${name}`);
  }
});
