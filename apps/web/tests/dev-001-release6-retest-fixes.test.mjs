// DEV-001 release 6 staging fixes: the application side of the local retest
// r6fix-2's batch-1 defects (fixture-only checks with synthetic data). The
// database side (D5's current email, one unexpected refund exception per
// provider refund) is proven by
// tests/dev-001-release6-staging-fixes-db-proof.mjs (MIG-14, D5-2, REF-4);
// D5's page field is pinned by tests/dev-001-release6-pass18c.test.mjs and
// tests/dev-001-release6-staging-fixes.test.mjs.
// - CSP: the line icons of the signed-in areas' Server Components are drawn
//   by one Client Component from plain data, so no part of an <svg> is
//   streamed on its own in a hidden <svg style="display:none"> container
//   (blocked by style-src 'self', which stays as it is). The markup is the
//   same as the inline icons it replaces.
// - Stale lists: a staff change that removes the item from its own list
//   refreshes the list, and its form announces "Recorded" to the page first.
// - F16: a Request that never reached the attorney says so on its timeline.

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { writeStrokeIcon } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const directory = mkdtempSync(join(tmpdir(), "rosuno-retest-"));
after(() => rmSync(directory, { recursive: true, force: true }));

const isClientModule = (source) => /^\s*"use client";/.test(source);

function tsxFiles(path) {
  const root = fileURLToPath(new URL(path, appRoot));
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (name.endsWith(".tsx")) {
        found.push(relative(fileURLToPath(appRoot), full));
      }
    }
  };
  walk(root);
  return found.sort();
}

test("CSP-1. StrokeIcon is a Client Component that draws exactly the markup of the inline icons it replaces (with and without rounded joins and aria-hidden, a class, paths, circles and rounded rectangles) and no inline style", async () => {
  const source = read("src/presentation/stroke-icon.tsx");
  assert.ok(isClientModule(source));
  assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, ""), /\bstyle\b/);
  const { StrokeIcon } = await import(writeStrokeIcon(directory));
  const render = (props) =>
    renderToStaticMarkup(createElement(StrokeIcon, props));
  assert.equal(
    render({ size: 14, strokeWidth: "2", shapes: [{ d: "m15 6-6 6 6 6" }] }),
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"></path></svg>',
  );
  assert.equal(
    render({
      size: 15,
      strokeWidth: "2",
      join: false,
      shapes: [{ cx: 11, cy: 11, r: 7 }, { d: "M20 20l-3.5-3.5" }],
    }),
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>',
  );
  assert.equal(
    render({
      className: "cux-ico",
      size: 15,
      strokeWidth: "1.8",
      hidden: false,
      shapes: [
        { x: 3, y: 6, width: 13, height: 12, rx: 2.5 },
        { d: "m16 10 5-3v10l-5-3" },
      ],
    }),
    '<svg class="cux-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2.5"></rect><path d="m16 10 5-3v10l-5-3"></path></svg>',
  );
});

test("CSP-2. no Server Component of the signed-in areas (the staff, attorney, client and account pages and the presentation modules they draw) writes an <svg> of its own: each icon is a StrokeIcon; the policy keeps style-src 'self' without 'unsafe-inline' or a hash", () => {
  const presentation = [
    "src/presentation/staff-workspace.tsx",
    "src/presentation/staff-record.tsx",
    "src/presentation/attorney-workspace.tsx",
    "src/presentation/client-account.tsx",
    "src/presentation/deadline-panel.tsx",
    "src/presentation/document-tile.tsx",
  ];
  const files = [
    ...tsxFiles("app/staff"),
    ...tsxFiles("app/attorney"),
    ...tsxFiles("app/client"),
    ...tsxFiles("app/account"),
    ...presentation,
  ];
  const offenders = files.filter((path) => {
    const source = read(path);
    return !isClientModule(source) && /<svg\b/.test(source);
  });
  assert.deepEqual(offenders, []);
  for (const path of presentation) {
    assert.match(read(path), /<StrokeIcon\b/, path);
  }
  const config = read("next.config.ts");
  assert.match(config, /"style-src 'self'"/);
  assert.doesNotMatch(config, /"style-src[^"]*(?:unsafe-inline|sha256-)/);
  assert.doesNotMatch(config, /"style-src-(?:attr|elem)/);
});

test("STALE-1. a staff change that removes the item from its own list refreshes the list on every outcome; the forms that leave with their item announce the change to the page's Recorded notice", () => {
  for (const [path, list] of [
    ["app/staff/consultations/actions.ts", '"/staff/consultations", "layout"'],
    ["app/staff/compliance/actions.ts", '"/staff/compliance"'],
    ["app/staff/legal-holds/actions.ts", '"/staff/legal-holds"'],
    ["app/staff/reviews/actions.ts", '"/staff/reviews"'],
  ]) {
    const source = read(path);
    assert.match(
      source,
      new RegExp(
        `if \\(state\\.status === "outcome"\\) \\{\\s+revalidatePath\\(${list.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\);`,
      ),
      path,
    );
    assert.doesNotMatch(source, /\brefresh\b\s*[:?=]/, path);
  }
  for (const area of ["reviews", "legal-holds"]) {
    assert.match(read(`app/staff/${area}/forms.tsx`), /\bannouncing\(/);
    assert.match(read(`app/staff/${area}/page.tsx`), /<RecordedNotice \/>/);
  }
});

test("F16-1. a Request that never reached the attorney does not say it was sent: its timeline leaves out 'Request sent to the attorney' and says 'Your request wasn’t sent' (Payment not completed, or Not sent after an authorization)", () => {
  const source = read("app/client/requests/[request]/page.tsx");
  assert.match(
    source,
    /\.\.\.\(notSent\s+\? \[\]\s+: \[\s+\{\s+title: "Request sent to the attorney",/,
  );
  assert.match(
    source,
    /notSent\s+\? \{\s+title: "Your request wasn’t sent",\s+at: null,\s+note: authorized \? "Not sent" : "Payment not completed",/,
  );
});
