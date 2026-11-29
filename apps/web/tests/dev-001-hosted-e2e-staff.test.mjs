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
  for (const action of [
    "recordFinding",
    "recordUnavailableSource",
    "recordDiscipline",
    "changeStage",
    "decidePhoto",
    "recordDetermination",
  ]) {
    assert.match(verification, new RegExp(`useForm\\(${action}\\)`), action);
  }
  assert.doesNotMatch(
    verification,
    /useActionState\((?:recordFinding|changeStage|recordDetermination)\b/,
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
  assert.match(
    codeOf(read("app/staff/verification/[attorney]/page.tsx")),
    /<RecordedNotice \/>/,
  );
});
