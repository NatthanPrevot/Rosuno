// DEV-001: essential SEO and shareable profiles.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { resolveListedProfilePaths } from "../src/application/discovery.ts";
import { publicOriginOf } from "../src/infrastructure/environment/public-origin.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("SEO-1. the public origin is an https origin and nothing else", () => {
  assert.equal(
    publicOriginOf("https://rosuno.example").href,
    "https://rosuno.example/",
  );
  assert.equal(
    publicOriginOf("http://localhost:3111").origin,
    "http://localhost:3111",
  );
  for (const bad of [
    undefined,
    "",
    " https://rosuno.example",
    "http://rosuno.example",
    "https://rosuno.example/path",
    "https://rosuno.example/?q=1",
    "https://rosuno.example/#x",
    "https://user:pw@rosuno.example",
    "not a url",
  ]) {
    assert.equal(publicOriginOf(bad), null, String(bad));
  }
});

const J1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const A = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const rows = (list) => ({ kind: "rows", rows: list });
const filterRow = { filter_kind: "jurisdiction", id: J1, code: "AZ", name: "Arizona" };
const directoryRow = (position, n) => ({
  display_position: position,
  attorney_id: A(n),
  display_name: `Attorney ${n}`,
  headline: null,
  years_experience: 5,
  practice_areas: ["Family law"],
  available_now: false,
  has_scheduled_availability: true,
  more_after: false,
});

test("SEO-2. the sitemap lists exactly the attorneys the directory lists, page by page, and stops when a read fails", async () => {
  const pages = [];
  const reads = {
    filters: async () => rows([filterRow]),
    directory: async (input) => {
      pages.push(input.page);
      if (input.page === 1) {
        return rows(
          Array.from({ length: 20 }, (_, i) => directoryRow(i + 1, i + 1)),
        );
      }
      if (input.page === 2) {
        return rows([directoryRow(21, 21)]);
      }
      return { kind: "unreadable" };
    },
  };
  const paths = await resolveListedProfilePaths({ reads: async () => reads });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(paths.length, 21);
  assert.equal(paths[0], `/attorneys/${A(1)}?jurisdiction=${J1}`);
  // Nothing is invented when the catalog cannot be read.
  assert.deepEqual(
    await resolveListedProfilePaths({
      reads: async () => ({
        ...reads,
        filters: async () => ({ kind: "unreadable" }),
      }),
    }),
    [],
  );
  assert.deepEqual(
    await resolveListedProfilePaths({ reads: async () => null }),
    [],
  );
});

test("SEO-3. the sitemap is production-only, the profile names itself canonically, and the profile offers Share", () => {
  const sitemap = read("app/sitemap.ts");
  assert.match(sitemap, /configuredClass !== "production"/);
  assert.match(sitemap, /origin === null/);
  const page = read("app/(public)/attorneys/[attorney]/page.tsx");
  assert.match(page, /alternates: \{ canonical \}/);
  assert.match(page, /metadataBase: configuredPublicOrigin\(\)/);
  assert.match(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
    /<ShareProfile/,
  );
  const share = read("src/presentation/share-profile.tsx");
  assert.match(share, /navigator\.share/);
  assert.match(share, /navigator\.clipboard\.writeText/);
  assert.match(share, /AbortError/);
});
