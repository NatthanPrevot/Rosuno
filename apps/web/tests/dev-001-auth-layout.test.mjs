// DEV-001 pass 7 (PASS6-SPEC §4 rows 28, 29 and 31; the owner's UI/UX
// design, Auth.dc.html and Apply.dc.html): the design-system props the
// account cards need (a label's aside, the full-width button, the inline
// text link), the sign-in card's fixed copy per checked continuation, and
// the visitor-only site chrome of the attorney application page. CSP holds:
// no inline style anywhere; every class is a stylesheet class.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { SELECTION_PATH } from "../src/application/sign-in-continuation.ts";
import { signInEntryOf } from "../src/presentation/sign-in-entry.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-auth-layout-"));
after(() => rmSync(directory, { recursive: true, force: true }));
// DEV-001 release 6 (pass 17a): the link primitives render the first-party
// link.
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
      // DEV-001 release 6 (pass 17a): only the design system's own import.
      if (
        specifier === "./app-link.tsx" &&
        path === "src/presentation/design-system.tsx"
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

test("AL-1. a field's label aside sits beside its label in the design's row; without one the field is unchanged", async () => {
  const ds = await loadTsx("src/presentation/design-system.tsx");
  const plain = renderToStaticMarkup(
    createElement(ds.TextField, { id: "f", name: "f", label: "Password" }),
  );
  assert.ok(
    plain.startsWith('<div class="fld"><label for="f">Password</label><input'),
  );
  const aside = renderToStaticMarkup(
    createElement(ds.TextField, {
      id: "f",
      name: "f",
      label: "Password",
      labelAside: createElement(
        ds.TextLink,
        { href: "/forgot-password", size: "xs" },
        "Forgot password?",
      ),
    }),
  );
  assert.ok(
    aside.startsWith(
      '<div class="fld"><div class="row between"><label for="f">Password</label><a class="link xs" href="/forgot-password">Forgot password?</a></div><input',
    ),
    aside,
  );
  // The aside never becomes the input's description or an attribute.
  assert.equal(aside.includes("labelAside"), false);
  assert.doesNotMatch(aside + plain, /style=/);
});

test("AL-2. the full-width button adds only the stylesheet's block class; the inline text link is the design's link class; neither takes a class or style from the caller", async () => {
  const ds = await loadTsx("src/presentation/design-system.tsx");
  assert.equal(
    renderToStaticMarkup(
      createElement(
        ds.Button,
        { variant: "primary", type: "submit", block: true },
        "Sign in",
      ),
    ),
    '<button class="btn btn-ink rz-btn-block" data-variant="primary" type="submit">Sign in</button>',
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(ds.Button, { variant: "tertiary" }, "Show"),
    ),
    '<button class="btn btn-quiet" data-variant="tertiary" type="button">Show</button>',
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(ds.TextLink, { href: "/sign-up" }, "Create an account"),
    ),
    '<a class="link sm" href="/sign-up">Create an account</a>',
  );
  const css = read("app/styles/product-auth.css");
  assert.match(css, /\.rz \.rz-btn-block \{\n {2}width: 100%;\n\}/);
  const module = codeOf(read("src/presentation/design-system.tsx"));
  assert.doesNotMatch(module, /\bstyle=/);
});

test("AL-3. the sign-in card's copy is one of three fixed texts for the checked continuation: a selection keeps the request's choices, the attorney application offers the attorney sign-up, anything else the client sign-up", () => {
  // DEV-001 release 4 (pass 15c; the owner's directive: administrators never
  // appear as clients while signing in): the plain card is role-neutral and
  // names its audience (the frame's statement); a booking continuation keeps
  // the client's words and carries the checked continuation to the sign-up
  // page; the attorney application keeps the attorney's.
  const plain = signInEntryOf(null);
  assert.deepEqual(
    { ...plain },
    {
      title: "Sign in to Rosuno",
      lead: "Use the email address and password of your Rosuno account.",
      switchQuestion: "New to Rosuno?",
      switchLabel: "Create an account",
      switchHref: "/sign-up",
      audience: "neutral",
    },
  );
  assert.doesNotMatch(JSON.stringify(plain), /client|legal help|attorney/i);
  // An unchecked selection-shaped value never reaches the sign-up link.
  assert.deepEqual(
    { ...signInEntryOf(`${SELECTION_PATH}?attorney=x`) },
    {
      ...plain,
      title: "Sign in to send your request",
      lead: "Your attorney and consultation choices are kept.",
      audience: "client",
    },
  );
  const selection = `${SELECTION_PATH}?attorney=11111111-1111-4111-8111-111111111111&jurisdiction=22222222-2222-4222-8222-222222222222&availability=any&page=1`;
  assert.deepEqual(
    { ...signInEntryOf(selection) },
    {
      ...plain,
      title: "Sign in to send your request",
      lead: "Your attorney and consultation choices are kept.",
      switchHref: `/sign-up?continuation=${encodeURIComponent(selection)}`,
      audience: "client",
    },
  );
  assert.deepEqual(
    { ...signInEntryOf("/attorney/apply") },
    {
      ...plain,
      switchQuestion: "Not on Rosuno yet?",
      switchLabel: "Apply to join",
      switchHref: "/sign-up?path=attorney",
      audience: "attorney",
    },
  );
  for (const other of [
    "/client",
    "/attorney/offers",
    "/attorney/apply/x",
    SELECTION_PATH,
  ]) {
    assert.equal(signInEntryOf(other), plain, other);
  }
  assert.ok(Object.isFrozen(plain));
});

test("AL-4. the sign-in and sign-up pages keep their one form and fixed messages; the home-page link gives way to the header's logo; the attorney application page wraps only the visitor's state in the site chrome", () => {
  const signIn = codeOf(read("app/sign-in/page.tsx"));
  assert.doesNotMatch(
    signIn,
    /Return to the home page<\/ButtonLink>|ButtonLink|Cluster/,
  );
  assert.match(
    signIn,
    /<Text tone="muted">\n\s+\{entry\.switchQuestion\}\{" "\}\n\s+<TextLink href=\{entry\.switchHref\}>\{entry\.switchLabel\}<\/TextLink>\n\s+<\/Text>/,
  );
  // DEV-001 release 6 (pass 17c1): the page and its client form.
  for (const file of ["app/sign-up/page.tsx", "app/sign-up/form.tsx"]) {
    assert.doesNotMatch(
      codeOf(read(file)),
      /ButtonLink|Cluster|Sign in instead|Return to the home page/,
      file,
    );
  }
  const apply = codeOf(read("app/attorney/apply/page.tsx"));
  assert.equal(apply.match(/<SitePage session="anonymous">/g).length, 1);
  const visitor = apply.slice(
    apply.indexOf('if (entry.status === "sign-in-required") {'),
    apply.indexOf('if (entry.status === "denied") {'),
  );
  // DEV-001 release 4: the design's application frame, now the shared
  // presentation (src/presentation/applicant-frame.tsx), with no applicant
  // navigation before an application exists.
  assert.match(
    visitor,
    /return \(\n\s+<SitePage session="anonymous">\n\s+<ApplicantFrame\n\s+title="Apply to join Rosuno"\n\s+titleId=\{TITLE_ID\}\n\s+area=\{null\}\n\s+>/,
  );
  assert.equal(
    apply
      .split('<SitePage session="anonymous">')[0]
      .includes("sign-in-required"),
    true,
  );
  const signUp = codeOf(read("app/sign-up/form.tsx"));
  for (const source of [signIn, signUp, apply]) {
    assert.doesNotMatch(source, /\bstyle=|dangerouslySetInnerHTML/);
  }
});
