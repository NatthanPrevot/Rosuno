// DEV-001 visual reconciliation: the design's illustrative images (the
// owner's direction of 2026-11-29).
//
// Source and render contracts over the real files: every referenced image is
// a self-hosted file that exists, and every self-hosted image is referenced;
// only the illustration surfaces render images, each with a descriptive alt
// or an empty one for a decorative copy, never the word "placeholder"; no
// component bound to a marketplace participant (attorney cards, profiles,
// consultation parties, rooms, workspaces) shows one; no illustration
// carries the design's sample names, a rating, a review count or a price;
// the hero image is the default stylesheet background that a published
// studio image still replaces, and nothing published still compiles to the
// empty stylesheet; the example calendar is the design's example, drawn for
// the current month. Illustration modules are transpiled with the installed
// TypeScript compiler into a temporary directory outside the repository and
// rendered with the installed React server renderer.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { compileAppearanceCss } from "../src/presentation/appearance/compiler.ts";
import {
  APPEARANCE_REGISTRY,
  validateWithRegistry,
} from "../src/presentation/appearance/registry.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const sources = [...filesIn("app/"), ...filesIn("src/")].filter((file) =>
  /\.(?:tsx?|css)$/.test(file),
);

const IMAGES = [
  "/images/illustrations/attorney-video-call.jpg",
  "/images/illustrations/client-video-self-view.jpg",
  "/images/illustrations/home-hero-video-consultation.jpg",
  "/images/illustrations/portrait-1.jpg",
  "/images/illustrations/portrait-2.jpg",
  "/images/illustrations/portrait-3.jpg",
  "/images/illustrations/portrait-4.jpg",
];

// The design's sample attorneys (build_p8 Main.dc.html and Home.dc.html):
// none of their names may reach the product.
const SAMPLE_NAMES = [
  "Maya Ellison",
  "Daniel Reyes",
  "Priya Natarajan",
  "Jordan Hale",
  "Grace Liu",
  "Elena Marsh",
  "Marcus Bell",
  "Thomas Whitfield",
  "Samuel Okafor",
  "Ruth Calder",
];

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-visual-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
// DEV-001 release 6 (pass 17a): the first-party link, linked as written.
const appLink = writeAppLink(directory);

function transpiled(path) {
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
      if (specifier === "./site-chrome.tsx") {
        return `${keyword}"${pathToFileURL(join(directory, "site-chrome.mjs")).href}"`;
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

const chrome = await transpiled("src/presentation/site-chrome.tsx");
writeFileSync(
  join(directory, "site-chrome.mjs"),
  readFileSync(join(directory, "src_presentation_site-chrome.tsx.mjs")),
);
const illustrations = await transpiled("src/presentation/illustrations.tsx");
const publicSite = await transpiled("src/presentation/public-site.tsx");
assert.ok(chrome.SitePage);

const imagesOf = (html) =>
  [...html.matchAll(/<img\b([^>]*)>/g)].map((m) => {
    const attribute = (name) =>
      new RegExp(`\\s${name}="([^"]*)"`).exec(m[1])?.[1] ?? null;
    return {
      src: attribute("src"),
      alt: attribute("alt"),
      width: attribute("width"),
      height: attribute("height"),
      loading: attribute("loading"),
    };
  });

test("VI-1 every referenced image is a self-hosted file that exists, and every self-hosted image is referenced", () => {
  const referenced = new Set();
  for (const file of sources) {
    for (const [target] of codeOf(read(file)).matchAll(
      /\/images\/[a-z0-9./-]+/g,
    )) {
      referenced.add(target);
      assert.ok(
        existsSync(new URL(`public${target}`, appRoot)),
        `${file}: ${target}`,
      );
    }
  }
  assert.deepEqual([...referenced].sort(), IMAGES);
  assert.deepEqual(
    filesIn("public/images/").map((file) => file.slice("public".length)),
    IMAGES,
  );
});

test("VI-2 only the illustration surfaces and the studio's own library render images", () => {
  assert.deepEqual(
    sources.filter((file) => /<img\b/.test(codeOf(read(file)))),
    [
      "app/staff/appearance/assets.tsx",
      "app/staff/appearance/inspector.tsx",
      // DEV-001 pass 5 (Feature 4): the attorney's own consented profile
      // photo, only from the same-origin photo route (pinned below).
      "src/presentation/attorney-portrait.tsx",
      // DEV-001 release 5 (pass 16b): a document's inline preview, only a
      // PNG, JPEG or WebP image with a same-origin address (pinned below);
      // everything else is a tile, and nothing is ever framed.
      "src/presentation/document-tile.tsx",
      "src/presentation/illustrations.tsx",
      "src/presentation/public-site.tsx",
    ],
  );
  {
    const tile = codeOf(read("src/presentation/document-tile.tsx"));
    assert.equal(tile.match(/<img\b/g).length, 1);
    assert.ok(tile.includes('{preview === "image" ? ('));
    assert.ok(tile.includes("src={sameOriginSrc as string}"));
    assert.doesNotMatch(tile, /<iframe|<object|<embed|srcDoc|style=\{/);
  }
  // DEV-001 pass 5 (Feature 4): the portrait's one image takes its source
  // only from an address of the photo route itself.
  {
    const portrait = codeOf(read("src/presentation/attorney-portrait.tsx"));
    assert.equal(portrait.match(/<img\b/g).length, 1);
    assert.ok(portrait.includes("src={photoUrl}"));
    assert.ok(
      portrait.includes("photoUrl !== null && PHOTO_PATH.test(photoUrl) ? ("),
    );
    assert.match(
      portrait,
      /const PHOTO_PATH =\n {2}\/\^\\\/attorneys\\\/\[0-9a-f\]\{8\}/,
    );
  }
  // The images are used by Home (the module), the For attorneys page (the
  // public frame) and the hero's stylesheet background, nowhere else.
  for (const file of sources) {
    const code = codeOf(read(file));
    if (/\/images\/illustrations\//.test(code)) {
      assert.ok(
        [
          "app/styles/product.css",
          "src/presentation/illustrations.tsx",
          "src/presentation/public-site.tsx",
        ].includes(file),
        file,
      );
    }
    if (/presentation\/illustrations\.tsx"/.test(code)) {
      assert.equal(file, "app/(public)/page.tsx", file);
    }
  }
});

test("VI-3 no component bound to a marketplace participant shows an image, and no sample name, rating, review count or price reaches the product", () => {
  for (const file of [
    "src/presentation/attorney-card.tsx",
    "app/(public)/attorneys/[attorney]/page.tsx",
    "app/(public)/find-an-attorney/page.tsx",
    "app/(public)/find-an-attorney/select/page.tsx",
    "src/presentation/room-shell.tsx",
    "src/presentation/client-account.tsx",
    "src/presentation/attorney-workspace.tsx",
    "src/presentation/staff-workspace.tsx",
    ...filesIn("app/client/"),
    ...filesIn("app/attorney/"),
  ].filter((f) => /\.tsx?$/.test(f))) {
    const code = codeOf(read(file));
    assert.doesNotMatch(code, /<img\b|\/images\/|illustrations/, file);
  }
  for (const file of sources) {
    for (const name of SAMPLE_NAMES) {
      assert.equal(read(file).includes(name), false, `${file}: ${name}`);
    }
  }
  for (const file of [
    "src/presentation/illustrations.tsx",
    "src/presentation/public-site.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /\$\s?\d|\b\d(?:\.\d)?\s*(?:★|stars?)\b|\d+\s*reviews?\b|review count|\brating|years[’'] experience|licen[cs]ed|verified|independent/i,
      file,
    );
  }
});

test("VI-4 every illustration image has its size, loads lazily, and has a descriptive alt or an empty one, never a placeholder", () => {
  const calendar = illustrations.exampleCalendar(
    new Date("2026-11-05T18:15:00Z"),
  );
  const html = renderToStaticMarkup(
    [
      illustrations.TalkNowIllustration({}),
      illustrations.ScheduleIllustration({ calendar }),
      ...[1, 2, 3, 4].map((step) => illustrations.StepIllustration({ step })),
    ].map((node, index) => ({ ...node, key: String(index) })),
  );
  // DEV-001 release 6 (pass 17b2) re-pin: the For attorneys page draws its
  // approved copy (decision register row 37), whose "Meet in the browser"
  // and "Your profile, previewed" tiles hold the two illustrations, each
  // drawn on its own.
  const forAttorneys = renderToStaticMarkup(
    [publicSite.RoomIllustration({}), publicSite.ProfileIllustration({})].map(
      (node, index) => ({ ...node, key: String(index) }),
    ),
  );
  const images = [...imagesOf(html), ...imagesOf(forAttorneys)];
  assert.equal(images.length, 11);
  for (const image of images) {
    assert.ok(IMAGES.includes(image.src), image.src);
    assert.notEqual(image.alt, null, image.src);
    assert.doesNotMatch(image.alt, /placeholder|image of|picture of/i);
    assert.match(image.width, /^\d+$/, image.src);
    assert.match(image.height, /^\d+$/, image.src);
    assert.equal(image.loading, "lazy", image.src);
  }
  // Exactly the two meaningful pictures are described; every other copy is
  // decorative.
  assert.deepEqual(
    images.map((image) => image.alt).filter((alt) => alt !== ""),
    [
      "An attorney on a video consultation",
      "A client on a video consultation in the browser",
    ],
  );
  for (const markup of [html, forAttorneys]) {
    assert.doesNotMatch(markup, /\sstyle=|<style\b|<script\b/);
  }
  // The For attorneys illustrations add no text and no link to the page:
  // pictures only (DEV-001 release 6, pass 17b2 re-pin: each on its own).
  const text = (markup) =>
    markup
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  assert.equal(text(forAttorneys), "");
  assert.deepEqual([...forAttorneys.matchAll(/href="([^"]*)"/g)], []);
  // The fail-closed content pages carry no illustration.
  assert.equal(
    imagesOf(
      renderToStaticMarkup(
        publicSite.PublicContentPage({
          title: "Terms",
          statement: "Terms information is not yet available.",
        }),
      ),
    ).length,
    0,
  );
});

test("VI-5 the hero image is the default background that a published studio image replaces; nothing published compiles to nothing", () => {
  const product = codeOf(read("app/styles/product.css"));
  // The default: the figure's background (specificity 0,2,1, !important) over
  // the design's layout class (0,2,0, !important, the paper colour).
  assert.match(
    product,
    // DEV-001 release 6 (pass 17a) re-pin: the same file, referenced by its
    // path relative to the stylesheet (the build emits it, content-hashed).
    /\.rz figure\.rz-hero-figure \{\n {2}margin: 0;\n {2}background: url\("\.\.\/\.\.\/public\/images\/illustrations\/home-hero-video-consultation\.jpg"\)\n {4}center \/ cover no-repeat var\(--paper-2\) !important;\n\}/,
  );
  assert.match(
    codeOf(read("app/styles/layout.css")),
    /\.rz \.l-posrelative-h580-rcalcr-1_6-ovhidd-b518bf,\n\.rzw \.l-posrelative-h580-rcalcr-1_6-ovhidd-b518bf \{[^}]*background: var\(--paper-2\) !important;/,
  );
  // A studio hero image compiles to an instance rule (0,3,0, !important),
  // which outranks the default.
  const sha = "a".repeat(64);
  const configured = validateWithRegistry(
    {
      schema: 1,
      components: {
        "home.hero.figure": {
          background: {
            type: "image",
            asset: { sha256: sha, format: "jpeg" },
            fit: "cover",
            position: "center",
          },
        },
      },
      assets: [{ sha256: sha, format: "jpeg" }],
    },
    "draft",
  );
  assert.equal(configured.ok, true, JSON.stringify(configured.issues ?? []));
  const css = compileAppearanceCss(configured.value, APPEARANCE_REGISTRY);
  assert.match(
    css,
    new RegExp(
      `:root \\[data-rz="home\\.hero\\.figure"\\]\\[data-rz\\] \\{\\n {2}background: url\\("/appearance/assets/${sha}\\.jpg"\\) center / cover no-repeat !important;\\n\\}`,
    ),
  );
  const specificity = (text) => {
    const selector = text.replace(/"[^"]*"/g, '""');
    return [
      (selector.match(/\.[a-z]|\[|:root/g) ?? []).length,
      (selector.match(/(?:^|\s)[a-z]+(?=[.[\s]|$)/g) ?? []).length,
    ];
  };
  const [studioClasses] = specificity(
    ':root [data-rz="home.hero.figure"][data-rz]',
  );
  const [defaultClasses, defaultTypes] = specificity(
    ".rz figure.rz-hero-figure",
  );
  const [layoutClasses, layoutTypes] = specificity(
    ".rz .l-posrelative-h580-rcalcr-1_6-ovhidd-b518bf",
  );
  assert.deepEqual([studioClasses, defaultClasses, layoutClasses], [3, 2, 2]);
  assert.deepEqual([defaultTypes, layoutTypes], [1, 0]);
  // Nothing published: the published stylesheet is empty, so the page shows
  // exactly the design's defaults (the image included).
  const empty = validateWithRegistry({ schema: 1 }, "publish");
  assert.equal(empty.ok, true);
  assert.equal(compileAppearanceCss(empty.value, APPEARANCE_REGISTRY), "");
  // The designed image's description is rendered only while it is the image
  // shown.
  const page = codeOf(read("app/(public)/page.tsx"));
  assert.match(
    page,
    /return appearance\?\.components\?\.\["home\.hero\.figure"\]\?\.background !== undefined;/,
  );
  assert.equal(
    page.split(
      "{heroImageReplaced(appearance) ? null : <HeroImageDescription />}",
    ).length,
    2,
  );
  const description = renderToStaticMarkup(
    illustrations.HeroImageDescription(),
  );
  assert.equal(
    description,
    '<span class="rz-hero-figure__image" role="img" aria-label="A client in a video consultation from home"></span>',
  );
});

test("VI-6 the example calendar is the design's example (open Tuesdays and Thursdays from next week, at most five), drawn for the current month or the next", () => {
  const november = illustrations.exampleCalendar(
    new Date("2026-11-05T18:15:00Z"),
  );
  assert.equal(november.monthLabel, "November 2026");
  assert.equal(november.lead, 0);
  assert.equal(november.days.length, 30);
  assert.deepEqual(
    november.days.filter((day) => day.open).map((day) => day.day),
    [10, 12, 17, 19, 24],
  );
  assert.deepEqual(
    november.days.filter((day) => day.today).map((day) => day.day),
    [5],
  );
  assert.deepEqual(
    november.days.filter((day) => day.selected).map((day) => day.day),
    [10],
  );
  assert.equal(november.selectedLabel, "Tuesday, Nov 10");
  // Fewer than three open days left: the next month, without a today mark.
  const december = illustrations.exampleCalendar(
    new Date("2026-11-29T12:00:00Z"),
  );
  assert.equal(december.monthLabel, "December 2026");
  assert.equal(december.lead, 2);
  assert.equal(december.days.length, 31);
  assert.deepEqual(
    december.days.filter((day) => day.open).map((day) => day.day),
    [1, 3, 8, 10, 15],
  );
  assert.equal(
    december.days.some((day) => day.today),
    false,
  );
  assert.equal(december.selectedLabel, "Tuesday, Dec 1");
  const january = illustrations.exampleCalendar(
    new Date("2026-12-30T12:00:00Z"),
  );
  assert.equal(january.monthLabel, "January 2027");
  // The composite is labelled once as an example and starts nothing.
  const html = renderToStaticMarkup(
    illustrations.ScheduleIllustration({ calendar: november }),
  );
  assert.match(
    html,
    /role="img" aria-label="An example of an attorney’s calendar: open times on Tuesday, Nov 10\."/,
  );
  assert.match(html, /<span class="tag sample">Example<\/span>/);
  assert.doesNotMatch(html, /<button\b|<a\b|<form\b|<input\b/);
});
