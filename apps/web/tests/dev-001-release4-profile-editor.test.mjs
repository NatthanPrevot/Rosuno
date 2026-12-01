// DEV-001 release 4 (Attorney.dc.html, the Public profile editor): the
// attorney's profile details are an interactive editor holding the form's
// own values, beside a live preview of the real public directory card (the
// same AttorneyCard the directory renders) and of the profile page. Saving
// posts the same fields to the existing save action; the preview takes every
// other value from the public reads' own facts and the published photo only.
// CSP holds: no inline style and no raw markup.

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

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-editor-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();

// A presentation module transpiled as written, its .tsx imports likewise and
// its .ts imports as the real files.
async function load(path) {
  if (loaded.has(path)) {
    return loaded.get(path);
  }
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
  const imports = [];
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      const target = new URL(specifier, new URL(path, appRoot));
      if (
        target.href === new URL("src/presentation/app-link.tsx", appRoot).href
      ) {
        return `${keyword}"${appLink}"`;
      }
      if (specifier.endsWith(".tsx")) {
        const relative = target.pathname.slice(appRoot.pathname.length);
        imports.push(relative);
        return `${keyword}"${pathToFileURL(join(directory, `${relative.replace(/[/[\]]/g, "_")}.mjs`)).href}"`;
      }
      return `${keyword}"${target.href}"`;
    },
  );
  for (const dependency of imports) {
    await load(dependency);
  }
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  const module = await import(pathToFileURL(join(directory, name)).href);
  loaded.set(path, module);
  return module;
}

const ATTORNEY = "00000000-0000-4000-8000-000000000010";

test("R4-PE1. the editor holds the form's own values and posts the same fields to the existing save action; the preview is the real directory card (the module the directory renders) and the profile page, updated from those values, with no booking link", () => {
  const forms = codeOf(read("app/attorney/professional/forms.tsx"));
  // DEV-001 release 5 (pass 16b) re-pin: the card's details type moved with
  // the preview facts (src/presentation/preview-facts.ts).
  assert.ok(
    forms.includes(
      'import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";',
    ),
  );
  for (const directoryPage of [
    "app/(public)/find-an-attorney/page.tsx",
    "src/presentation/attorney-card.tsx",
  ]) {
    assert.ok(read(directoryPage).length > 0, directoryPage);
  }
  // DEV-001 release 6 (pass 17b2) re-pin: the directory moved into the
  // app/(public) route group (its address unchanged), one directory deeper.
  assert.match(
    read("app/(public)/find-an-attorney/page.tsx"),
    /from "\.\.\/\.\.\/\.\.\/src\/presentation\/attorney-card\.tsx"/,
  );
  // The form's own values, live.
  for (const field of ["displayName", "headline", "bio", "years"]) {
    assert.ok(forms.includes(`useState(props.`), field);
  }
  assert.ok(
    forms.includes(
      "onChange={(event) => setDisplayName(event.currentTarget.value)}",
    ),
  );
  assert.ok(
    forms.includes(
      "onChange={(event) => setHeadline(event.currentTarget.value)}",
    ),
  );
  assert.ok(
    forms.includes("onChange={(event) => setBio(event.currentTarget.value)}"),
  );
  // The same fields, to the same action.
  assert.ok(
    forms.includes(
      "const [state, formAction, pending] = useForm(saveDetails);",
    ),
  );
  for (const name of [
    'name="display_name"',
    'name="headline"',
    'name="bio"',
    'name="years_experience"',
  ]) {
    assert.ok(forms.includes(name), name);
  }
  assert.doesNotMatch(forms, /export function DetailsForm\b/);
  // The card: the values being typed, the page's facts, no booking link.
  assert.ok(forms.includes("displayName: name,"));
  assert.ok(forms.includes("headline: trimmed(headline),"));
  assert.ok(forms.includes("yearsExperience: yearsShown,"));
  // DEV-001 release 6 (pass 17b) re-pin: no booking link: the shared card
  // is inert in the preview.
  assert.ok(forms.includes("interactive={false}"));
  assert.doesNotMatch(forms, /talkNowHref|scheduleHref|selectionPath/);
  assert.doesNotMatch(forms, /style=\{|dangerouslySetInnerHTML/);
});

test("R4-PE2. the preview's other facts come only from the page's public reads: the public profile read where the profile is listed (else approved practice areas only, no availability and no offers) and the published photo only (never one waiting for review); both the application's About you step and the Public profile use the editor", () => {
  // DEV-001 release 5 (pass 16b) re-pin: the facts are built in the shared
  // module (src/presentation/preview-facts.ts); the Public profile hands it
  // the listed preview, and the applicant workspace's "Prepare your
  // profile" (which replaced the application's About you step) none.
  const facts = codeOf(read("src/presentation/preview-facts.ts"));
  assert.ok(
    facts.includes(
      'photo.status === "ready" && photo.photo?.state === "published"',
    ),
  );
  assert.ok(facts.includes('.filter((m) => m.status === "authorised")'));
  assert.ok(
    facts.includes("availableNow: listed?.view.profile.availableNow ?? false,"),
  );
  assert.ok(
    facts.includes(
      "listed !== null && listed.view.profile.windows.length > 0,",
    ),
  );
  assert.ok(facts.includes("photoUrl: listed?.photoUrl ?? published,"));
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  const workspace = codeOf(read("app/attorney/application/page.tsx"));
  assert.ok(
    workspace.includes(
      'facts={previewFactsOf(\n            ready,\n            areas,\n            photo ?? { status: "unavailable" },\n            null,\n          )}',
    ),
  );
  assert.ok(
    page.includes("facts={previewFactsOf(view, areas, photo, preview)}"),
  );
  assert.equal(page.match(/<ProfileEditor\b/g).length, 1);
  assert.equal(workspace.match(/<ProfileEditor\b/g).length, 1);
  for (const source of [page, workspace]) {
    assert.doesNotMatch(source, /<DetailsForm\b/);
    assert.doesNotMatch(source, /style=\{|dangerouslySetInnerHTML/);
  }
});

test("R4-PE3. the profile page preview shows exactly the values it is given (name, headline, biography, years, jurisdiction, approved areas, availability, public offers), the photo only through the photo route, initials otherwise, and a booking box that is never a control", async () => {
  // DEV-001 release 4 (pass 15c; the owner's directive): the preview is the
  // public profile page's own component (src/presentation/attorney-profile
  // .tsx), drawn without a booking panel of its own: nothing in it is a link
  // or a control.
  const profile = await load("src/presentation/attorney-profile.tsx");
  const content = {
    name: "Synthetic Attorney",
    headline: "Synthetic headline",
    bio: "Synthetic biography",
    yearsExperience: 7,
    practiceAreas: ["Synthetic Alpha", "Synthetic Beta"],
    areaDetails: [],
    licensedIn: ["Synthetic One"],
    availableNow: false,
    nextOpening: null,
    offers: [
      {
        modality: "synthetic_video",
        durationMinutes: 30,
        listedPriceMinor: 5000,
        currency: "USD",
      },
    ],
    photoUrl: null,
    reviews: null,
  };
  const render = (values) =>
    renderToStaticMarkup(
      createElement(profile.AttorneyProfile, {
        titleId: "synthetic-preview-title",
        title: createElement(
          "h3",
          { id: "synthetic-preview-title" },
          values.name,
        ),
        content: values,
        booking: null,
      }),
    );
  const html = render(content);
  for (const text of [
    "Synthetic Attorney",
    "Synthetic headline",
    "Synthetic biography",
    "7 years in practice",
    "Licensed in Synthetic One",
    ">Synthetic Alpha<",
    ">Synthetic Beta<",
    "30 min",
    "Preview only",
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(html.includes('class="rz-portrait__initials"'));
  assert.doesNotMatch(html, /<a\b|<form\b|<button\b|style=/);
  const bare = render({
    ...content,
    headline: null,
    bio: null,
    yearsExperience: null,
    practiceAreas: [],
    // An address outside the photo route is never used.
    photoUrl: "https://elsewhere.example/photo.png",
    offers: [],
  });
  assert.doesNotMatch(bare, /<img\b|elsewhere/);
  assert.ok(bare.includes("Your biography appears here once you add it."));
  assert.ok(
    bare.includes("Consultation options appear here once you set them."),
  );
});
