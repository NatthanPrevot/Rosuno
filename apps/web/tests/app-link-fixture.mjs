// DEV-001 release 6 (pass 17a): the interface's one first-party link
// (src/presentation/app-link.tsx) for the tests that transpile and render
// presentation modules and pages with the installed React server renderer.
//
// next/link and next/navigation are resolved by the Next.js bundler, not by
// Node, so they are stood in here exactly as the server renders them for a
// first load: a Link renders its anchor with the attributes the caller
// passed, in the caller's order (its own props prefetch, scroll and replace
// are not attributes; the real next/link sets href after the others, which
// only reorders attributes),
// the link status is idle (no pending mark is drawn), and the router is a
// stand-in whose prefetches are recorded. The link module itself is the
// real one, transpiled, so its rule for which addresses stay plain anchors
// is the one under test. Everything is written to the caller's temporary
// directory only.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const appRoot = new URL("../", import.meta.url);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");

export const APP_LINK_SOURCE = "src/presentation/app-link.tsx";

// The prefetches the stand-in router was asked for, in order.
export const prefetched = [];

const NEXT_LINK = `import { jsx, jsxs } from "${jsxRuntime}";
export default function Link({ prefetch, scroll, replace, ...rest }) {
  return Array.isArray(rest.children) ? jsxs("a", rest) : jsx("a", rest);
}
export function useLinkStatus() {
  return { pending: false };
}
`;

// next/form renders its form with the caller's attributes; it never sends a
// method (a GET form by the HTML default).
const NEXT_FORM = `import { jsx, jsxs } from "${jsxRuntime}";
export default function Form({ prefetch, scroll, replace, ...rest }) {
  return Array.isArray(rest.children) ? jsxs("form", rest) : jsx("form", rest);
}
`;

const NEXT_NAVIGATION = `import { prefetched } from "${import.meta.url}";
const router = Object.freeze({
  prefetch: (href) => prefetched.push(href),
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
});
export function useRouter() {
  return router;
}
export function usePathname() {
  return null;
}
`;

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

// Writes the link module (and its two stand-ins) into the directory and
// returns the module's file URL, for the "./app-link.tsx" specifier of the
// modules that import it. Its own imports must be exactly these.
export function writeAppLink(directory) {
  const local = (name) => pathToFileURL(join(directory, name)).href;
  writeFileSync(join(directory, "app-link-next-link.mjs"), NEXT_LINK);
  writeFileSync(join(directory, "app-link-next-form.mjs"), NEXT_FORM);
  writeFileSync(
    join(directory, "app-link-next-navigation.mjs"),
    NEXT_NAVIGATION,
  );
  const targets = {
    "next/form": local("app-link-next-form.mjs"),
    "next/link": local("app-link-next-link.mjs"),
    "next/navigation": local("app-link-next-navigation.mjs"),
    react,
    "react-dom": import.meta.resolve("react-dom"),
    "react/jsx-runtime": jsxRuntime,
  };
  const seen = new Set();
  const code = transpile(
    readFileSync(new URL(APP_LINK_SOURCE, appRoot), "utf8"),
    "app-link.tsx",
  ).replace(/(\bfrom\s+|\bimport\s+)"([^"]+)"/g, (_m, keyword, specifier) => {
    assert.ok(Object.hasOwn(targets, specifier), specifier);
    seen.add(specifier);
    return `${keyword}"${targets[specifier]}"`;
  });
  assert.deepEqual([...seen].sort(), Object.keys(targets).sort());
  writeFileSync(join(directory, "app-link.mjs"), code);
  return local("app-link.mjs");
}

// The stand-in next/navigation the link module uses, for a module under test
// that also asks the router (written by writeAppLink).
export function appLinkNavigation(directory) {
  return pathToFileURL(join(directory, "app-link-next-navigation.mjs")).href;
}

// DEV-001 release 6 staging fixes (r6fix-2): the signed-in areas' line icon
// (src/presentation/stroke-icon.tsx), the real module transpiled, for the
// modules that import it. Writes it into the directory and returns its file
// URL. Its own imports must be exactly these.
export const STROKE_ICON_SOURCE = "src/presentation/stroke-icon.tsx";

export function writeStrokeIcon(directory) {
  const seen = new Set();
  const code = transpile(
    readFileSync(new URL(STROKE_ICON_SOURCE, appRoot), "utf8"),
    "stroke-icon.tsx",
  ).replace(/(\bfrom\s+|\bimport\s+)"([^"]+)"/g, (_m, keyword, specifier) => {
    assert.equal(specifier, "react/jsx-runtime");
    seen.add(specifier);
    return `${keyword}"${jsxRuntime}"`;
  });
  assert.deepEqual([...seen], ["react/jsx-runtime"]);
  const file = join(directory, "stroke-icon.mjs");
  writeFileSync(file, code);
  return pathToFileURL(file).href;
}
