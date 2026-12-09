// DEV-001 pass 7 (PASS6-SPEC §5): the remaining gaps against the owner's
// UI/UX design that need no new backend read: the non-production crawler
// rules (PASS3 N-P2; the header itself is pinned in security-headers), the
// client's persistent Talk Now bar (PASS3 N-C9) and the attorney calendar's
// time grid (PASS3 N-A3). CSP holds throughout: no inline style, no inline
// script, no storage and no fetch.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import robots from "../app/robots.ts";
import {
  GRID_HOURS,
  quarterOf,
  QUARTERS_PER_DAY,
  weekGridOf,
} from "../src/presentation/week-grid.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("PG-1. outside production every crawler is disallowed everywhere; a production deployment allows crawling, as having no rules does; the class is read on each request", () => {
  const previous = process.env.ROSUNO_ENVIRONMENT_CLASS;
  try {
    for (const [value, expected] of [
      ["production", { rules: { userAgent: "*", allow: "/" } }],
      ["staging", { rules: { userAgent: "*", disallow: "/" } }],
      ["development", { rules: { userAgent: "*", disallow: "/" } }],
      [undefined, { rules: { userAgent: "*", disallow: "/" } }],
      ["Production", { rules: { userAgent: "*", disallow: "/" } }],
    ]) {
      if (value === undefined) {
        delete process.env.ROSUNO_ENVIRONMENT_CLASS;
      } else {
        process.env.ROSUNO_ENVIRONMENT_CLASS = value;
      }
      assert.deepEqual(robots(), expected, String(value));
    }
  } finally {
    if (previous === undefined) {
      delete process.env.ROSUNO_ENVIRONMENT_CLASS;
    } else {
      process.env.ROSUNO_ENVIRONMENT_CLASS = previous;
    }
  }
  // DEV-001 (essential SEO): a production deployment with a trusted public
  // origin also names its sitemap; no other environment does.
  const origin = process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
  try {
    process.env.ROSUNO_AUTH_PUBLIC_ORIGIN = "https://rosuno.example";
    process.env.ROSUNO_ENVIRONMENT_CLASS = "production";
    assert.deepEqual(robots(), {
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://rosuno.example/sitemap.xml",
    });
    process.env.ROSUNO_ENVIRONMENT_CLASS = "staging";
    assert.deepEqual(robots(), { rules: { userAgent: "*", disallow: "/" } });
    process.env.ROSUNO_AUTH_PUBLIC_ORIGIN = "https://rosuno.example/path";
    process.env.ROSUNO_ENVIRONMENT_CLASS = "production";
    assert.deepEqual(robots(), { rules: { userAgent: "*", allow: "/" } });
  } finally {
    delete process.env.ROSUNO_ENVIRONMENT_CLASS;
    if (origin === undefined) {
      delete process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
    } else {
      process.env.ROSUNO_AUTH_PUBLIC_ORIGIN = origin;
    }
    if (previous !== undefined) {
      process.env.ROSUNO_ENVIRONMENT_CLASS = previous;
    }
  }
  const source = codeOf(read("app/robots.ts"));
  assert.match(source, /export const dynamic = "force-dynamic";/);
  assert.doesNotMatch(source, /host:|https?:/);
});

// The bar is a client component (TSX): transpiled with stand-ins for its
// three imports (the browser path, the countdown and the live refresh).
const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-pass7-gaps-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const STANDINS = {
  "next/navigation":
    "export function usePathname() { return globalThis.__pass7Path ?? null; }",
  "./countdown.tsx":
    "export function Countdown({ until, fallback }) { return `[${until}|${fallback}]`; }",
  "./live-refresh.tsx":
    "export function LiveRefresh({ seconds }) { return `[refresh ${seconds}]`; }",
};
async function loadBar() {
  const output = ts.transpileModule(
    read("src/presentation/client-talk-now-bar.tsx"),
    {
      fileName: "client-talk-now-bar.tsx",
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
    },
  );
  assert.deepEqual(output.diagnostics, []);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime" || specifier === "react") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (Object.hasOwn(STANDINS, specifier)) {
        const name = `${specifier.replace(/[^a-z]/g, "_")}.mjs`;
        writeFileSync(join(directory, name), STANDINS[specifier]);
        return `${keyword}"${pathToFileURL(join(directory, name)).href}"`;
      }
      // DEV-001 release 6 (pass 17a): the bar's links are the first-party
      // link, linked as written.
      if (specifier === "./app-link.tsx") {
        return `${keyword}"${writeAppLink(directory)}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  writeFileSync(join(directory, "bar.mjs"), code);
  return import(pathToFileURL(join(directory, "bar.mjs")).href);
}

test("PG-2. the Talk Now bar shows the waiting request's attorney, the countdown to its stored deadline and the way back to the waiting room on every client page but the request and consultation pages, refreshing every 15 seconds while shown; with no waiting request it shows nothing", async () => {
  const bar = await loadBar();
  const request = {
    attorneyFirstName: "Maya",
    responseDeadline: "2026-11-29T10:05:00.000Z",
    href: "/client/requests/00000000-0000-4000-8000-000000000001",
  };
  const render = (path, value = request) => {
    globalThis.__pass7Path = path;
    return renderToStaticMarkup(
      createElement(bar.ClientTalkNowBar, { request: value, serverNow: 1 }),
    );
  };
  try {
    const html = render("/client");
    assert.equal(
      html,
      '<div class="l-possticky-t0-z39-bgpage-bb1-solid-line" data-tn-bar="1" role="status"><div class="wrap row l-g12-pt10-pb10-fwrwrap"><span class="sm l-fw600">Talk Now request to Maya · [2026-11-29T10:05:00.000Z|Waiting for a response] left to respond</span><a class="btn btn-ink btn-sm l-mlauto" href="/client/requests/00000000-0000-4000-8000-000000000001">Return to waiting room</a></div>[refresh 15]</div>',
    );
    assert.ok(
      render("/client/payments", {
        ...request,
        attorneyFirstName: null,
      }).includes("Talk Now request to your attorney · "),
    );
    for (const path of [
      "/client/requests/00000000-0000-4000-8000-000000000001",
      "/client/consultations/00000000-0000-4000-8000-000000000002",
    ]) {
      assert.equal(render(path), "", path);
    }
    assert.equal(render("/client", null), "");
    assert.equal(render(null), "");
  } finally {
    delete globalThis.__pass7Path;
  }
  const code = codeOf(read("src/presentation/client-talk-now-bar.tsx"));
  assert.doesNotMatch(
    code,
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage|sessionStorage|setInterval|setTimeout/,
  );
  // The layout reads the client's own open requests through the existing
  // use case and hands over only a waiting Talk Now request.
  const layout = codeOf(read("app/client/layout.tsx")).replace(/\s+/g, " ");
  assert.ok(
    layout.includes(
      'entry.path === "instant" && entry.displayState === "awaiting_attorney" && entry.responseDeadline !== null',
    ),
  );
  // DEV-001 pass 8 re-pin: the bar is also handed the accepted variant,
  // read only when no request is waiting (checked in dev-001-pass8).
  assert.ok(
    layout.includes(
      "<ClientTalkNowBar request={talkNow} accepted={accepted} serverNow={Date.now()} />",
    ),
  );
  assert.ok(
    layout.includes(
      "const accepted = talkNow === null ? await acceptedTalkNowConsultation() : null;",
    ),
  );
  assert.doesNotMatch(layout, /headers\(|cookies\(|\bparams\b|searchParams/);
});

test("PG-3. the time grid places each entry part of each UTC day by quarter hour: rounded out to whole quarters, at least one quarter tall, clipped to the day, an entry crossing midnight continuing in the next column, windows first", () => {
  const dates = ["2026-11-29", "2026-11-30"];
  const grid = weekGridOf(dates, [
    {
      kind: "booking",
      id: "b1",
      startsAt: "2026-11-29T09:00:00Z",
      endsAt: "2026-11-29T10:30:00Z",
    },
    {
      kind: "window",
      id: "w1",
      startsAt: "2026-11-29T08:00:00Z",
      endsAt: "2026-11-29T17:00:00Z",
    },
    {
      kind: "hold",
      id: "h1",
      startsAt: "2026-11-29T23:20:00Z",
      endsAt: "2026-11-30T00:40:00Z",
    },
    {
      kind: "blackout",
      id: "x1",
      startsAt: "2026-11-30T12:07:00Z",
      endsAt: "2026-11-30T12:08:00Z",
    },
    {
      kind: "booking",
      id: "outside",
      startsAt: "2026-12-01T09:00:00Z",
      endsAt: "2026-12-01T10:00:00Z",
    },
  ]);
  assert.deepEqual(
    grid.map((day) => [
      day.date,
      day.blocks.map((b) => [b.kind, b.top, b.height, b.timeText]),
    ]),
    [
      [
        "2026-11-29",
        [
          ["window", 32, 36, "08:00–17:00"],
          ["booking", 36, 6, "09:00–10:30"],
          ["hold", 93, 3, "23:20–24:00"],
        ],
      ],
      [
        "2026-11-30",
        [
          ["hold", 0, 3, "00:00–00:40"],
          ["blackout", 48, 1, "12:07–12:08"],
        ],
      ],
    ],
  );
  for (const day of grid) {
    for (const block of day.blocks) {
      assert.ok(block.top >= 0 && block.top < QUARTERS_PER_DAY);
      assert.ok(block.height >= 1 && block.top + block.height <= 96);
    }
  }
  assert.equal(quarterOf("2026-11-29", Date.parse("2026-11-29T13:59:59Z")), 55);
  assert.equal(
    quarterOf("2026-11-29", Date.parse("2026-11-30T00:00:00Z")),
    null,
  );
  assert.deepEqual(
    [...GRID_HOURS],
    Array.from({ length: 23 }, (_, i) => i + 1),
  );
});

test("PG-4. the grid's placement is the stylesheet's own fixed classes (a top for each of the 96 quarter hours, a height for 1 to 96), the agenda stays at 700 px and below, and the page and the now line write no inline style", () => {
  const css = read("app/styles/product-attorney.css");
  for (let n = 0; n < 96; n += 1) {
    assert.ok(
      css.includes(`.aw .aw-grid .q-t${n} {\n  top: ${n * 14}px;\n}`),
      `q-t${n}`,
    );
  }
  for (let n = 1; n <= 96; n += 1) {
    assert.ok(
      css.includes(`.aw .aw-grid .q-h${n} {\n  height: ${n * 14}px;\n}`),
      `q-h${n}`,
    );
  }
  assert.doesNotMatch(css, /\.q-t96\b|\.q-h0\b|\.q-h97\b/);
  assert.match(
    css,
    /@media \(max-width: 700px\) \{\n {2}\.aw \.aw-grid \{\n {4}display: none;\n {2}\}\n\}/,
  );
  assert.match(
    css,
    /@media \(min-width: 701px\) \{\n {2}\.aw \.aw-agenda \{\n {4}display: none;\n {2}\}\n\}/,
  );
  const page = codeOf(read("app/attorney/schedule/week/page.tsx"));
  const line = codeOf(read("src/presentation/week-now-line.tsx"));
  for (const source of [page, line]) {
    assert.doesNotMatch(
      source,
      /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage|setInterval|setTimeout/,
    );
  }
  assert.match(
    page,
    /className=\{`\$\{GRID_COLOURS\[block\.kind\]\} q-t\$\{block\.top\} q-h\$\{block\.height\}/,
  );
  assert.match(line, /className=\{`w-now q-t\$\{row\}`\}/);
  // The agenda is kept, unchanged, for narrow screens.
  assert.match(page, /<div className="w-ag aw-agenda">/);
});
