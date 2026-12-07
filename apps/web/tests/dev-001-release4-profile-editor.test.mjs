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
  // DEV-001 release 6 (pass 18a) re-pin, equally strict: the editor is the
  // profile studio (About you and the Public profile).
  const forms = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(
    forms.includes(
      'import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";',
    ),
  );
  assert.ok(
    forms.includes(
      'import { AttorneyProfile } from "../../../src/presentation/attorney-profile.tsx";',
    ),
  );
  for (const directoryPage of [
    "app/(public)/find-an-attorney/page.tsx",
    "src/presentation/attorney-card.tsx",
  ]) {
    assert.ok(read(directoryPage).length > 0, directoryPage);
  }
  assert.match(
    read("app/(public)/find-an-attorney/page.tsx"),
    /from "\.\.\/\.\.\/\.\.\/src\/presentation\/attorney-card\.tsx"/,
  );
  // The form's own values, live.
  for (const start of [
    "useState(displayName)",
    "useState(savedHeadline)",
    "useState(savedBio)",
  ]) {
    assert.ok(forms.includes(start), start);
  }
  for (const change of [
    "onChange={(event) => setName(event.currentTarget.value)}",
    "onChange={(event) => setHeadline(event.currentTarget.value)}",
    "onChange={(event) => setBio(event.currentTarget.value)}",
  ]) {
    assert.ok(forms.includes(change), change);
  }
  // The same fields, to the same action: the name only where it is the
  // attorney's to change here; years in practice never from the studio.
  assert.ok(
    forms.includes(
      "const result = await saveDetails(INITIAL_PROFESSIONAL_STATE, form);",
    ),
  );
  assert.ok(
    forms.includes(
      'if (nameEditable) {\n          form.set("display_name", name);',
    ),
  );
  assert.ok(forms.includes('form.set("headline", headline);'));
  assert.ok(forms.includes('form.set("bio", bio);'));
  assert.doesNotMatch(forms, /years_experience/);
  // The card: the values being typed, the page's facts, no booking link.
  assert.ok(forms.includes("displayName: shownName,"));
  assert.ok(forms.includes("headline: trimmed(headline),"));
  assert.ok(forms.includes("yearsExperience: years,"));
  assert.ok(forms.includes("interactive={false}"));
  assert.doesNotMatch(forms, /talkNowHref|scheduleHref|selectionPath/);
  assert.doesNotMatch(
    forms,
    /style=\{|dangerouslySetInnerHTML|<img\b|createObjectURL|data:image/,
  );
  // No internal address and no fake browser bar.
  assert.doesNotMatch(forms, /w-purl|rosuno\.com\/attorneys/);
});

test("R4-PE2. the preview's other facts come only from the page's public reads: the public profile read where the profile is listed (else approved practice areas only, no availability and no offers) and the published photo only (never one waiting for review); both the application's About you step and the Public profile use the editor", () => {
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
  // DEV-001 release 6 (pass 18a) re-pin: the Public profile hands the studio
  // the listed preview; the application's About you section (back in the
  // application) none, with the areas being applied for. The attorney's own
  // photo waiting for review is shown to the attorney alone (the photo
  // route answers the owner's private copy), as the photo panel did.
  const page = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(
    page.includes("facts={previewFactsOf(view, areas, photo, preview)}"),
  );
  assert.ok(page.includes("...previewFactsOf(view, areas, photo, null),"));
  assert.equal(page.match(/<ProfileStudio\b/g).length, 2);
  assert.equal(page.match(/<ProfileEditor\b/g), null);
  const studio = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(
    studio.includes("const ownPhoto = ready?.photo?.path ?? facts.photoUrl;"),
  );
  for (const source of [page, studio]) {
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
