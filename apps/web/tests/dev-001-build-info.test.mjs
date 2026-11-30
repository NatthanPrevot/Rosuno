// DEV-001 (AUT-1 S2 step 4): the gated build-info route answers the deployed
// commit only on Staging or development and only from a well-formed build
// output file; production, an unset class, a missing file and any malformed
// content answer nothing. DEV-001 pass 6: it also answers a digest of the
// deployed source files, which equals the digest of a clean checkout.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  computeSourceDigest,
  readBuildCommit,
  readSourceDigest,
  repositoryRootOf,
} from "../src/infrastructure/environment/build-commit.ts";

const SHA = "c69209553f0cdf3f6d84b11d68795347754b1c91";

function buildDirectory(content, build = ".next") {
  const directory = mkdtempSync(join(tmpdir(), "rosuno-build-info-"));
  if (content !== undefined) {
    mkdirSync(join(directory, build));
    writeFileSync(join(directory, build, "rosuno-build-commit"), content);
  }
  return directory;
}

test("BI-1. staging and development answer the commit from a well-formed file", async () => {
  for (const configuredClass of ["staging", "development"]) {
    // DEV-001 pass 6: the configured build directory dist/ (next.config.ts
    // distDir) is read as well as .next/.
    for (const build of [".next", "dist"]) {
      assert.equal(
        await readBuildCommit(
          configuredClass,
          buildDirectory(`${SHA}\n`, build),
        ),
        SHA,
      );
      assert.equal(
        await readBuildCommit(configuredClass, buildDirectory(SHA, build)),
        SHA,
      );
    }
  }
});

test("BI-1b. dist/ wins over .next/, and a malformed dist/ file is not bypassed", async () => {
  const OTHER = "0123456789abcdef0123456789abcdef01234567";
  const both = buildDirectory(SHA, "dist");
  mkdirSync(join(both, ".next"));
  writeFileSync(join(both, ".next", "rosuno-build-commit"), OTHER);
  assert.equal(await readBuildCommit("staging", both), SHA);
  const malformed = buildDirectory("not a commit", "dist");
  mkdirSync(join(malformed, ".next"));
  writeFileSync(join(malformed, ".next", "rosuno-build-commit"), OTHER);
  assert.equal(await readBuildCommit("staging", malformed), null);
});

test("BI-2. production, an unset or unknown class answer nothing", async () => {
  const directory = buildDirectory(`${SHA}\n`);
  for (const configuredClass of [
    "production",
    undefined,
    null,
    "",
    "Staging",
    "staging ",
  ]) {
    assert.equal(await readBuildCommit(configuredClass, directory), null);
  }
});

test("BI-3. a missing or malformed file answers nothing", async () => {
  assert.equal(await readBuildCommit("staging", buildDirectory()), null);
  for (const content of [
    "",
    SHA.slice(0, 39),
    `${SHA}0`,
    SHA.toUpperCase(),
    `${SHA}\n\n`,
    ` ${SHA}`,
    `${SHA}\r\n`,
    `${SHA}\nextra`,
  ]) {
    assert.equal(
      await readBuildCommit("staging", buildDirectory(content)),
      null,
      JSON.stringify(content),
    );
  }
});

test("BI-4. the route reads nothing of the request and answers uncacheable", () => {
  const route = readFileSync(
    new URL("../app/build-info/route.ts", import.meta.url),
    "utf8",
  )
    .split("\n")
    .filter((line) => !line.startsWith("//"))
    .join("\n");
  assert.deepEqual(
    [
      ...route.matchAll(/^export (?:async function|function|const) (\w+)/gm),
    ].map((m) => m[1]),
    ["dynamic", "GET"],
  );
  assert.doesNotMatch(
    route,
    /request|cookies|next\/headers|searchParams|console|ROSUNO_STAGING_ACCESS_GATE|staging-access-gate|createClient/,
  );
  assert.match(route, /"cache-control": "no-store, max-age=0"/);
  // DEV-001 pass 6: the 404 depends on the configured class only (the source
  // digest is null outside staging and development); the body names exactly
  // the commit, the source digest and the file count.
  assert.match(
    route,
    /const source = readSourceDigest\(configuredClass\);\n  if \(source === null\) \{\n    return new Response\(null, \{ status: 404, headers: HEADERS \}\);\n  \}/,
  );
  assert.equal([...route.matchAll(/new Response\(/g)].length, 2);
  assert.match(
    route,
    /JSON\.stringify\(\{\n      commit,\n      source_sha256: digest\.sha256,\n      source_files: digest\.files,\n    \}\)/,
  );
});

test("BI-5. the source digest is answered only on staging and development", async () => {
  for (const configuredClass of [
    "production",
    undefined,
    null,
    "",
    "Staging",
  ]) {
    assert.equal(readSourceDigest(configuredClass, "/nowhere/apps/web"), null);
  }
  assert.equal(repositoryRootOf("/srv/rosuno/apps/web"), "/srv/rosuno");
  assert.equal(repositoryRootOf("/srv/rosuno"), null);
  assert.equal(repositoryRootOf("/srv/rosuno/apps/website"), null);
});

function independentDigest(root) {
  // Tracked regular files only (modes 100644 and 100755), in UTF-8 byte order,
  // hashed from the working tree: what a clean checkout of HEAD deploys.
  const roots = [
    "apps/web/app",
    "apps/web/src",
    "apps/web/public",
    "supabase/migrations",
  ];
  const files = [
    "apps/web/next.config.ts",
    "apps/web/proxy.ts",
    "apps/web/package.json",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
  ];
  const listed = execFileSync(
    "git",
    ["ls-files", "-s", "-z", "--", ...roots, ...files],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => {
      const [meta, path] = line.split("\t");
      return { mode: meta.split(" ")[0], path };
    })
    .filter(({ mode }) => mode === "100644" || mode === "100755")
    .map(({ path }) => path)
    .filter((path) => existsSync(join(root, path)))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const outer = createHash("sha256");
  for (const path of listed) {
    const inner = createHash("sha256")
      .update(readFileSync(join(root, path)))
      .digest("hex");
    outer.update(`${path}\0${inner}\n`);
  }
  return { sha256: outer.digest("hex"), files: listed.length };
}

test("BI-6. the deployed source digest of this checkout equals the digest of its tracked files", async () => {
  const root = new URL("../../..", import.meta.url).pathname;
  const expected = independentDigest(root);
  assert.ok(expected.files > 400, `files: ${expected.files}`);
  const actual = await computeSourceDigest(root);
  assert.deepEqual(actual, expected);
  assert.match(actual.sha256, /^[0-9a-f]{64}$/);
  // Memoised per process, from the repository root two levels above apps/web.
  const first = await readSourceDigest("staging", join(root, "apps", "web"));
  assert.deepEqual(first, expected);
  assert.equal(
    readSourceDigest("development", "/elsewhere"),
    readSourceDigest("staging", join(root, "apps", "web")),
  );
});

test("BI-7. symbolic links and files outside the roots are ignored; order is by path", async () => {
  const root = mkdtempSync(join(tmpdir(), "rosuno-source-digest-"));
  assert.deepEqual(await computeSourceDigest(root), {
    sha256: null,
    files: 0,
  });
  mkdirSync(join(root, "apps", "web", "app", "b"), { recursive: true });
  mkdirSync(join(root, "supabase", "migrations"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  writeFileSync(join(root, "apps", "web", "app", "b", "page.tsx"), "B");
  writeFileSync(join(root, "apps", "web", "app", "a.tsx"), "A");
  writeFileSync(join(root, "supabase", "migrations", "1.sql"), "S");
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, "elsewhere", "secret.txt"), "never");
  symlinkSync(
    join(root, "elsewhere", "secret.txt"),
    join(root, "apps", "web", "app", "link.tsx"),
  );
  symlinkSync(join(root, "elsewhere"), join(root, "apps", "web", "src"));
  assert.ok(lstatSync(join(root, "apps", "web", "src")).isSymbolicLink());
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const expected = createHash("sha256")
    .update(`apps/web/app/a.tsx\0${sha("A")}\n`)
    .update(`apps/web/app/b/page.tsx\0${sha("B")}\n`)
    .update(`package.json\0${sha("{}")}\n`)
    .update(`supabase/migrations/1.sql\0${sha("S")}\n`)
    .digest("hex");
  assert.deepEqual(await computeSourceDigest(root), {
    sha256: expected,
    files: 4,
  });
});
