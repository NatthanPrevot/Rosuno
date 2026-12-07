// DEV-001 pass 7 (PASS6-SPEC §1.3, the integrator's decision J-5): the
// practice areas' home page text. Staff holding the global catalogue grant
// edit each area's one-line summary and up to four example situations on the
// catalog page (staff_set_practice_area_presentation, at the version the
// page showed); the home page's legal-issue explorer shows what the public
// read answers (public_practice_area_presentations), strictly read: an
// unexpected answer is no copy at all, never part of one. Nothing is seeded:
// every summary and example here is synthetic test data.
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

import {
  AREA_PRESENTATION_COLUMNS,
  resolveAreaPresentations,
} from "../src/application/discovery.ts";
import {
  PRESENTATION_COLUMNS,
  PRESENTATION_OUTCOMES,
  resolveCatalog,
  setPracticeAreaPresentation,
} from "../src/application/staff-configuration.ts";
import { presentationAnswerOf } from "../src/infrastructure/staff/staff-configuration-adapter.ts";
import {
  addJurisdiction,
  addPracticeArea,
  addStaff,
  answer,
  configurationSources,
  createWorld,
  form,
  grant,
  stamp,
} from "./configuration-fixtures.mjs";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The explorer is a client component (TSX): transpiled to a temporary module
// as the home interaction tests do, with React as its only import.
const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-presentations-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
async function loadTsx(path) {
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
      if (specifier === "react/jsx-runtime" || specifier === "react") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (specifier === "./app-link.tsx") {
        return `${keyword}"${appLink}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  return import(pathToFileURL(join(directory, name)).href);
}

function setup() {
  const world = createWorld();
  const a = addJurisdiction(world, 1, "SYN_A");
  const admin = addStaff(world, 10, { name: "Synthetic Admin" });
  grant(world, admin.userId, "manage_jurisdiction_configuration");
  const scoped = addStaff(world, 11, { name: "Synthetic Scoped" });
  grant(world, scoped.userId, "manage_jurisdiction_configuration", {
    jurisdiction_id: a,
  });
  const area = addPracticeArea(world, 1);
  const other = addPracticeArea(world, 2);
  return { world, admin, scoped, area, other };
}
const sourcesOf = (s, who) => configurationSources(s.world, who.authId);

test("PP-1. the catalog reads each listed area's home page text under its row policy; an area without text is absent; an unreadable or unexpected answer leaves the catalog readable without the editor", async () => {
  const s = setup();
  s.world.practice_area_presentations.push({
    practice_area_id: s.area,
    summary: "Synthetic summary",
    examples: ["Synthetic one", "Synthetic two"],
    updated_at: stamp(s.world.now),
  });
  const view = await resolveCatalog(sourcesOf(s, s.admin));
  assert.equal(view.status, "ready");
  assert.deepEqual(view.presentations, {
    [s.area]: {
      summary: "Synthetic summary",
      examples: ["Synthetic one", "Synthetic two"],
      updatedAt: stamp(s.world.now),
    },
  });
  assert.ok(
    s.world.calls.includes("reads.practiceAreaPresentations:2"),
    s.world.calls.join(" "),
  );
  s.world.failures.add("reads.practiceAreaPresentations");
  const degraded = await resolveCatalog(sourcesOf(s, s.admin));
  assert.equal(degraded.status, "ready");
  assert.equal(degraded.areas.length, 2);
  assert.equal(degraded.presentations, null);
  const base = sourcesOf(s, s.admin);
  const good = {
    practice_area_id: s.area,
    summary: null,
    examples: [],
    updated_at: stamp(s.world.now),
  };
  const withRows = (rows) => ({
    ...base,
    reads: async () => ({
      ...(await base.reads()),
      practiceAreaPresentations: async () => ({ kind: "rows", rows }),
    }),
  });
  assert.deepEqual(
    Object.keys((await resolveCatalog(withRows([good]))).presentations),
    [s.area],
  );
  for (const rows of [
    [{ ...good, practice_area_id: ID(998) }],
    [{ ...good, extra: 1 }],
    [{ ...good, summary: " padded" }],
    [{ ...good, summary: "x".repeat(121) }],
    [{ ...good, examples: ["ab"] }],
    [{ ...good, examples: ["Aaa", "Aaa"] }],
    [{ ...good, examples: ["Aaa", "Bbb", "Ccc", "Ddd", "Eee"] }],
    [{ ...good, examples: "Aaa" }],
    [{ ...good, updated_at: "yesterday" }],
    [good, good],
  ]) {
    const view = await resolveCatalog(withRows(rows));
    assert.equal(view.status, "ready");
    assert.equal(view.presentations, null, JSON.stringify(rows));
  }
  assert.deepEqual(PRESENTATION_COLUMNS, [
    "practice_area_id",
    "summary",
    "examples",
    "updated_at",
  ]);
});

test("PP-2. a save sends the area, the version the page showed (none before the first save), the trimmed summary or null and the non-blank examples in order, only for a holder of the global catalogue grant; malformed fields are refused before anything is sent", async () => {
  const s = setup();
  const version = stamp(s.world.now);
  const fields = (overrides = {}) =>
    form({
      practice_area: s.area,
      expected_updated_at: "",
      summary: "  Synthetic summary ",
      example_1: "Synthetic one",
      example_2: "",
      example_3: " Synthetic three ",
      example_4: "",
      ...overrides,
    });
  s.world.answers.set("setPracticeAreaPresentation", answer("created", s.area));
  assert.deepEqual(
    await setPracticeAreaPresentation(sourcesOf(s, s.admin), fields()),
    { status: "recorded" },
  );
  assert.deepEqual(s.world.writes.at(-1), {
    name: "setPracticeAreaPresentation",
    args: [
      s.area,
      null,
      "Synthetic summary",
      ["Synthetic one", "Synthetic three"],
    ],
  });
  s.world.answers.set("setPracticeAreaPresentation", answer("applied"));
  assert.deepEqual(
    await setPracticeAreaPresentation(
      sourcesOf(s, s.admin),
      fields({
        expected_updated_at: version,
        summary: "",
        example_1: "",
        example_3: "",
      }),
    ),
    { status: "recorded" },
  );
  assert.deepEqual(s.world.writes.at(-1).args, [s.area, version, null, []]);
  const sent = s.world.writes.length;
  for (const [overrides, field] of [
    [{ summary: "x".repeat(121) }, "summary"],
    [{ example_2: "ab" }, "example_2"],
    [{ example_2: "Synthetic one" }, "example_2"],
    [{ example_4: "x".repeat(121) }, "example_4"],
    [{ example_1: "bell\u0007" }, "example_1"],
  ]) {
    const state = await setPracticeAreaPresentation(
      sourcesOf(s, s.admin),
      fields(overrides),
    );
    assert.equal(state.status, "invalid", JSON.stringify(overrides));
    assert.ok(state.fieldErrors[field]?.length > 0, field);
  }
  for (const overrides of [
    { practice_area: "not-an-id" },
    { expected_updated_at: "yesterday" },
  ]) {
    assert.deepEqual(
      await setPracticeAreaPresentation(
        sourcesOf(s, s.admin),
        fields(overrides),
      ),
      { status: "unavailable" },
    );
  }
  assert.equal(
    (await setPracticeAreaPresentation(sourcesOf(s, s.scoped), fields()))
      .status,
    "denied",
  );
  assert.equal(s.world.writes.length, sent);
  for (const [outcome, status] of [
    ["unchanged", "unchanged"],
    ["conflict", "refused"],
    ["not_found", "refused"],
    ["denied", "denied"],
  ]) {
    s.world.answers.set("setPracticeAreaPresentation", answer(outcome));
    assert.equal(
      (await setPracticeAreaPresentation(sourcesOf(s, s.admin), fields()))
        .status,
      status,
      outcome,
    );
  }
  assert.deepEqual(PRESENTATION_OUTCOMES, [
    "created",
    "applied",
    "unchanged",
    "invalid",
    "denied",
    "not_found",
    "conflict",
  ]);
});

test("PP-3. the adapter reads the staff function's one row strictly: a created answer carries the area's id, applied and unchanged none, and anything else is unknown", () => {
  const area = ID(5);
  const row = (outcome, updated_at) => ({
    data: [{ outcome, updated_at }],
    error: null,
    status: 200,
  });
  const T = "2026-11-29T10:00:00+00:00";
  assert.deepEqual(presentationAnswerOf(row("created", T), area), {
    kind: "answer",
    outcome: "created",
    value: area,
  });
  assert.deepEqual(presentationAnswerOf(row("applied", T), area), {
    kind: "answer",
    outcome: "applied",
    value: null,
  });
  for (const version of [T, null]) {
    assert.equal(
      presentationAnswerOf(row("unchanged", version), area).outcome,
      "unchanged",
    );
  }
  assert.equal(
    presentationAnswerOf(row("conflict", null), area).outcome,
    "conflict",
  );
  for (const result of [
    row("created", null),
    row("applied", "later"),
    row("conflict", T),
    row("published", T),
    { data: [{ outcome: "applied", updated_at: T, extra: 1 }], error: null },
    { data: [], error: null },
    { data: "applied", error: null },
  ]) {
    assert.deepEqual(
      presentationAnswerOf(result, area),
      { kind: "unreadable" },
      JSON.stringify(result),
    );
  }
});

const readsAnswering = (rows) => ({
  reads: async () => ({
    areaPresentations: async () => ({ kind: "rows", rows }),
  }),
});

test("PP-4. the public read is taken strictly: the active areas' copy by area; an unexpected column, value, duplicate or size is no copy at all; a missing read or a failure is none", async () => {
  const good = [
    {
      practice_area_id: ID(1),
      summary: "Rent and repairs",
      examples: ["My landlord kept my deposit"],
    },
    {
      practice_area_id: ID(2),
      summary: null,
      examples: ["A contract was broken", "A customer will not pay me"],
    },
  ];
  const map = await resolveAreaPresentations(readsAnswering(good));
  assert.deepEqual(
    [...map.entries()],
    [
      [
        ID(1),
        {
          summary: "Rent and repairs",
          examples: ["My landlord kept my deposit"],
        },
      ],
      [
        ID(2),
        {
          summary: null,
          examples: ["A contract was broken", "A customer will not pay me"],
        },
      ],
    ],
  );
  for (const rows of [
    [{ ...good[0], extra: 1 }],
    [{ ...good[0], practice_area_id: "x" }],
    [{ ...good[0], summary: "x".repeat(121) }],
    [{ ...good[0], examples: ["a\u0000b"] }],
    [{ ...good[0], examples: ["Aaa", "Aaa"] }],
    [{ ...good[0], examples: ["A", "B", "C", "D", "E"] }],
    [{ ...good[0], summary: null, examples: [] }],
    [good[0], good[0]],
    Array.from({ length: 201 }, (_, i) => ({
      ...good[0],
      practice_area_id: ID(1000 + i),
    })),
  ]) {
    assert.equal(
      (await resolveAreaPresentations(readsAnswering(rows))).size,
      0,
      JSON.stringify(rows).slice(0, 120),
    );
  }
  assert.equal(
    (await resolveAreaPresentations({ reads: async () => ({}) })).size,
    0,
  );
  assert.equal(
    (await resolveAreaPresentations({ reads: async () => null })).size,
    0,
  );
  assert.equal(
    (
      await resolveAreaPresentations({
        reads: async () => ({
          areaPresentations: async () => {
            throw new Error("synthetic");
          },
        }),
      })
    ).size,
    0,
  );
  assert.deepEqual(AREA_PRESENTATION_COLUMNS, [
    "practice_area_id",
    "summary",
    "examples",
  ]);
});

test("PP-5. the home explorer shows an area's summary under its name and its examples as situations linking to the directory for that area; an area without copy shows neither; the copy is never hard-coded", async () => {
  const { LegalIssueExplorer } = await loadTsx(
    "src/presentation/home-issues.tsx",
  );
  const html = renderToStaticMarkup(
    createElement(LegalIssueExplorer, {
      areas: [
        {
          id: ID(1),
          name: "Synthetic Housing",
          summary: "Rent and repairs",
          examples: [
            "My landlord kept my deposit",
            "Repairs are not being made",
          ],
          directoryHref: `/find-an-attorney?practice_area=${ID(1)}`,
        },
        {
          id: ID(2),
          name: "Synthetic Contracts",
          summary: null,
          examples: [],
          directoryHref: `/find-an-attorney?practice_area=${ID(2)}`,
        },
      ],
    }),
  );
  assert.ok(html.includes('<span class="xs subtle">Rent and repairs</span>'));
  assert.ok(html.includes("Situations people often start with"));
  assert.equal(html.match(/class="sit"/g).length, 2);
  assert.ok(
    html.includes(
      `<a class="sit" href="/find-an-attorney?practice_area=${ID(1)}"><span>“My landlord kept my deposit”</span>`,
    ),
  );
  // Only the first area has a summary (the disclaimer has its own class).
  assert.equal(html.match(/class="xs subtle">/g).length, 1);
  const page = codeOf(read("app/(public)/page.tsx"));
  assert.match(
    page,
    /const presentations = await resolveAreaPresentations\(DISCOVERY_SOURCES\);/,
  );
  assert.match(
    page,
    /summary: presentations\.get\(area\.id\)\?\.summary \?\? null,/,
  );
  assert.match(
    page,
    /examples: presentations\.get\(area\.id\)\?\.examples \?\? \[\],/,
  );
  const explorer = codeOf(read("src/presentation/home-issues.tsx"));
  assert.doesNotMatch(
    explorer,
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage/,
  );
});

test("PP-6. the catalog's home page text form posts only the area, the version, the summary and the four example fields to its one action, with no inline style; the page offers it per listed area beside the subcategories", () => {
  const forms = codeOf(read("app/staff/catalog/forms.tsx"));
  const start = forms.indexOf("export function PresentationForm(");
  assert.ok(start > 0);
  const form = forms.slice(start);
  assert.deepEqual(
    [...form.matchAll(/\bname=(?:"([^"]+)"|\{`([^`]+)`\})/g)].map(
      (m) => m[1] ?? m[2],
    ),
    ["practice_area", "expected_updated_at", "summary", "example_${n}"],
  );
  assert.match(form, /const EXAMPLE_FIELDS|EXAMPLE_FIELDS\.map/);
  assert.match(
    forms,
    /const EXAMPLE_FIELDS = Object\.freeze\(\[1, 2, 3, 4\] as const\);/,
  );
  assert.match(
    form,
    /useConfigurationAction\(\s*setPracticeAreaPresentationAction,\s*\)/,
  );
  assert.match(form, /maxLength=\{120\}/);
  // DEV-001 release 4 (pass 15a): the form sits in the selected area's
  // record panel (app/staff/marketplace.tsx), beside its subcategories.
  // DEV-001 release 6 (pass 18c) re-pin: the area's own page
  // (app/staff/catalogs.tsx), from the parts its page read // DEV-001
  const page = codeOf(read("app/staff/catalogs.tsx"));
  assert.match(page, /<Block title="Home page text">/);
  assert.match(
    page,
    /<PresentationForm[\s\S]*updatedAt=\{parts\.presentation\?\.updatedAt \?\? null\}/,
  );
  assert.match(page, /Home page text could not be shown right now\./);
  for (const source of [forms, page]) {
    assert.doesNotMatch(
      source.replace(/style="(?:datetime|day-time|date)"/g, ""),
      /\bstyle=|dangerouslySetInnerHTML/,
    );
  }
  const actions = codeOf(read("app/staff/actions.ts"));
  assert.match(
    actions.replace(/\s+/g, " "),
    /export async function setPracticeAreaPresentationAction\( _previous: ConfigurationActionState, formData: FormData, \): Promise<ConfigurationActionState> \{ return run\( "setPracticeAreaPresentation", setPracticeAreaPresentation, "catalog", formData, \); \}/,
  );
});
