// DEV-001 hosted end-to-end defects D6 and D7 (Staging at owner main
// 0024362). D6: in the "more information" state the account strip said
// "Application in progress" while the page said "More information needed";
// the strip now reads the standing with the staff requests for more
// information. D7: no success message after a staff action whose form the
// refreshed page removed (request more information, a practice-area
// decision, approve, suspend, an eligibility determination); a recorded
// answer is now announced to the page's notice when it arrives. Every value
// is synthetic test data.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { accountSummaryOf } from "../src/application/workspace-routing.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-e2e-staff-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// The notice module, transpiled with its imports relinked to React and a
// stand-in design system.
async function loadNotice() {
  const output = ts.transpileModule(
    read("src/presentation/recorded-notice.tsx"),
    {
      fileName: "recorded-notice.tsx",
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
    },
  );
  assert.deepEqual(output.diagnostics, []);
  writeFileSync(
    join(directory, "design-system.mjs"),
    "export function Alert() { return null; }\n",
  );
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react" || specifier === "react/jsx-runtime") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (specifier === "./design-system.tsx") {
        return `${keyword}"${pathToFileURL(join(directory, "design-system.mjs")).href}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  writeFileSync(join(directory, "recorded-notice.mjs"), code);
  return import(pathToFileURL(join(directory, "recorded-notice.mjs")).href);
}

test("E2E-D6. the account strip names the more-information state as the application page does", () => {
  const strip = codeOf(read("app/account/strip.tsx"));
  assert.match(
    strip,
    /await resolveAccountStanding\(ACCOUNT_STANDING_WITH_REQUESTS\)/,
  );
  const standing = {
    status: "ready",
    email: "synthetic@example.invalid",
    displayName: null,
    accountState: "active",
    registrationPath: "attorney",
    staff: false,
    client: false,
    attorney: "more-information",
    informationRequests: [],
  };
  assert.equal(
    accountSummaryOf(standing, "attorney").standing,
    "More information needed",
  );
  assert.equal(
    accountSummaryOf({ ...standing, attorney: "in-progress" }, "attorney")
      .standing,
    "Application in progress",
  );
});

test("E2E-D7. a recorded staff change is announced to the page's notice when the answer arrives, however the refreshed page changes", async () => {
  // A stand-in window: the module only dispatches an event on it.
  const events = [];
  globalThis.window = {
    dispatchEvent: (event) => {
      events.push(event.type);
      return true;
    },
  };
  try {
    const source = read("src/presentation/recorded-notice.tsx");
    assert.match(source, /^"use client";\n/);
    assert.doesNotMatch(
      codeOf(source),
      /\bstyle=|localStorage|sessionStorage|fetch\(/,
    );
    const { announcing } = await loadNotice();
    const recorded = { status: "recorded" };
    const refused = { status: "denied" };
    const wrapped = announcing(
      async (_previous, form) => (form === "ok" ? recorded : refused),
      (state) => state.status === "recorded",
    );
    assert.equal(await wrapped({ status: "idle" }, "ok"), recorded);
    assert.equal(await wrapped({ status: "idle" }, "no"), refused);
    assert.deepEqual(events, ["rosuno:staff-recorded"]);
    assert.match(
      codeOf(source),
      /const next = await action\(previous, formData\);\n\s+if \(recorded\(next\)\) \{\n\s+window\.dispatchEvent\(new Event\(RECORDED_EVENT\)\);\n\s+\}\n\s+return next;/,
    );
  } finally {
    delete globalThis.window;
  }
  // The verification forms (findings, stage changes such as approve,
  // suspend or a request for more information, photo decisions and
  // eligibility determinations) all go through the announcing hook.
  const verification = codeOf(read("app/staff/verification/forms.tsx"));
  assert.match(
    verification,
    /const announced = useMemo\(\(\) => announcing\(action, isRecorded\), \[action\]\);\n\s+return useActionState\(announced, INITIAL_STAFF_STATE\);/,
  );
  // DEV-001 release 4 (pass 15a): the one evidence form (recordEvidence:
  // a finding or an unavailable source) and the prepared information
  // request (requestInformation: the request for more information) go
  // through the same hook.
  for (const action of [
    "recordEvidence",
    "recordDiscipline",
    "changeStage",
    "requestInformation",
    "decidePhoto",
    "recordDetermination",
  ]) {
    assert.match(verification, new RegExp(`useForm\\(${action}\\)`), action);
  }
  assert.doesNotMatch(
    verification,
    /useActionState\((?:recordEvidence|recordFinding|changeStage|recordDetermination|requestInformation)\b/,
  );
  // The practice-area decisions announce an applied decision, and the
  // review page shows the notice.
  const practice = codeOf(
    read("app/staff/verification/practice-areas/forms.tsx"),
  );
  assert.match(
    practice,
    /const announcedReview = announcing\(\n\s+reviewAction,\n\s+\(state: StaffPracticeAreaActionState\) =>\n\s+state\.status === "outcome" && state\.outcome === "applied",\n\s*\);/,
  );
  assert.match(practice, /useActionState\(\n\s+announcedReview,/);
  assert.match(
    codeOf(
      read("app/staff/verification/practice-areas/[authorisation]/page.tsx"),
    ),
    /<RecordedNotice \/>/,
  );
  // DEV-001 release 4 (pass 15a): the record (record.tsx) is drawn on the
  // record's own page and beside the queue, with its notice.
  assert.match(
    codeOf(read("app/staff/verification/record.tsx")),
    /<RecordedNotice \/>/,
  );
});

test("E2E-D11. the staff verification record: one prefix per heading, UTC times, plain periods, and an evidence table that wraps", async () => {
  const { instantShown, periodShown } =
    await import("../src/application/staff-verification.ts");
  assert.equal(
    instantShown("2026-11-29T20:36:12.286912+00:00"),
    "2026-11-29 20:36 UTC",
  );
  assert.equal(instantShown("2026-11-29"), "2026-11-29");
  assert.equal(instantShown(null), "Not stated");
  assert.equal(periodShown(null, null), "Not stated");
  assert.equal(periodShown("2026-01-01", null), "From 2026-01-01");
  assert.equal(periodShown(null, "2026-12-31"), "Until 2026-12-31");
  assert.equal(
    periodShown("2026-01-01", "2026-12-31"),
    "2026-01-01 to 2026-12-31",
  );
  const application = codeOf(read("src/application/staff-verification.ts"));
  assert.doesNotMatch(application, /\$\{shown\([^)]*\)\} to \$\{shown/);
  assert.match(application, /\["Requested", instantShown\(r\.requestedAt\)\]/);
  // DEV-001 release 4 (pass 15a): the record panel names each claim once
  // by its kind and jurisdiction ("License SYN-1 · State"), lists each
  // claim's evidence in the viewer's time (LocalTime) instead of a table,
  // and keeps the exact instant only under Technical details (R9).
  const page = codeOf(read("app/staff/verification/record.tsx"));
  assert.doesNotMatch(page, /KIND_HEADINGS/);
  assert.match(
    read("src/presentation/staff-review-labels.ts"),
    /return `\$\{record\.title\} · \$\{record\.jurisdiction\}`;/,
  );
  assert.match(page, /title=\{claimTitleOf\(record\)\}/);
  assert.doesNotMatch(page, /<Table\b/);
  const css = read("app/styles/product-staff.css");
  assert.match(
    css,
    /\.W\.st \.st-subcard \.rz-table th,\n\.W\.st \.st-subcard \.rz-table td \{\n {2}overflow-wrap: anywhere;\n\}/,
  );
  assert.match(
    css,
    /\.W\.st \.st-evt \{\n {2}min-width: 0;\n {2}overflow-wrap: anywhere;/,
  );
});

test("E2E-D3-D5-D13. the layout corrections: wrapping card facts, the calm Overview with Availability, long account values, one Account and Sign out, the request title on phones and the Talk Now title", () => {
  const product = read("app/styles/product.css");
  // D3: a long card fact wraps inside its column (DEV-001 release 6, pass
  // 17b re-pin: on a phone, where the card is narrow; above it the
  // reference's own nowrap and the short "Licensed in" line).
  assert.match(
    product,
    /@media \(max-width: 700px\) \{\n {2}\.acard \.info \.i \{\n {4}align-items: flex-start;\n {4}white-space: normal;\n {2}\}/,
  );
  assert.match(
    product,
    /\n {2}\.acard \.info \.i > span \{\n {4}min-width: 0;\n {4}overflow-wrap: anywhere;\n {2}\}\n\}/,
  );
  // D5: a long account value wraps.
  assert.match(
    product,
    /\.rz \.rz-surface h1,\n\.rz \.rz-table td \{\n {2}overflow-wrap: anywhere;\n\}/,
  );
  // D13: the site header's Account and Sign out yield to an area's strip.
  assert.match(
    product,
    /body:has\(\.rz-acct\) \.rz \.rz-hdr-acct \{\n {2}display: none;\n\}/,
  );
  const chrome = codeOf(read("src/presentation/site-chrome.tsx"));
  assert.match(
    chrome,
    /className="btn btn-quiet btn-sm rz-hdr-acct"\n\s+href="\/account"/,
  );
  assert.match(
    chrome,
    /<span className="rz-hdr-acct">\n\s+<form action=\{signOut\}>/,
  );
  assert.match(
    read("src/presentation/account-strip.tsx"),
    /<div className="rz rz-acct">/,
  );
  // D4: the calm Overview names a place for the Availability card.
  // DEV-001 hosted E2E r116 (D4 residual): the card now shares the last row
  // with the updates (the design's own pairing), Up next and Coming up
  // stacked beside Performance (also pinned in dev-001-hosted-e2e-r116).
  const attorney = read("app/styles/product-attorney.css");
  assert.match(
    attorney,
    /\.W \.w-ov:has\(> \.w-att \.w-calm\):has\(> \.w-todo\) \{\n {2}grid-template-areas:\n {4}"att att att att att att att att att att att att"\n {4}"today today today today today perf perf perf perf perf perf perf"\n {4}"up up up up up perf perf perf perf perf perf perf"\n {4}"rec rec rec rec rec rec rec todo todo todo todo todo";/,
  );
  assert.match(
    attorney,
    /\.aw \.aw-talkrow > \.b \{\n {2}flex: none;\n {2}white-space: nowrap;\n\}/,
  );
  // D13: the request page's title above the stepper on a phone.
  assert.match(
    read("app/styles/product-client.css"),
    /\.rz \.m4-rq > \.row\.between > h1 \{\n {4}flex: 1 1 100%;\n {2}\}/,
  );
});
