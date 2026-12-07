// DEV-001 release 6 staging fixes: the server/client module boundary.
//
// A module that begins with the "use client" directive is a client boundary.
// When server code (any module without that directive) imports it, the
// server receives client references, never the module's real values: a
// component reference renders, but an array, an object, a constant or a
// helper function is only a placeholder on the server, so calling
// STUDIO_TABS.find(...) throws "find is not a function" at render time
// (hosted Staging, release 6: every request to /attorney/professional
// failed). The development screenshots and the fixture tests did not see it,
// because they never render a page through the React Server Components
// bundler that swaps the values for references.
//
// This source check keeps the whole class out: every runtime binding a
// server module takes from a "use client" module, by a named import, a
// default import, a namespace import, a re-export or a destructured dynamic
// import, must be a React component the client module itself declares
// (a PascalCase function, or a PascalCase const bound to a function, memo or
// forwardRef). Shared values live in a plain module both sides import.
// Type-only imports are erased and always allowed.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = /\.(?:ts|tsx)$/;

function sourcesUnder(directory) {
  const root = join(webRoot, directory);
  return readdirSync(root, { recursive: true })
    .map((entry) => join(root, String(entry)))
    .filter(
      (path) =>
        SOURCE.test(path) && !path.endsWith(".d.ts") && statSync(path).isFile(),
    );
}

const files = [
  ...sourcesUnder("app"),
  ...sourcesUnder("src"),
  join(webRoot, "proxy.ts"),
];
const cache = new Map();

function sourceOf(path) {
  if (!cache.has(path)) cache.set(path, readFileSync(path, "utf8"));
  return cache.get(path);
}

// The module's first statement, after comments and blank lines.
function leadingDirectiveOf(source) {
  const rest = source.replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  const match = /^(["'])(use client|use server)\1/.exec(rest);
  return match ? match[2] : null;
}

const isClientModule = (path) =>
  leadingDirectiveOf(sourceOf(path)) === "use client";

// Comments removed, strings kept (specifiers are strings).
function withoutComments(source) {
  return source.replace(
    /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (whole, string) => string ?? "",
  );
}

function resolveSpecifier(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  const target = resolve(dirname(from), specifier);
  return SOURCE.test(target) ? target : null;
}

// Runtime bindings of an import or export clause: [{ imported, local }].
function namedBindingsOf(list) {
  return list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^type\s/.test(part))
    .map((part) => {
      const [imported, local] = part.split(/\s+as\s+/);
      return { imported: imported.trim(), local: (local ?? imported).trim() };
    });
}

// Every runtime binding the module takes from another module.
function runtimeImportsOf(path) {
  const source = withoutComments(sourceOf(path));
  const found = [];
  const statement =
    /(?:^|[\n;])\s*(import|export)\s+(?!type\s)([\w$\s{},*]*?)\s*from\s*(["'])([^"']+)\3/g;
  for (const match of source.matchAll(statement)) {
    const [, keyword, clause, , specifier] = match;
    const target = resolveSpecifier(path, specifier);
    if (target === null) continue;
    const braces = /\{([^}]*)\}/.exec(clause);
    for (const binding of braces ? namedBindingsOf(braces[1]) : []) {
      found.push({ target, imported: binding.imported, local: binding.local });
    }
    const outside = clause.replace(/\{[^}]*\}/, "").trim();
    const namespace = /\*\s*(?:as\s+([A-Za-z_$][\w$]*))?/.exec(outside);
    if (namespace) {
      found.push({ target, imported: "*", local: namespace[1] ?? "*" });
    } else if (keyword === "import") {
      const defaultName = /^([A-Za-z_$][\w$]*)/.exec(outside);
      if (defaultName) {
        found.push({ target, imported: "default", local: defaultName[1] });
      }
    }
  }
  const dynamic = /\{([^}]*)\}\s*=\s*await\s+import\(\s*(["'])([^"']+)\2\s*\)/g;
  for (const match of source.matchAll(dynamic)) {
    const target = resolveSpecifier(path, match[3]);
    if (target === null) continue;
    for (const part of match[1].split(",")) {
      const [imported, local] = part.split(":").map((value) => value.trim());
      if (imported) found.push({ target, imported, local: local ?? imported });
    }
  }
  const bare = /(?:^|[^\w$.])import\(\s*(["'])([^"']+)\1\s*\)/g;
  for (const match of source.matchAll(bare)) {
    const target = resolveSpecifier(path, match[2]);
    if (target === null) continue;
    const before = source.slice(Math.max(0, match.index - 200), match.index);
    if (!/\{[^}]*\}\s*=\s*await\s*$/.test(before)) {
      found.push({ target, imported: "*", local: "import()" });
    }
  }
  return found;
}

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const isPascal = (name) => PASCAL.test(name) && /[a-z]/.test(name);
const COMPONENT_VALUE =
  /^(?::[^=]+)?=\s*(?:\(|async\s*\(|function\b|(?:React\.)?(?:memo|forwardRef|lazy)\s*\()/;

// Whether `name`, exported by the module at `path`, is a React component the
// module declares (or re-exports from where one is declared).
function isComponentExport(path, name, seen = new Set()) {
  const key = `${path}#${name}`;
  if (seen.has(key)) return false;
  seen.add(key);
  const source = withoutComments(sourceOf(path));
  if (name === "default") {
    const declaration =
      /export\s+default\s+(?:async\s+)?function\s*([A-Za-z_$][\w$]*)?\s*\(/.exec(
        source,
      );
    if (declaration) return declaration[1] ? isPascal(declaration[1]) : true;
    const reference = /export\s+default\s+([A-Za-z_$][\w$]*)\s*;/.exec(source);
    return reference ? isLocalComponent(path, reference[1], seen) : false;
  }
  if (!isPascal(name)) return false;
  const declared = new RegExp(
    `export\\s+(?:async\\s+)?function\\s+${name}\\s*[(<]`,
  );
  if (declared.test(source)) return true;
  const constant = new RegExp(`export\\s+const\\s+${name}\\s*([^\\n]*)`);
  const constMatch = constant.exec(source);
  if (constMatch) return COMPONENT_VALUE.test(constMatch[1]);
  for (const match of source.matchAll(
    /export\s+(?!type\s)\{([^}]*)\}\s*(?:from\s*(["'])([^"']+)\2)?/g,
  )) {
    for (const binding of namedBindingsOf(match[1])) {
      if (binding.local !== name) continue;
      if (match[3]) {
        const target = resolveSpecifier(path, match[3]);
        return (
          target !== null && isComponentExport(target, binding.imported, seen)
        );
      }
      return isLocalComponent(path, binding.imported, seen);
    }
  }
  return false;
}

function isLocalComponent(path, local, seen) {
  if (!isPascal(local)) return false;
  const source = withoutComments(sourceOf(path));
  if (
    new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${local}\\s*[(<]`).test(
      source,
    )
  ) {
    return true;
  }
  const constMatch = new RegExp(
    `(?:^|\\n)\\s*const\\s+${local}\\s*([^\\n]*)`,
  ).exec(source);
  if (constMatch) return COMPONENT_VALUE.test(constMatch[1]);
  const imported = runtimeImportsOf(path).find(
    (entry) => entry.local === local,
  );
  return imported
    ? isComponentExport(imported.target, imported.imported, seen)
    : false;
}

function boundaryViolations() {
  const violations = [];
  for (const path of files) {
    if (isClientModule(path)) continue;
    for (const entry of runtimeImportsOf(path)) {
      if (!files.includes(entry.target) || !isClientModule(entry.target)) {
        continue;
      }
      if (
        entry.imported === "*" ||
        !isComponentExport(entry.target, entry.imported)
      ) {
        violations.push(
          `${relative(webRoot, path)} takes ${entry.imported === "*" ? `the namespace (${entry.local})` : `"${entry.imported}"`} from the client module ${relative(webRoot, entry.target)}`,
        );
      }
    }
  }
  return violations;
}

test("the scan sees the client modules and the server modules", () => {
  const clients = files.filter(isClientModule);
  assert.ok(clients.length > 50, `${clients.length} client modules`);
  assert.ok(files.length - clients.length > 200);
  assert.ok(
    isClientModule(
      join(webRoot, "app/attorney/professional/profile-studio.tsx"),
    ),
  );
  assert.equal(
    isClientModule(join(webRoot, "app/attorney/professional/page.tsx")),
    false,
  );
});

test("server modules take only React components from client modules", () => {
  assert.deepEqual(boundaryViolations(), []);
});

test("the check recognises components and refuses shared values", () => {
  const studio = join(webRoot, "app/attorney/professional/profile-studio.tsx");
  assert.equal(isComponentExport(studio, "ProfileStudio"), true);
  assert.equal(isComponentExport(studio, "STUDIO_TABS"), false);
  assert.equal(isComponentExport(studio, "NotExported"), false);
  const imports = runtimeImportsOf(
    join(webRoot, "app/attorney/professional/page.tsx"),
  );
  const fromStudio = imports.filter((entry) => entry.target === studio);
  assert.deepEqual(
    fromStudio.map((entry) => entry.imported),
    ["ProfileStudio"],
  );
});

test("the profile page reads the studio tabs from the shared module", () => {
  const page = sourceOf(join(webRoot, "app/attorney/professional/page.tsx"));
  assert.match(page, /from "\.\/studio-tabs\.ts"/);
  const shared = sourceOf(
    join(webRoot, "app/attorney/professional/studio-tabs.ts"),
  );
  assert.equal(leadingDirectiveOf(shared), null);
  assert.match(shared, /export const STUDIO_TABS/);
});
