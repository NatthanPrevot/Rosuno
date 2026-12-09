// Targeted WI-P2-001 application-shell tests.
//
// They run on Node.js built-ins alone, so they execute before (or without)
// pnpm install. Pure TypeScript modules, including next.config.ts, run through
// Node.js native type stripping. TSX presentation files are checked as source
// contracts, because rendering them would require installed React packages.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { types } from "node:util";

import nextConfig from "../next.config.ts";
import {
  INITIAL_FORM_STATE,
  readFormFields,
  runFormOperation,
  toFormAction,
} from "../src/application/form-operation.ts";
import {
  ANONYMOUS_SESSION,
  NO_IDENTITY_PROVIDER,
  resolveSession,
} from "../src/application/session.ts";
import { getShellView } from "../src/application/shell.ts";

const appRoot = new URL("../", import.meta.url);
const repositoryRoot = new URL("../../", appRoot);

function read(relativePath, root = appRoot) {
  return readFileSync(new URL(relativePath, root), "utf8");
}

function lines(text) {
  return text.split("\n").map((line) => line.trim());
}

// Every file below an app directory, as app-relative paths. Folder metadata
// that macOS and Windows write, which the root .gitignore ignores, is not
// source.
function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => !/(?:^|\/)(?:\.DS_Store|Thumbs\.db)$/.test(file))
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}

function importsOf(source) {
  return [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);
}

// WI-P2-002 adds the design system to the shell: one global stylesheet, loaded
// by the root layout, and one presentation module, used by the page.
const globalStylesheet = "app/globals.css";
const designSystem = "src/presentation/design-system.tsx";

// P2-owned shell surfaces. Later controlled phases may add routes, tests,
// request adapters, provider infrastructure, and source modules; those later
// files are not retroactively owned by this historical shell contract.
const shellAppFiles = Object.freeze([
  "app/error.tsx",
  "app/global-error.tsx",
  globalStylesheet,
  "app/layout.tsx",
  // DEV-001 (hosted E2E D8): the root loading boundary is removed (test 3).
  "app/not-found.tsx",
]);

const shellApplicationFiles = Object.freeze([
  "src/application/form-operation.ts",
  "src/application/security.ts",
  "src/application/session.ts",
  "src/application/shell.ts",
]);

const shellTestFiles = Object.freeze([
  "tests/application-shell.test.mjs",
  "tests/design-system.test.mjs",
  "tests/security-shell.test.mjs",
]);

function appModules() {
  return shellAppFiles.filter((file) => file !== globalStylesheet);
}

// "attorney" is one of the four approved design-density names (public, client,
// attorney, admin). It is admitted only as that presentation token, in these
// exact forms, inside the two design-system sources. Any other use of the word
// there, and every use of it anywhere else, still fails the vocabulary guard.
const densityVocabulary = new Map([
  [globalStylesheet, '[data-density="attorney"]'],
  [
    designSystem,
    'export type Density = "public" | "client" | "attorney" | "admin";',
  ],
]);

// WI-P2-003: "attorney" is also one of the three generic principal contexts
// (client, attorney, staff). It is admitted only as that token, in this exact
// declaration, inside the Security Shell source. Any other use of the word
// there, and every other term the vocabulary guard lists, still fails it.
const principalContextVocabulary = new Map([
  [
    "src/application/security.ts",
    'const CONTEXTS = Object.freeze(["client", "attorney", "staff"] as const);',
  ],
]);

// P2-005: the page reads the session through the existing trusted server
// source and offers one session entry: a sign-in link when the request is
// anonymous, and a sign-out POST form otherwise. These exact lines are the
// only additions admitted to the historical page contract; every other check
// below still reads the rest of the page.
// DEV-001 release 6 (pass 17b2) re-pin: the home page moved into the
// app/(public) route group (its address unchanged), one directory deeper.
const trustedSessionImport =
  'import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";';
const trustedShellView = "getShellView(SUPABASE_SERVER_SESSION_SOURCE)";
const sessionEntryImport = 'import { signOut } from "../sign-in/actions.ts";';
// P5-001: the authenticated branch of the session entry also offers one fixed
// first-party link to the client workspace, beside the sign-out form.
// MVP-001 D-11: it also offers fixed first-party links to the attorney
// workspace and the staff verification queue. Each destination decides
// access for itself on the server, and an anonymous request sees none.
const sessionEntry =
  'view.session === "anonymous" ? ( <ButtonLink variant="primary" href="/sign-in"> Sign in </ButtonLink> ) : ( <Cluster> <ButtonLink variant="primary" href="/client"> Client workspace </ButtonLink> <ButtonLink variant="secondary" href="/attorney"> Attorney workspace </ButtonLink> <ButtonLink variant="secondary" href="/staff/verification"> Staff verification </ButtonLink> <form action={signOut}> <Button variant="secondary" type="submit"> Sign out </Button> </form> </Cluster> )';
// The attorney workspace link is the one use of that word the page may hold,
// in exactly this source form, once.
const attorneyWorkspaceLink =
  '<ButtonLink variant="secondary" href="/attorney">\n                Attorney workspace\n              </ButtonLink>';
const trustedSourceVocabulary = new Map([
  [
    "app/(public)/page.tsx",
    [trustedSessionImport, trustedShellView, attorneyWorkspaceLink],
  ],
]);
// P2-006: the page also offers fixed confirmation-resume navigation, a plain
// link shown whatever the session. MVP-001 D-1 withdrew the account-creation
// link beside it: account creation is refused by design until a client
// address can be trusted. This exact markup is the only further addition
// admitted to the historical page contract. MVP-001 S3 part 2 (MBS section
// 18; Packet rule 11): the same fixed cluster also offers the two fixed
// first-party entry points to the help and privacy pages, which say only
// that the information is not yet available; nothing else is admitted.
const registrationEntry =
  '<Cluster> <ButtonLink variant="tertiary" href="/auth/confirm"> Finish account confirmation </ButtonLink> <ButtonLink variant="tertiary" href="/help"> Help </ButtonLink> <ButtonLink variant="tertiary" href="/privacy"> Privacy </ButtonLink> </Cluster>';

// MVP-001 S5 (MBS section 18.1): the page also renders the fixed public
// navigation (fixed first-party links to the public pages), imported by this
// exact line; it adds no state, expression, attribute or text to the page.
const publicNavigationImport =
  'import { PublicNavigation } from "../src/presentation/public-site.tsx";';

// Import or export syntax without the spacing Prettier writes, or with a
// comment inside it, would hide its specifier from importsOf.
const unspacedImport = /\b(?:import|export|from)(?:["'{*]|\s*\/[*/])/;

// A value as plain data: its prototype and every own property, enumerable or
// not and string- or symbol-keyed, of it and of each object it holds.
// deepEqual and JSON.stringify skip non-enumerable properties (such as an
// Error's message and stack), so state compared through this carries nothing
// hidden, and no Proxy may stand in for it.
function ownData(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  assert.equal(types.isProxy(value), false);
  return [
    Object.getPrototypeOf(value),
    ...Reflect.ownKeys(value).map((key) => [key, ownData(value[key])]),
  ];
}

// State handed out is immutable plain data all the way down: no module-level
// object shared between requests, and no accessor computing a value later.
function assertFrozenData(value) {
  if (value === null || typeof value !== "object") {
    return;
  }
  assert.ok(Object.isFrozen(value));
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    assert.ok(Object.hasOwn(descriptor, "value"), String(key));
    assertFrozenData(descriptor.value);
  }
}

function assertExactly(actual, expected) {
  assert.deepEqual(actual, expected);
  assert.deepEqual(ownData(actual), ownData(expected));
  assertFrozenData(actual);
}

// Source without its full-line comments.
function codeOf(source) {
  return source.replace(/^\s*\/\/.*\n/gm, "");
}

// Reads the component a presentation module exports: how many functions,
// returns, and arrows its code holds, and the tags, attributes, {expressions},
// and literal text of the JSX it returns ("{}" marks a rendered expression).
function componentShape(source) {
  const code = codeOf(source);
  const jsx = code.slice(code.lastIndexOf("return"));
  const expressions = [];
  let markup = "";
  for (let index = 0; index < jsx.length; index += 1) {
    if (jsx[index] !== "{") {
      markup += jsx[index];
      continue;
    }
    let depth = 1;
    let end = index + 1;
    while (end < jsx.length && depth > 0) {
      if (jsx[end] === "{") depth += 1;
      if (jsx[end] === "}") depth -= 1;
      end += 1;
    }
    expressions.push(jsx.slice(index + 1, end - 1).trim());
    markup += "{}";
    index = end - 1;
  }
  // The component returns one parenthesized JSX tree and nothing else: no code
  // before its first tag or after its last, and whatever sits between two tags
  // is reported as text.
  const between = markup.split(/<[^<>]*>/);
  assert.match(between[0], /^return \(\n\s*$/);
  assert.equal(between.at(-1), "\n  );\n}\n");
  const count = (pattern) => code.match(pattern)?.length ?? 0;
  return {
    functions: count(/\bfunction\b/g),
    returns: count(/\breturn\b/g),
    arrows: count(/=>/g),
    tags: [...markup.matchAll(/<([A-Za-z][\w.]*)/g)].map((match) => match[1]),
    // Every attribute name inside a tag, boolean attributes included.
    attributes: [...markup.matchAll(/<[A-Za-z][\w.]*([^<>]*)>/g)].flatMap(
      (match) =>
        match[1]
          .replace(/"[^"]*"|'[^']*'|\{\}/g, " ")
          .split(/[\s=/]+/)
          .filter(Boolean),
    ),
    expressions,
    text: between
      .slice(1, -1)
      .map((piece) => piece.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  };
}

const fallbackText = [
  "Something went wrong",
  "This request could not be completed. Please try again.",
  "Try again",
];

// Error boundaries are one client component whose body is only its return:
// fixed text, and one Next.js retry per explicit click. The thrown value is
// never declared, received by name, or read, and nothing runs on its own.
function assertSafeFallback(file, shape) {
  const source = read(file);
  assert.match(
    source,
    /^"use client";\n\ntype (\w+) = \{\n {2}readonly retry: \(\) => void;\n\};\n\n(?:\/\/ [^\n]*\n)*export default function \w+\(\{ retry \}: \1\) \{\n {2}return \(\n[\s\S]*\n {2}\);\n\}\n$/,
    file,
  );
  assert.equal(codeOf(source).match(/\bretry\b/g)?.length, 3, file);
  assert.match(
    source,
    /<button type="button" onClick=\{\(\) => retry\(\)\}>/,
    file,
  );
  assert.doesNotMatch(
    source,
    /\berror\b|\.(?:message|stack|digest|cause)\b/,
    file,
  );
  assert.doesNotMatch(
    codeOf(source),
    /\bprops\b|\barguments\b|\breset\b|useEffect|useLayoutEffect|setTimeout|setInterval|requestAnimationFrame|queueMicrotask|globalThis|window\.|document\.|location\.|console\.|dangerouslySetInnerHTML|localStorage|sessionStorage/,
    file,
  );
  assert.deepEqual(importsOf(source), [], file);
  assert.deepEqual(
    componentShape(source),
    {
      functions: 1,
      returns: 1,
      arrows: 2,
      expressions: ["() => retry()"],
      ...shape,
    },
    file,
  );
  return source;
}

const requireInput = {
  validate: (fields) => {
    const value = (fields.get("value") ?? "").trim();
    return value === ""
      ? { ok: false, fieldErrors: { value: ["Enter a value."] } }
      : { ok: true, value: { value } };
  },
  execute: async () => ({ ok: true }),
};

const withValue = new Map([["value", "valid input"]]);

// Detail an operation might report beside ok.
const reportedByOperation = {
  message: "internal 7f3a",
  detail: "internal 7f3a",
  data: { id: "7f3a" },
  fieldErrors: { value: ["internal 7f3a"] },
};

test("1. App Router shell route and boundary files exist", () => {
  for (const file of shellAppFiles) {
    assert.ok(existsSync(new URL(file, appRoot)), `missing ${file}`);
  }
  // The historical P2 shell owns these exact foundation files, not every
  // future route or request/provider module added by a later controlled phase.
  for (const file of [
    ...appModules(),
    ...shellApplicationFiles,
    designSystem,
  ]) {
    assert.match(file, /\.tsx?$/, file);
  }
});

test("2. root layout is shared by every route and renders its children", () => {
  const source = read("app/layout.tsx");
  assert.doesNotMatch(source, /^["']use client["']/m);
  // DEV-001: website & appearance studio: the body also holds one constant
  // same-origin stylesheet link, the published appearance (React places it
  // in the head). It is a fixed literal: no expression, no data read, no
  // other attribute. G3: and the preview loader, a client component with no
  // attribute that renders nothing (it acts only in the studio's preview
  // mode, for an editor the server confirms).
  // DEV-001 release 6 (pass 17b) re-pin: and, after the page, the dialog
  // slot (app/@modal), the layout's second prop, drawn as given.
  assert.match(
    source,
    /<html lang="en">\s*<body>\s*<link\s+rel="stylesheet"\s+href="\/appearance\/theme\.css"\s+precedence="rosuno-appearance"\s*\/>\s*<AppearancePreviewLoader \/>\s*<main>\{children\}<\/main>\s*\{modal\}\s*<\/body>\s*<\/html>/,
  );
  assert.match(
    source,
    // DEV-001 pass 6 (PASS6-SPEC §4 row 33, the design's Rosuno mark): and
    // the favicon, one same-origin SVG.
    /export const metadata: Metadata = \{\s*title: "Rosuno",\s*icons: \{ icon: \[\{ url: "\/favicon\.svg", type: "image\/svg\+xml" \}\] \},\s*\};/,
  );
  // The component is its return alone: no code runs in its parameters or
  // before its JSX tree.
  assert.match(
    source,
    /\nexport default function RootLayout\(\{\n {2}children,\n {2}modal,\n\}: \{\n {2}readonly children: ReactNode;\n {2}readonly modal: ReactNode;\n\}\) \{\n {2}return \(\n {4}<html lang="en">\n/,
  );
  assert.deepEqual(componentShape(source), {
    functions: 1,
    returns: 1,
    arrows: 0,
    tags: ["html", "body", "link", "AppearancePreviewLoader", "main"],
    attributes: ["lang", "rel", "href", "precedence"],
    // DEV-001 release 6 (pass 17b) re-pin: and the dialog slot.
    expressions: ["children", "modal"],
    text: ["{}", "{}"],
  });
});

test("3. no loading boundary sits above a page that can answer not found", () => {
  // DEV-001 (hosted E2E D8): a loading boundary streams its segment's pages,
  // so the response's status is sent before a page can call notFound() and a
  // missing record answered 200 with the not-found page. The root boundary
  // (formerly this test's generic loading status) is removed, and every
  // remaining loading boundary sits only above pages that never answer not
  // found; Next.js keeps the current page on screen while the next one
  // renders.
  assert.equal(existsSync(new URL("app/loading.tsx", appRoot)), false);
  const pages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(dir, appRoot), {
      withFileTypes: true,
    })) {
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) {
        walk(`${path}/`);
      } else if (entry.name === "page.tsx") {
        pages.push(path);
      }
    }
  };
  walk("app/");
  const notFoundPages = pages.filter((page) =>
    /\bnotFound\(\)/.test(codeOf(read(page))),
  );
  assert.ok(notFoundPages.length >= 5);
  for (const page of notFoundPages) {
    const segments = page.split("/").slice(0, -1);
    for (let n = 1; n <= segments.length; n += 1) {
      const loading = `${segments.slice(0, n).join("/")}/loading.tsx`;
      assert.equal(
        existsSync(new URL(loading, appRoot)),
        false,
        `${page}: ${loading}`,
      );
    }
  }
});

test("4. not-found boundary renders generic unknown-route text", () => {
  const source = read("app/not-found.tsx");
  // DEV-001 pass 3 (N-P1): the design's not-found state in the site frame
  // (class names only, no import): the same generic text and link home,
  // plus the brand link home and the help page.
  assert.match(
    source,
    /<a className="btn btn-ink" href="\/">\s*Return to the home page\s*<\/a>/,
  );
  assert.deepEqual(importsOf(source), []);
  // The component is its return alone: no code runs before its JSX tree.
  assert.match(
    source,
    /^export default function NotFound\(\) \{\n {2}return \(\n {4}<>\n/m,
  );
  const shape = componentShape(source);
  assert.deepEqual(
    { ...shape, tags: undefined, attributes: undefined },
    {
      functions: 1,
      returns: 1,
      arrows: 0,
      tags: undefined,
      attributes: undefined,
      expressions: [],
      text: [
        "rosuno",
        "404",
        "Page not found",
        "The requested page does not exist.",
        "Return to the home page",
        "Get help",
      ],
    },
  );
  assert.deepEqual([...new Set(shape.tags)].sort(), [
    "a",
    "div",
    "h1",
    "header",
    "p",
    "section",
    "span",
  ]);
  assert.deepEqual([...new Set(shape.attributes)].sort(), [
    "aria-hidden",
    "aria-label",
    "aria-labelledby",
    "className",
    "href",
    "id",
  ]);
  assert.deepEqual(
    [...source.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    ["/", "/", "/help"],
  );
});

test("5a. segment error boundary never exposes the raw error", () => {
  // DEV-001 pass 3 (N-P1): the same fixed text and one retry per click,
  // drawn in the design's site frame (class names, the brand link home and
  // a link home); every safety check of assertSafeFallback is unchanged.
  const source = assertSafeFallback("app/error.tsx", {
    tags: [
      "div",
      "div",
      "header",
      "div",
      "a",
      "span",
      "section",
      "div",
      "h1",
      "p",
      "div",
      "button",
      "a",
    ],
    attributes: [
      "className",
      "className",
      "className",
      "className",
      "className",
      "href",
      "aria-label",
      "className",
      "aria-hidden",
      "className",
      "aria-labelledby",
      "className",
      "className",
      "id",
      "className",
      "className",
      "type",
      "onClick",
      "className",
      "href",
    ],
    text: ["rosuno", ...fallbackText, "Return to the home page"],
  });
  // Segment fallbacks render inside the root layout's document.
  assert.doesNotMatch(source, /<html|<body/);
});

test("5b. root global error boundary never exposes the raw error", () => {
  const source = assertSafeFallback("app/global-error.tsx", {
    tags: ["html", "body", "main", "h1", "p", "button", "a"],
    attributes: ["lang", "type", "onClick", "href"],
    text: [...fallbackText, "Return to the home page"],
  });
  // It replaces the failed root layout, so it renders its own document and
  // offers a full-page way home.
  assert.match(
    source,
    /return \(\n {4}<html lang="en">\n {6}<body>[\s\S]*<\/body>\n {4}<\/html>\n {2}\);/,
  );
  assert.match(source, /<a href="\/">Return to the home page<\/a>/);
  assert.doesNotMatch(source, /export const metadata/);
});

test("6. form pattern reports validation failure without running the operation", async () => {
  let executed = false;
  const operation = {
    ...requireInput,
    execute: async () => {
      executed = true;
      return { ok: true };
    },
  };
  const state = await runFormOperation(operation, new Map([["value", "  "]]));
  assertExactly(state, {
    status: "validation-failed",
    fieldErrors: { value: ["Enter a value."] },
  });
  assert.equal(executed, false);
  assert.ok(Object.isFrozen(state));

  // Only the validation's own string messages survive; internal objects,
  // String objects, and inherited fields never reach presentation, even when
  // the validation hands them over frozen.
  for (const freeze of [(value) => value, Object.freeze]) {
    const filtered = await runFormOperation(
      {
        ...requireInput,
        validate: () => ({
          ok: false,
          fieldErrors: freeze(
            Object.assign(Object.create({ internal: ["internal 7f3a"] }), {
              value: freeze([
                new Error("internal 7f3a"),
                new String("internal 7f3a"),
                "Enter a value.",
              ]),
            }),
          ),
        }),
      },
      withValue,
    );
    assertExactly(filtered, {
      status: "validation-failed",
      fieldErrors: { value: ["Enter a value."] },
    });
  }
  // Messages are copied into plain arrays: nothing an array subclass's
  // constructor attaches reaches the state, and the constructor is not read.
  class Messages extends Array {
    constructor(...items) {
      super(...items);
      this.detail = "internal 7f3a";
    }
  }
  const unreadConstructor = Object.defineProperty(
    ["Enter a value."],
    "constructor",
    {
      get: () => {
        throw new Error("internal 7f3a");
      },
    },
  );
  for (const messages of [
    Messages.from(["Enter a value.", 7]),
    unreadConstructor,
  ]) {
    const copied = await runFormOperation(
      {
        ...requireInput,
        validate: () => ({ ok: false, fieldErrors: { value: messages } }),
      },
      withValue,
    );
    assertExactly(copied, {
      status: "validation-failed",
      fieldErrors: { value: ["Enter a value."] },
    });
  }
  // Readable output that is not in the expected shape stays a validation
  // failure: every string message of every own enumerable field is kept in
  // order, duplicates and empty strings included, and anything else is
  // dropped rather than turned into an operation failure.
  const irregular = Object.defineProperty(
    {
      second: ["x", 1, " y ", "x", ""],
      first: [2],
      bare: "Enter a value.",
      last: ["z"],
    },
    "hidden",
    { value: ["internal 7f3a"], enumerable: false },
  );
  for (const [fieldErrors, expected] of [
    [irregular, { second: ["x", " y ", "x", ""], last: ["z"] }],
    [{}, {}],
    [null, {}],
    ["Enter a value.", {}],
    [undefined, {}],
  ]) {
    let executed = false;
    const state = await runFormOperation(
      {
        validate: () => ({ ok: false, fieldErrors }),
        execute: async () => {
          executed = true;
          return { ok: true };
        },
      },
      withValue,
    );
    assertExactly(state, {
      status: "validation-failed",
      fieldErrors: expected,
    });
    assert.equal(executed, false);
  }
});

test("7. form pattern reports operation failure and hides thrown errors", async () => {
  const failed = await runFormOperation(
    { ...requireInput, execute: async () => ({ ok: false }) },
    withValue,
  );
  assertExactly(failed, { status: "operation-failed" });

  // Nothing thrown by validation or the operation reaches the state, whatever
  // its shape.
  const thrownValues = [
    new Error("internal failure detail 7f3a"),
    Object.assign(new Error("internal"), { code: "7f3a" }),
    { detail: "internal 7f3a" },
    "internal 7f3a",
    null,
    undefined,
  ];
  for (const thrown of thrownValues) {
    for (const operation of [
      {
        ...requireInput,
        execute: async () => {
          throw thrown;
        },
      },
      {
        ...requireInput,
        validate: () => {
          throw thrown;
        },
      },
    ]) {
      const state = await runFormOperation(operation, withValue);
      assertExactly(state, { status: "operation-failed" });
      assert.equal(JSON.stringify(state).includes("7f3a"), false);
    }
  }

  // Anything other than an explicit ok: true is never treated as success,
  // whether the operation or the validation reports it.
  const notExplicitlyOk = [
    { ok: "yes" },
    { ok: 1 },
    { ok: 0 },
    { ok: "" },
    {},
    true,
    null,
    undefined,
  ];
  for (const outcome of notExplicitlyOk) {
    const state = await runFormOperation(
      { ...requireInput, execute: async () => outcome },
      withValue,
    );
    assertExactly(state, { status: "operation-failed" });
  }
  // Only ok decides the state: nothing else an outcome reports (a message,
  // detail, data, or field errors) is carried into it.
  for (const outcome of [
    { ...reportedByOperation, ok: false },
    { ...reportedByOperation, ok: "yes" },
    reportedByOperation,
  ]) {
    const state = await runFormOperation(
      { ...requireInput, execute: async () => outcome },
      withValue,
    );
    assertExactly(state, { status: "operation-failed" });
  }
  for (const validation of notExplicitlyOk) {
    let executed = false;
    const state = await runFormOperation(
      {
        validate: () => validation && { ...validation, value: {} },
        execute: async () => {
          executed = true;
          return { ok: true };
        },
      },
      withValue,
    );
    assertExactly(state, { status: "operation-failed" });
    assert.equal(executed, false);
  }

  // Validation output that cannot be read is an operation failure too, never
  // a rejection, and the operation does not run.
  const throwing = () => {
    throw new Error("internal 7f3a");
  };
  const revoked = (target) => {
    const { proxy, revoke } = Proxy.revocable(target, {});
    revoke();
    return proxy;
  };
  const unreadable = (target, key) =>
    Object.defineProperty(target, key, { enumerable: true, get: throwing });
  for (const validation of [
    unreadable({}, "ok"),
    unreadable({ ok: false }, "fieldErrors"),
    unreadable({ ok: true }, "value"),
    revoked({ ok: false, fieldErrors: {} }),
    { ok: false, fieldErrors: revoked({}) },
    { ok: false, fieldErrors: new Proxy({}, { ownKeys: throwing }) },
    { ok: false, fieldErrors: unreadable({}, "value") },
    { ok: false, fieldErrors: { value: revoked([]) } },
    { ok: false, fieldErrors: { value: new Proxy([], { get: throwing }) } },
    { ok: false, fieldErrors: { value: unreadable(["Enter a value."], "0") } },
  ]) {
    let executed = false;
    const state = await runFormOperation(
      {
        validate: () => validation,
        execute: async () => {
          executed = true;
          return { ok: true };
        },
      },
      withValue,
    );
    assertExactly(state, { status: "operation-failed" });
    assert.equal(executed, false);
  }
});

test("8. form pattern reports success and passes only validated input", async () => {
  let received;
  const state = await runFormOperation(
    {
      ...requireInput,
      execute: async (...args) => {
        received = args;
        return { ok: true };
      },
    },
    new Map([
      ["value", "  valid input  "],
      ["unexpected", "ignored"],
    ]),
  );
  assertExactly(state, { status: "succeeded" });
  // The operation receives the validated input and nothing else.
  assert.deepEqual(received, [{ value: "valid input" }]);
  // Success carries nothing else the operation reports.
  assertExactly(
    await runFormOperation(
      {
        ...requireInput,
        execute: async () => ({ ...reportedByOperation, ok: true }),
      },
      withValue,
    ),
    { status: "succeeded" },
  );

  // The form-action adapter reads string fields and ignores file entries.
  const formData = new FormData();
  formData.append("value", "valid input");
  formData.append("value", "second value");
  formData.append("upload", new Blob(["x"]), "x.txt");
  const fields = readFormFields(formData);
  assert.deepEqual([...fields], [["value", "valid input"]]);
  // Each submission is read on its own; nothing carries over between them.
  const another = new FormData();
  another.append("value", "another submission");
  assert.deepEqual(
    [...readFormFields(another)],
    [["value", "another submission"]],
  );
  assert.deepEqual([...fields], [["value", "valid input"]]);
  assertExactly(INITIAL_FORM_STATE, { status: "idle" });
  // The previous state comes back from the browser with each submission, so
  // it never decides or shapes the result, and neither the validation nor the
  // operation receives it.
  const argumentCounts = [];
  const counting = {
    validate: (...args) => {
      argumentCounts.push(args.length);
      return requireInput.validate(...args);
    },
    execute: async (...args) => {
      argumentCounts.push(args.length);
      return { ok: true };
    },
  };
  for (const previous of [
    INITIAL_FORM_STATE,
    { status: "succeeded" },
    { status: "idle", detail: "client 7f3a" },
  ]) {
    assertExactly(await toFormAction(counting)(previous, new FormData()), {
      status: "validation-failed",
      fieldErrors: { value: ["Enter a value."] },
    });
    assertExactly(await toFormAction(counting)(previous, formData), {
      status: "succeeded",
    });
  }
  assert.deepEqual(argumentCounts, [1, 1, 1, 1, 1, 1, 1, 1, 1]);

  // One action serves every user's submissions, so nothing carries over
  // between them: each one, sequential or concurrent, runs its own validation
  // and operation once and reports that operation's own outcome.
  const outcomes = [false, true, false, true, false, true];
  const executed = [];
  const action = toFormAction({
    ...requireInput,
    execute: async (input) => {
      executed.push(input);
      return { ok: outcomes[executed.length - 1] };
    },
  });
  const submit = (value) => {
    const submission = new FormData();
    if (value !== undefined) {
      submission.append("value", value);
    }
    return action(INITIAL_FORM_STATE, submission);
  };
  assertExactly(await submit("same input"), { status: "operation-failed" });
  assertExactly(await submit("same input"), { status: "succeeded" });
  assertExactly(await submit("same input"), { status: "operation-failed" });
  const concurrent = await Promise.all([
    submit("same input"),
    submit("same input"),
    submit(),
    submit("another submission"),
  ]);
  assertExactly(concurrent[0], { status: "succeeded" });
  assertExactly(concurrent[1], { status: "operation-failed" });
  assertExactly(concurrent[2], {
    status: "validation-failed",
    fieldErrors: { value: ["Enter a value."] },
  });
  assertExactly(concurrent[3], { status: "succeeded" });
  assert.deepEqual(executed, [
    { value: "same input" },
    { value: "same input" },
    { value: "same input" },
    { value: "same input" },
    { value: "same input" },
    { value: "another submission" },
  ]);
});

test("9. session boundary represents anonymous state", async () => {
  assert.equal(await resolveSession(NO_IDENTITY_PROVIDER), ANONYMOUS_SESSION);
  assertExactly(ANONYMOUS_SESSION, { status: "anonymous" });
  assert.ok(Object.isFrozen(ANONYMOUS_SESSION));
  assertExactly(await getShellView(), { session: "anonymous" });
  // Any source reporting no subject is anonymous, not only the default one.
  assertExactly(await getShellView({ currentSubject: async () => null }), {
    session: "anonymous",
  });
});

test("10. session boundary represents an authenticated opaque subject", async () => {
  // Synthetic, test-only identity reported by a server-side source.
  const source = { currentSubject: async () => "synthetic-test-subject-0001" };
  const session = await resolveSession(source);
  assertExactly(session, {
    status: "authenticated",
    subject: "synthetic-test-subject-0001",
  });
  assert.ok(Object.isFrozen(session));

  // Presentation receives the session state, never the identifier.
  const view = await getShellView(source);
  assertExactly(view, { session: "authenticated" });
  assert.equal(JSON.stringify(view).includes("synthetic"), false);

  // Every call resolves the session afresh from exactly one server answer:
  // nothing is cached per source, and nothing is re-read after the type check.
  const answers = [null, "synthetic-test-subject-0002", 42];
  let asked = 0;
  const changing = { currentSubject: async () => answers[asked++] };
  assertExactly(await getShellView(changing), { session: "anonymous" });
  assertExactly(await resolveSession(changing), {
    status: "authenticated",
    subject: "synthetic-test-subject-0002",
  });
  await assert.rejects(getShellView(changing), TypeError);
  assert.equal(asked, 3);

  // Concurrent requests never share or overwrite each other's view.
  const [first, second] = await Promise.all([
    getShellView(source),
    getShellView(),
  ]);
  assertExactly(first, { session: "authenticated" });
  assertExactly(second, { session: "anonymous" });
  // A source is shared server-wide and answers for whichever request asks, so
  // concurrent requests through one source never share a lookup: each asks it
  // once and gets its own answer.
  const perRequest = [
    null,
    "synthetic-test-subject-0003",
    "synthetic-test-subject-0004",
  ];
  let served = 0;
  const shared = { currentSubject: async () => perRequest[served++] };
  const [sharedFirst, sharedSession, sharedThird] = await Promise.all([
    getShellView(shared),
    resolveSession(shared),
    getShellView(shared),
  ]);
  assertExactly(sharedFirst, { session: "anonymous" });
  assertExactly(sharedSession, {
    status: "authenticated",
    subject: "synthetic-test-subject-0003",
  });
  assertExactly(sharedThird, { session: "authenticated" });
  assert.equal(served, 3);

  // A failing server source yields no session state at all.
  for (const currentSubject of [
    async () => {
      throw new Error("source failure");
    },
    () => {
      throw new Error("source failure");
    },
  ]) {
    await assert.rejects(resolveSession({ currentSubject }));
    await assert.rejects(getShellView({ currentSubject }));
  }

  // The subject is opaque. Whatever string the trusted source reports is kept
  // exactly as reported: no length, character, whitespace, case, Unicode, or
  // other format rule applies, and no value has a meaning of its own.
  // Presentation still learns only that the request is authenticated.
  for (const subject of [
    "",
    " ",
    " padded ",
    "a\tb\nc\r\n",
    "AbC",
    "\u00e9",
    "e\u0301",
    "\ufb01",
    "\u0130",
    "\u0000\u007f",
    "a\u200bb",
    "\ud83d\ude00",
    "\ud800",
    "null",
    "anonymous",
    '{"status":"anonymous"}',
    "x".repeat(100000),
    String.fromCharCode(
      ...Array.from({ length: 94 }, (_, offset) => 0x21 + offset),
    ),
  ]) {
    const reported = { currentSubject: async () => subject };
    assertExactly(await resolveSession(reported), {
      status: "authenticated",
      subject,
    });
    assertExactly(await getShellView(reported), { session: "authenticated" });
  }
  // Only the port's declared type is enforced: anything other than a string
  // or null is refused, never taken as a subject or as anonymous.
  const notReported = {
    name: "TypeError",
    message: "the server session source must report a string or null",
  };
  for (const answer of [
    undefined,
    0,
    42,
    false,
    true,
    {},
    [],
    new String("abc"),
    Symbol("subject"),
    1n,
  ]) {
    const reported = { currentSubject: async () => answer };
    await assert.rejects(resolveSession(reported), notReported);
    await assert.rejects(getShellView(reported), notReported);
  }
  // The boundary compares the reported value with null, checks its type, and
  // stores it; nothing else in session.ts touches the subject.
  assert.deepEqual(
    lines(codeOf(read("src/application/session.ts"))).filter((line) =>
      /\bsubject\b/.test(line),
    ),
    [
      "readonly subject: string;",
      "const subject: unknown = await source.currentSubject();",
      "if (subject === null) {",
      'if (typeof subject !== "string") {',
      'return Object.freeze({ status: "authenticated", subject });',
    ],
  );
  // Nothing in the P2 shell presentation path reads the opaque subject.
  for (const file of ["src/application/shell.ts", ...appModules()]) {
    assert.doesNotMatch(codeOf(read(file)), /\bsubject\b/i, file);
  }
  // Within the P2-owned application modules, only session.ts asks the generic
  // source. Later P3 request/provider adapters are outside this historical
  // ownership boundary.
  for (const file of [...shellApplicationFiles, ...appModules()]) {
    assert.equal(
      codeOf(read(file)).match(/\bcurrentSubject\b/g)?.length ?? 0,
      file === "src/application/session.ts" ? 4 : 0,
      file,
    );
  }
});

test("11. browser-supplied assertions are never authoritative session state", async () => {
  // A client-shaped claim is not a server session source.
  const notASource = {
    name: "TypeError",
    message: "a server session source is required",
  };
  for (const claim of [
    { status: "authenticated", subject: "client-claimed" },
    { status: "anonymous" },
    "authenticated",
    null,
    undefined,
  ]) {
    await assert.rejects(resolveSession(claim), notASource);
    if (claim !== undefined) {
      await assert.rejects(getShellView(claim), notASource);
    }
  }

  // The page reaches the shell through the application service. A later P3
  // slice may pass a trusted server-owned request/session source explicitly.
  assert.match(read("app/(public)/page.tsx"), /getShellView\(/);
  for (const file of shellApplicationFiles) {
    assert.doesNotMatch(
      read(file),
      /next\/headers|\bcookies\s*\(|\bheaders\s*\(|searchParams|localStorage|sessionStorage|document\.cookie|indexedDB/,
      file,
    );
  }
  for (const file of appModules()) {
    assert.doesNotMatch(
      read(file),
      /localStorage|sessionStorage|document\.cookie|indexedDB/,
      file,
    );
  }
});

test("12. presentation reaches application state only through application modules", () => {
  // DEV-001: the product home page of the owner's UI/UX design replaced the
  // P2 interface-foundation page, so it is no longer a shell file. It keeps
  // the P2-005 session contract: connection() first, the session read once
  // through the trusted server source, and sign-out as the one server action,
  // offered by the site chrome. Its other reads go through application
  // modules and their adapters.
  // DEV-001 release 6 (pass 17b2) re-pin: the home page moved into the
  // app/(public) route group (its address unchanged): every import is one
  // directory deeper, the same modules.
  const page = read("app/(public)/page.tsx");
  assert.deepEqual(importsOf(page), [
    "next",
    "next/server",
    // DEV-001: website & appearance studio: React's node type, the published
    // appearance use case and its adapter, the schema's section resolver,
    // the presentation registry (its validator and the Home section group)
    // and the text slot component.
    "react",
    "../../src/application/appearance.ts",
    // DEV-001: the platform and the site as structured data (production
    // only; the builders, this deployment's context, and the one block).
    "../../src/application/structured-data.ts",
    "../../src/infrastructure/environment/structured-data-context.ts",
    "../../src/presentation/structured-data.tsx",
    // DEV-001 pass 6: the listed attorneys' published photos (pass 5's
    // public photo read), as on the directory.
    "../../src/application/attorney-photo.ts",
    "../../src/application/appearance-schema.ts",
    "../../src/application/discovery.ts",
    "../../src/application/shell.ts",
    "../../src/infrastructure/appearance/appearance-adapter.ts",
    "../../src/infrastructure/discovery/discovery-adapter.ts",
    "../../src/infrastructure/identity/server-session-source.ts",
    "../../src/infrastructure/professional/attorney-photo-adapter.ts",
    // DEV-001 release 6 (pass 17a): the interface's one first-party link.
    "../../src/presentation/app-link.tsx",
    "../../src/presentation/appearance/registry.ts",
    "../../src/presentation/appearance/slot.tsx",
    "../../src/presentation/attorney-card.tsx",
    // DEV-001 pass 6: the design's Home interactions (Home.dc.html): the
    // available-now filter and carousel, and the legal-issue explorer.
    "../../src/presentation/home-available.tsx",
    "../../src/presentation/home-issues.tsx",
    // DEV-001 visual reconciliation: the design's illustrations (the hero
    // image's description, the two ways and the how-it-works steps), static
    // presentation only.
    "../../src/presentation/illustrations.tsx",
    // DEV-001 release 6 (pass 17b2; decision register row 37): the
    // reference's closing questions (fixed copy, static presentation).
    "../../src/presentation/public-pages.tsx",
    "../../src/presentation/site-chrome.tsx",
    "../home-finder.tsx",
    "../sign-in/actions.ts",
    // DEV-001 release 4 (pass 15c): the header's session (a staff member's
    // header offers the staff workspace), from the shell view and the
    // centralized account standing, read on the server (app/site-session.ts).
    "../site-session.ts",
  ]);
  assert.match(page, /\nexport default async function HomePage\(\{/);
  assert.equal(page.split("await connection();").length, 2);
  assert.equal(page.split(`const view = await ${trustedShellView};`).length, 2);
  assert.ok(
    page.indexOf("await connection();") < page.indexOf(trustedShellView),
  );
  assert.equal(page.split(`\n${trustedSessionImport}\n`).length, 2);
  assert.equal(page.split(`\n${sessionEntryImport}\n`).length, 2);
  assert.match(
    page,
    // DEV-001 pass 15c: the header's session from the shell view and, for a
    // signed-in request, the account standing (a staff member's header).
    /<SitePage session=\{await siteSessionFor\(view\)\} signOut=\{signOut\}>/,
  );
  assert.doesNotMatch(page, /["']use (?:client|server)["']/);
  assert.doesNotMatch(codeOf(page), /<form\b/);
  for (const file of shellAppFiles) {
    // Each app module exports only its component (the root layout also its
    // metadata), so no route segment config (dynamic, revalidate, ...) can
    // make Next.js prerender or cache per-request session state. The global
    // stylesheet exports nothing.
    assert.equal(
      codeOf(read(file)).match(/\bexport\b/g)?.length,
      file === globalStylesheet ? undefined : file === "app/layout.tsx" ? 2 : 1,
      file,
    );
    // No server actions: each would be a public POST endpoint.
    assert.doesNotMatch(read(file), /["']use server["']/, file);
    assert.doesNotMatch(read(file), unspacedImport, file);
    for (const specifier of importsOf(read(file))) {
      // Only the root layout loads the global stylesheet, and only the page
      // uses the design system. Authoritative state still reaches app modules
      // through the application layer, except that the page also takes the
      // trusted server session source and the sign-out server action (P2-005)
      // and (MVP-001 S5) the fixed public navigation, which holds only fixed
      // first-party links.
      // DEV-001: website & appearance studio: the root layout also renders
      // the preview loader, the one presentation module it imports.
      if (
        (file === "app/layout.tsx" &&
          (specifier === "./globals.css" ||
            specifier ===
              "../src/presentation/appearance/preview-loader.tsx")) ||
        (file === "app/(public)/page.tsx" &&
          [
            "../src/presentation/design-system.tsx",
            "../src/presentation/public-site.tsx",
            "../src/infrastructure/identity/server-session-source.ts",
            "./sign-in/actions.ts",
          ].includes(specifier))
      ) {
        continue;
      }
      assert.match(
        specifier,
        /^(?:react|next(?:\/[a-z]+)?|\.\.\/src\/application\/[a-z-]+\.ts)$/,
        `${file} imports ${specifier}`,
      );
    }
  }
  // The application layer never depends on presentation or a UI runtime, and
  // the design system never reaches the application layer to infer state: it
  // imports React types and nothing else. Neither is a client or server
  // module.
  for (const file of [...shellApplicationFiles, designSystem]) {
    const source = read(file);
    assert.doesNotMatch(source, /["']use (?:client|server)["']/, file);
    if (file === designSystem) {
      // DEV-001 release 6 (pass 17a): and the interface's one first-party
      // link, GET form and server-action submit button, which import only
      // next/form, next/link, next/navigation, React and react-dom's form
      // status (no application or infrastructure module).
      assert.deepEqual(importsOf(source), ["react", "./app-link.tsx"], file);
      assert.deepEqual(importsOf(read("src/presentation/app-link.tsx")), [
        "next/form",
        "next/link",
        "next/navigation",
        "react",
        "react-dom",
      ]);
      continue;
    }
    for (const specifier of importsOf(source)) {
      assert.match(
        specifier,
        /^\.\/[a-z-]+\.ts$/,
        `${file} imports ${specifier}`,
      );
    }
  }
  // Only the error boundaries, which Next.js requires, are client modules. A
  // directive still applies after leading comments, so it is matched anywhere.
  assert.deepEqual(
    shellAppFiles.filter((file) => /["']use client["']/.test(read(file))),
    ["app/error.tsx", "app/global-error.tsx"],
  );
});

test("13. generic shell contains no feature-specific business logic or records", () => {
  for (const file of [
    ...shellAppFiles,
    ...shellApplicationFiles,
    designSystem,
  ]) {
    // Only the exact approved density token, in the two design-system sources,
    // the exact principal-context declaration, in the Security Shell source,
    // and the exact trusted session source lines, on the page, are set aside;
    // each appears exactly once, and the guards below read everything else.
    const approved = [
      densityVocabulary.get(file) ?? principalContextVocabulary.get(file),
      ...(trustedSourceVocabulary.get(file) ?? []),
    ].filter((entry) => entry !== undefined);
    let source = read(file);
    for (const entry of approved) {
      if (trustedSourceVocabulary.has(file)) {
        assert.equal(source.split(entry).length, 2, `${file}: ${entry}`);
      }
      source = source.replaceAll(entry, " ");
    }
    assert.doesNotMatch(
      source,
      /attorney|lawyer|consultation|referral|intake|booking|payment|payout|ledger|refund|\bfee\b|stripe|\bdaily\b|\bresend\b|supabase|postgres|database|jurisdiction|california|arizona|eligib|bookab|engagement|marketplace|complaint|licen[cs]e/i,
      file,
    );
    assert.doesNotMatch(
      source,
      /\bfetch\s*\(|@[a-z0-9-]+\.[a-z]{2,}|lorem/i,
      file,
    );
    // Identifiers are split into their words first, so FAKE_PROVIDER,
    // mockSession, and sampleView count as well.
    assert.doesNotMatch(
      source
        .replaceAll("_", " ")
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2"),
      /\b(?:demo|fake|mock|sample)\b/i,
      file,
    );
    // Shell code reads no process state, stack traces, or module metadata, so
    // it cannot read configuration or behave differently under these tests.
    assert.doesNotMatch(source, /\bprocess\b|\.stack\b|\bimport\.meta\b/, file);
  }
  // App modules hold no module-level code or data: before the component there
  // is only a directive, imports, a props type, and the layout's metadata.
  for (const file of appModules()) {
    const code = codeOf(read(file));
    const preamble = code
      .slice(0, code.indexOf("export default"))
      .replace(/^"use client";\n/, "")
      .replace(/^import [^;]*;\n/gm, "")
      .replace(/^type \w+ = \{\n[^}]*\};\n/gm, "")
      // DEV-001 pass 6 (PASS6-SPEC §4 row 33): the root metadata's one
      // nested literal is the favicon.
      .replace(
        /^export const metadata: Metadata = \{\n(?:[^{}\n]*\n| {2}icons: \{ icon: \[\{ url: "\/favicon\.svg", type: "image\/svg\+xml" \}\] \},\n)*\};\n/m,
        "",
      );
    assert.equal(preamble.trim(), "", file);
  }
});

test("14. generated Next.js state stays in ignored app-local locations", async () => {
  // next.config.ts runs here too: output goes to dist/ and next dev writes no
  // agent files into the app. MVP-001 D-5 adds exactly one more directive,
  // headers(), which returns the fixed security headers (pinned in full by
  // tests/security-headers.test.mjs). DEV-001 (hosted E2E r116 R2): and
  // exactly one fixed experimental setting, the Server Action body limit of
  // 2 MB (sized against the upload ceilings in
  // tests/dev-001-hosted-e2e-r116.test.mjs), and nothing else under it.
  assert.deepEqual(Reflect.ownKeys(nextConfig), [
    "agentRules",
    "distDir",
    "experimental",
    "headers",
  ]);
  assert.equal(nextConfig.agentRules, false);
  assert.equal(nextConfig.distDir, "dist");
  assert.deepEqual(nextConfig.experimental, {
    serverActions: { bodySizeLimit: "2mb" },
  });
  assert.equal(typeof nextConfig.headers, "function");
  // DEV-001: website & appearance studio: one more fixed rule, the
  // appearance image headers, and (G3, D3 pending owner decision) two more,
  // the studio page frame source and the preview framing rule (all pinned in
  // full by tests/security-headers.test.mjs). DEV-001 pass 5 (Feature 4): one
  // more, the attorney profile photo route's image headers (pinned there too).
  // DEV-001 release 5, pass 16c: one more, the staff document preview
  // route's image headers (pinned there too).
  assert.equal((await nextConfig.headers()).length, 7); // DEV-001
  // Next.js copies every own key of the config, enumerable or not, and runs it
  // in its own process, so the file itself is exactly these four directives
  // and their fixed header values: nothing hidden or conditional on how it is
  // run. MVP-001 S3 admits exactly one value read when the configuration
  // loads: the CSP media-src origin, taken only from the public project URL
  // (the value the build already inlines) when it is exactly a hosted
  // project origin or the local stack loopback origin, and none otherwise
  // (every case pinned in tests/security-headers.test.mjs). MVP-001 S9 admits
  // exactly one more: the CSP frame-src origin, taken only from the
  // server-side ROSUNO_DAILY_DOMAIN setting when it is a strict DNS label, and
  // none otherwise (every case pinned in tests/security-headers.test.mjs). No
  // other environment value is read. DEV-001: website & appearance studio:
  // the fixed appearance image headers and their one rule, exactly the paths
  // the image route answers, which the page rule then leaves out, and (G3,
  // D3 pending owner decision) the two preview framing rules, built on the
  // page policy: frame-src self for the studio page, and
  // frame-ancestors self and SAMEORIGIN for page addresses with exactly
  // rz-preview=1 (every case pinned in tests/security-headers.test.mjs).
  // DEV-001 pass 5 (Feature 4): the page rule also leaves out exactly the
  // paths the profile photo route answers; their own rule, the last one,
  // gives them the image headers. DEV-001 release 5, pass 16c: likewise
  // exactly the paths the staff document preview route answers, and their
  // own rule after the photo's.
  assert.equal(
    codeOf(read("next.config.ts")),
    'import type { NextConfig } from "next";\nconst SUPABASE_ORIGIN =\n  /^(?:https:\\/\\/[a-z]{20}\\.supabase\\.co|http:\\/\\/(?:127\\.0\\.0\\.1|localhost):54321)$/;\n\nfunction mediaSource(url: string | undefined): string {\n  const origin = typeof url === "string" ? url.replace(/\\/$/, "") : "";\n  return SUPABASE_ORIGIN.test(origin) ? origin : "\'none\'";\n}\nconst DAILY_DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;\n\nfunction frameSource(label: string | undefined): string {\n  return typeof label === "string" && DAILY_DOMAIN_LABEL.test(label)\n    ? `https://${label}.daily.co`\n    : "\'none\'";\n}\n\nconst CONTENT_SECURITY_POLICY = [\n  "default-src \'self\'",\n  "script-src \'self\' \'unsafe-inline\'",\n  "style-src \'self\'",\n  "img-src \'self\'",\n  "font-src \'self\'",\n  "connect-src \'self\'",\n  `media-src ${mediaSource(process.env.NEXT_PUBLIC_SUPABASE_URL)}`,\n  `frame-src ${frameSource(process.env.ROSUNO_DAILY_DOMAIN)}`,\n  "object-src \'none\'",\n  "base-uri \'none\'",\n  "form-action \'self\'",\n  "frame-ancestors \'none\'",\n].join("; ");\n\nconst TRANSPORT_SECURITY = {\n  key: "Strict-Transport-Security",\n  value: "max-age=31536000; includeSubDomains",\n};\n\nconst SECURITY_HEADERS = [\n  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },\n  { key: "X-Frame-Options", value: "DENY" },\n  { key: "Referrer-Policy", value: "same-origin" },\n  { key: "X-Content-Type-Options", value: "nosniff" },\n  TRANSPORT_SECURITY,\n];\nconst ASSET_HEADERS = [\n  {\n    key: "Content-Security-Policy",\n    value: "default-src \'none\'; frame-ancestors \'none\'; sandbox",\n  },\n  { key: "X-Frame-Options", value: "DENY" },\n  { key: "Referrer-Policy", value: "same-origin" },\n  { key: "X-Content-Type-Options", value: "nosniff" },\n  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },\n  TRANSPORT_SECURITY,\n];\nconst PREVIEW_FRAMING_RULES = [\n  {\n    source: "/staff/appearance",\n    headers: [\n      {\n        key: "Content-Security-Policy",\n        value: CONTENT_SECURITY_POLICY.replace(\n          /frame-src [^;]+/,\n          "frame-src \'self\'",\n        ),\n      },\n    ],\n  },\n  {\n    source: "/((?!auth/confirm$|appearance/).*)",\n    has: [{ type: "query" as const, key: "rz-preview", value: "1" }],\n    headers: [\n      {\n        key: "Content-Security-Policy",\n        value: CONTENT_SECURITY_POLICY.replace(\n          "frame-ancestors \'none\'",\n          "frame-ancestors \'self\'",\n        ),\n      },\n      { key: "X-Frame-Options", value: "SAMEORIGIN" },\n    ],\n  },\n];\nconst NOT_INDEXED_CLASSES: readonly string[] = ["development", "staging"];\nconst NOT_INDEXED_RULES = NOT_INDEXED_CLASSES.includes(\n  process.env.ROSUNO_ENVIRONMENT_CLASS ?? "",\n)\n  ? [\n      {\n        source: "/:path*",\n        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],\n      },\n    ]\n  : [];\n\nconst nextConfig: NextConfig = {\n  agentRules: false,\n  distDir: "dist",\n  experimental: {\n    serverActions: {\n      bodySizeLimit: "2mb",\n    },\n  },\n  async headers() {\n    return [\n      {\n        source:\n          "/((?!auth/confirm$|appearance/assets/[^/]+$|attorneys/[^/]+/photo/[^/]+$|staff/verification/documents/[^/]+/preview$).*)",\n        headers: SECURITY_HEADERS,\n      },\n      { source: "/auth/confirm", headers: [TRANSPORT_SECURITY] },\n      { source: "/appearance/assets/:asset", headers: ASSET_HEADERS },\n      ...PREVIEW_FRAMING_RULES,\n      {\n        source: "/attorneys/:attorney/photo/:asset",\n        headers: ASSET_HEADERS,\n      },\n      {\n        source: "/staff/verification/documents/:resource/preview",\n        headers: ASSET_HEADERS,\n      },\n      ...NOT_INDEXED_RULES,\n    ];\n  },\n};\n\nexport default nextConfig;\n',
  );
  // DEV-001 pass 7 (PASS6-SPEC §5, PASS3 N-P2): and exactly one more, the
  // configured environment class, which adds only the non-production
  // crawler header for exactly "development" or "staging" (every case
  // pinned in tests/security-headers.test.mjs); it changes no security
  // header.
  assert.deepEqual(read("next.config.ts").match(/process\.env\.\w+/g), [
    "process.env.NEXT_PUBLIC_SUPABASE_URL",
    "process.env.ROSUNO_DAILY_DOMAIN",
    "process.env.ROSUNO_ENVIRONMENT_CLASS",
  ]);
  // Next.js loads next.config.js or next.config.mjs ahead of next.config.ts,
  // so no other config file may exist beside it.
  assert.deepEqual(
    readdirSync(appRoot).filter((entry) => /^next\.config\./.test(entry)),
    ["next.config.ts"],
  );
  // The root .gitignore, which Prettier also reads, already ignores dist.
  assert.ok(lines(read(".gitignore", repositoryRoot)).includes("dist"));
  const ignored = lines(read(".gitignore"));
  for (const entry of ["dist/", ".next/", "next-env.d.ts"]) {
    assert.ok(ignored.includes(entry), entry);
  }
  // next build and next dev rewrite the committed tsconfig.json unless it
  // already sets each option Next.js suggests (to any value), holds each value
  // Next.js requires, enables its plugin, has an exclude list, and includes
  // the generated route types.
  const tsconfig = JSON.parse(read("tsconfig.json"));
  const options = tsconfig.compilerOptions;
  for (const option of [
    "target",
    "lib",
    "allowJs",
    "skipLibCheck",
    "strict",
    "noEmit",
    "incremental",
  ]) {
    assert.ok(Object.hasOwn(options, option), option);
  }
  for (const [option, value] of Object.entries({
    module: "esnext",
    esModuleInterop: true,
    moduleResolution: "bundler",
    resolveJsonModule: true,
    jsx: "react-jsx",
  })) {
    assert.equal(options[option], value, option);
  }
  assert.ok(
    options.isolatedModules === true || options.verbatimModuleSyntax === true,
  );
  assert.ok(options.plugins?.some((plugin) => plugin.name === "next"));
  assert.ok(Object.hasOwn(tsconfig, "exclude"));
  for (const entry of ["dist/types/**/*.ts", "dist/dev/types/**/*.ts"]) {
    assert.ok(tsconfig.include.includes(entry), entry);
  }
});

test("15. the P2-owned tests and modules need only their established imports", () => {
  const testFiles = shellTestFiles;
  assert.ok(testFiles.length > 0);
  for (const file of [
    ...testFiles,
    "next.config.ts",
    ...shellApplicationFiles,
    designSystem,
  ]) {
    const source = read(file);
    // No dynamic loading or re-export can reach a package.
    assert.doesNotMatch(
      source,
      /\bimport\s*\(|\brequire\s*\(|\bcreate[R]equire\b|^\s*export\s*(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s/m,
      file,
    );
    assert.doesNotMatch(source, unspacedImport, file);
    const allowed = file.startsWith("tests/")
      ? /^(?:node:[a-z/]+|\.\.\/next\.config\.ts|\.\.\/src\/application\/[a-z-]+\.ts)$/
      : file === "next.config.ts"
        ? /^next$/
        : file === designSystem
          ? // DEV-001 release 6 (pass 17a): and the first-party link.
            /^(?:react|\.\/app-link\.tsx)$/
          : /^\.\/[a-z-]+\.ts$/;
    for (const specifier of importsOf(source)) {
      assert.match(specifier, allowed, `${file} imports ${specifier}`);
    }
  }
  // next.config.ts imports only a type, which type stripping removes.
  assert.equal(read("next.config.ts").match(/^import /gm)?.length, 1);
  assert.match(
    read("next.config.ts"),
    /^import type \{ NextConfig \} from "next";$/m,
  );
  // The design system's only import statements are a type import from React
  // and (DEV-001 release 6, pass 17a) the first-party link.
  assert.equal(read(designSystem).match(/^import /gm)?.length, 2);
  assert.match(
    read(designSystem),
    /^import type \{ [A-Za-z, ]+ \} from "react";$/m,
  );
  assert.match(
    read(designSystem),
    /^import \{\n {2}ActionDestination,\n {2}AppForm,\n {2}AppLink,\n {2}FormSubmit,\n\} from "\.\/app-link\.tsx";$/m,
  );
});
