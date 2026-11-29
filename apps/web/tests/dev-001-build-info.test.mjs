// DEV-001 (AUT-1 S2 step 4): the gated build-info route answers the deployed
// commit only on Staging or development and only from a well-formed build
// output file; production, an unset class, a missing file and any malformed
// content answer nothing.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readBuildCommit } from "../src/infrastructure/environment/build-commit.ts";

const SHA = "c69209553f0cdf3f6d84b11d68795347754b1c91";

function buildDirectory(content) {
  const directory = mkdtempSync(join(tmpdir(), "rosuno-build-info-"));
  if (content !== undefined) {
    mkdirSync(join(directory, ".next"));
    writeFileSync(join(directory, ".next", "rosuno-build-commit"), content);
  }
  return directory;
}

test("BI-1. staging and development answer the commit from a well-formed file", async () => {
  for (const configuredClass of ["staging", "development"]) {
    assert.equal(
      await readBuildCommit(configuredClass, buildDirectory(`${SHA}\n`)),
      SHA,
    );
    assert.equal(
      await readBuildCommit(configuredClass, buildDirectory(SHA)),
      SHA,
    );
  }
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
});
