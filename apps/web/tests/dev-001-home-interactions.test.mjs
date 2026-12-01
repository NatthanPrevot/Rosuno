// DEV-001 pass 6 (PASS6-SPEC §1): the Home page's interactions of the
// owner's UI/UX design (Home.dc.html): the available-now legal-issue filter
// (a first-party GET form; the server reads the directory's own instant list
// for the chosen area and never broadens an unknown one), the carousel's
// count and arrows (no timer, storage, network call or inline style), the
// legal-issue explorer's ARIA tabs, the finder's wording and the schedule
// links. Every id and name is synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-home-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

async function load(path) {
  const output = ts.transpileModule(read(path), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], path);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      if (
        specifier === "./app-link.tsx" ||
        specifier === "../src/presentation/app-link.tsx"
      ) {
        return `${keyword}"${appLink}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  return import(pathToFileURL(join(directory, name)).href);
}

const available = await load("src/presentation/home-available.tsx");
const issues = await load("src/presentation/home-issues.tsx");
const finder = await load("app/home-finder.tsx");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const J = id(601);
const AREAS = [
  { id: id(701), name: "Synthetic family" },
  { id: id(702), name: "Synthetic housing" },
];

const attributesOf = (html, tag) =>
  [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "g"))].map((m) => m[1]);
const attribute = (attributes, name) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1] ?? null;

test("HI-1. the filter is one GET form back to the home page's list, with exactly the jurisdiction and the practice-area buttons; the chosen one is pressed", () => {
  const html = renderToStaticMarkup(
    createElement(available.HomeAreaFilter, {
      areas: AREAS,
      jurisdictionId: J,
      selected: AREAS[1].id,
    }),
  );
  const forms = attributesOf(html, "form");
  assert.equal(forms.length, 1);
  // DEV-001 release 6 (pass 17a) re-pin: the shared GET form (next/form)
  // sends no method attribute (GET, the HTML default).
  assert.equal(attribute(forms[0], "method"), null);
  assert.equal(attribute(forms[0], "action"), "/#available");
  assert.deepEqual(
    [...new Set([...html.matchAll(/\sname="([^"]+)"/g)].map((m) => m[1]))],
    ["jurisdiction", "practice_area"],
  );
  const buttons = attributesOf(html, "button");
  assert.deepEqual(
    buttons.map((b) => [
      attribute(b, "type"),
      attribute(b, "value"),
      attribute(b, "aria-pressed"),
      attribute(b, "class"),
    ]),
    [
      ["submit", "", "false", null],
      ["submit", AREAS[0].id, "false", null],
      ["submit", AREAS[1].id, "true", "on"],
    ],
  );
  assert.match(html, /role="group" aria-label="Filter by legal issue"/);
  // No jurisdiction chosen: no hidden jurisdiction, and "All" is pressed.
  const all = renderToStaticMarkup(
    createElement(available.HomeAreaFilter, {
      areas: AREAS,
      jurisdictionId: null,
      selected: null,
    }),
  );
  assert.doesNotMatch(all, /name="jurisdiction"/);
  assert.equal(
    attribute(attributesOf(all, "button")[0], "aria-pressed"),
    "true",
  );
  // No form in the page itself (the page's own pins forbid one there).
  assert.doesNotMatch(codeOf(read("app/(public)/page.tsx")), /<form\b/);
});

test("HI-2. the carousel holds no timer, storage, network call, inline style or scroll behaviour of its own, and its first label is deterministic", () => {
  const source = read("src/presentation/home-available.tsx");
  assert.match(source, /^"use client";\n/);
  assert.doesNotMatch(
    codeOf(source),
    /\bstyle=|localStorage|sessionStorage|\bfetch\(|setTimeout|setInterval|behavior:/,
  );
  assert.equal(
    available.carouselLabel(0, 3, 5, false),
    "1–3 of 5 available now",
  );
  assert.equal(
    available.carouselLabel(0, 3, 20, true),
    "1–3 of 20+ available now",
  );
  assert.equal(
    available.carouselLabel(4, 3, 5, false),
    "5–5 of 5 available now",
  );
  assert.equal(
    available.carouselLabel(0, 3, 2, false),
    "1–2 of 2 available now",
  );
  assert.equal(available.carouselLabel(0, 1, 0, false), "");
  const html = renderToStaticMarkup(
    createElement(
      available.HomeCarousel,
      { count: 5, more: false, filter: null },
      createElement("div", null, "a"),
    ),
  );
  assert.match(html, /1–3 of 5 available now/);
  assert.match(html, /aria-live="polite"/);
  assert.match(
    html,
    /<div class="car l-mt20" id="home-car" role="region" aria-roledescription="carousel" aria-label="Attorneys available now" tabindex="0">/,
  );
  const buttons = attributesOf(html, "button");
  assert.deepEqual(
    buttons.map((b) => [
      attribute(b, "class"),
      attribute(b, "aria-controls"),
      attribute(b, "aria-label"),
      attribute(b, "aria-disabled"),
    ]),
    [
      ["car-btn", "home-car", "Previous attorneys", "true"],
      ["car-btn", "home-car", "Next attorneys", "false"],
    ],
  );
});

test("HI-3. the explorer's keys move the selection and wrap at both ends", () => {
  const { nextTabIndex } = issues;
  for (const key of ["ArrowDown", "ArrowRight"]) {
    assert.equal(nextTabIndex(0, key, 3), 1);
    assert.equal(nextTabIndex(2, key, 3), 0);
  }
  for (const key of ["ArrowUp", "ArrowLeft"]) {
    assert.equal(nextTabIndex(1, key, 3), 0);
    assert.equal(nextTabIndex(0, key, 3), 2);
  }
  assert.equal(nextTabIndex(2, "Home", 3), 0);
  assert.equal(nextTabIndex(0, "End", 3), 2);
  assert.equal(nextTabIndex(1, "Enter", 3), null);
  assert.equal(nextTabIndex(0, "ArrowDown", 0), null);
});

test("HI-4. the explorer is ARIA tabs over the catalogue with first-party links only, keeps the appearance ids, and shows examples only when configured", () => {
  const areas = [
    {
      id: id(701),
      name: "Synthetic family",
      summary: "Synthetic summary",
      examples: ["Synthetic example one", "Synthetic example two"],
      directoryHref: `/find-an-attorney?jurisdiction=${J}&practice_area=${id(701)}`,
    },
    {
      id: id(702),
      name: "Synthetic housing",
      summary: null,
      examples: [],
      directoryHref: `/find-an-attorney?practice_area=${id(702)}`,
    },
  ];
  const html = renderToStaticMarkup(
    createElement(issues.LegalIssueExplorer, { areas }),
  );
  assert.match(
    html,
    /class="xtabs" data-rz="home\.issues\.grid" role="tablist" aria-label="Legal issues" aria-orientation="vertical"/,
  );
  const tabs = attributesOf(html, "button");
  assert.deepEqual(
    tabs.map((t) => [
      attribute(t, "role"),
      attribute(t, "id"),
      attribute(t, "aria-controls"),
      attribute(t, "aria-selected"),
      attribute(t, "tabindex"),
      attribute(t, "class"),
    ]),
    [
      ["tab", "issue-tab-0", "issue-panel", "true", "0", "xtab on"],
      ["tab", "issue-tab-1", "issue-panel", "false", "-1", "xtab"],
    ],
  );
  assert.equal(html.match(/data-rz="home\.issues\.tile"/g).length, 2);
  assert.match(
    html,
    /role="tabpanel" id="issue-panel" aria-labelledby="issue-tab-0"/,
  );
  assert.match(html, /Situations people often start with/);
  assert.match(html, /“Synthetic example one”/);
  assert.match(html, /See Synthetic family attorneys/);
  assert.match(html, /Synthetic summary/);
  for (const href of [...html.matchAll(/\shref="([^"]+)"/g)].map((m) => m[1])) {
    assert.match(href, /^\/(?:find-an-attorney\?|client\/intakes$)/, href);
  }
  // Without configured examples the panel has no examples grid.
  const plain = renderToStaticMarkup(
    createElement(issues.LegalIssueExplorer, { areas: [areas[1]] }),
  );
  assert.doesNotMatch(plain, /Situations people often start with|class="sit"/);
  assert.match(plain, /Examples only — choosing an area isn’t legal advice/);
  assert.equal(
    renderToStaticMarkup(
      createElement(issues.LegalIssueExplorer, { areas: [] }),
    ),
    "",
  );
  assert.doesNotMatch(
    codeOf(read("src/presentation/home-issues.tsx")),
    /\bstyle=|localStorage|sessionStorage|\bfetch\(|setTimeout|setInterval/,
  );
});

test("HI-5. the home page reads the area into the directory query, shows the design's empty states, and links open times to the scheduled filter", () => {
  const page = codeOf(read("app/(public)/page.tsx"));
  assert.match(
    page,
    /discoveryQueryOf\(\{\n\s+jurisdiction,\n\s+practice_area: practiceArea,\n\s+availability: "instant",\n\s+\}\)/,
  );
  assert.match(
    page,
    /practice_area: practiceArea,\n\s+availability: "instant",\n\s+\}\),\n\s+\);\n\s+\}\n\s+return first;/,
  );
  assert.match(page, /"No one is available to talk right now"/);
  // DEV-001 hosted E2E r116 O-b: the area's own name, never lower-cased.
  assert.match(page, /`No \$\{area\.name\} attorneys are available right now`/);
  assert.doesNotMatch(page, /area\.name\.toLowerCase\(\)/);
  assert.match(page, /ready === null \|\| ready\.prompt === "invalid"/);
  assert.match(page, /"availability=scheduled"/);
  assert.match(page, /href=\{openTimesHref\(jurisdictionId, null\)\}/);
  assert.match(
    page,
    /href=\{openTimesHref\(jurisdictionId, area\?\.id \?\? null\)\}/,
  );
  // Each card is one slide of the carousel; its links carry the list the
  // client saw (the instant filter for the chosen area) with the path.
  assert.match(
    page,
    /role="group"\n\s+aria-roledescription="slide"\n\s+aria-label=\{`\$\{index \+ 1\} of \$\{entries\.length\}`\}/,
  );
  assert.match(
    page,
    /practiceAreaId: area\?\.id \?\? null,\n\s+availability: "instant" as const,/,
  );
});

test("HI-6. the finder's wording follows the visitor's progress", () => {
  const { finderLabel } = finder;
  assert.equal(finderLabel(false, false, false), "Find attorneys");
  assert.equal(finderLabel(true, false, false), "Continue");
  assert.equal(finderLabel(true, true, false), "Show attorneys");
  assert.equal(finderLabel(true, true, true), "Finding attorneys…");
  assert.equal(finderLabel(false, false, true), "Find attorneys");
  const source = codeOf(read("app/home-finder.tsx"));
  assert.doesNotMatch(
    source,
    /\bstyle=|localStorage|sessionStorage|\bfetch\(|setTimeout|setInterval/,
  );
});
