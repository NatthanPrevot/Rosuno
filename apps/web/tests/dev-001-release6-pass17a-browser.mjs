// DEV-001 release 6, pass 17a: the browser check of the interaction
// architecture against a local production build (run by hand; not a test
// file of the node test runner).
//
// For each interaction it records whether the browser made a new document
// load (a request of type "document", or a window marker lost) or a client
// navigation, whether the persistent shell's node is the same element
// before and after, the scroll positions it should keep, and the time from
// the click to the new address being settled. It fails (exit 1) when a
// first-party navigation loads a document, a shell is rebuilt, a view switch
// moves the scroll, or the page reports a console error.
//
// Prerequisites (nothing is installed or changed by this script):
//   - the production build of this tree started with `next start` on a
//     loopback port (3641 to 3649), optionally behind a local-only Staging
//     access gate value;
//   - Playwright and its Chromium available to Node.js (resolvable as
//     "playwright", or through ROSUNO_PASS17A_PLAYWRIGHT_MODULE).
//
// Configuration (environment; values are never printed):
//   ROSUNO_PASS17A_BASE_URL   the local app (loopback only)
//   ROSUNO_PASS17A_GATE_FILE  optional: a file holding the local gate value
//   ROSUNO_PASS17A_FIXTURE    "1" also checks the signed-in workspaces of a
//                             scratch fixture build whose gate passes and
//                             whose attorney and staff layouts draw their
//                             shells over synthetic, empty views (never a
//                             build of this tree as it is)
//
// It prints one JSON evidence document to stdout. Every value it sees is
// synthetic; it signs nobody in and submits no form.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const BASE = process.env.ROSUNO_PASS17A_BASE_URL ?? "http://127.0.0.1:3641";
const url = new URL(BASE);
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
  !/^364[1-9]$/.test(url.port)
) {
  console.error("refused: a loopback address on ports 3641 to 3649 only");
  process.exit(2);
}
const FIXTURE = process.env.ROSUNO_PASS17A_FIXTURE === "1";
const gate =
  process.env.ROSUNO_PASS17A_GATE_FILE === undefined
    ? null
    : readFileSync(process.env.ROSUNO_PASS17A_GATE_FILE, "utf8").trim();

let chromium;
try {
  const require = createRequire(import.meta.url);
  ({ chromium } = require(
    process.env.ROSUNO_PASS17A_PLAYWRIGHT_MODULE ?? "playwright",
  ));
} catch {
  console.error("refused: Playwright is not available to Node.js");
  process.exit(2);
}

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 860 },
  ...(gate === null
    ? {}
    : {
        extraHTTPHeaders: {
          Authorization: `Basic ${Buffer.from(`rosuno-staging:${gate}`).toString("base64")}`,
        },
      }),
});
const page = await context.newPage();
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") {
    errors.push(message.text().slice(0, 240));
  }
});
page.on("pageerror", (error) =>
  errors.push(`pageerror: ${String(error).slice(0, 240)}`),
);
const requests = [];
page.on("request", (request) => {
  const headers = request.headers();
  requests.push(
    request.resourceType() === "document"
      ? "document"
      : headers["next-action"]
        ? "action"
        : headers.rsc === "1"
          ? headers["next-router-prefetch"]
            ? "prefetch"
            : "rsc"
          : "other",
  );
});

const results = [];
const failures = [];

async function open(path) {
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
}

// One interaction: the window marker, the shell's node, the scroll of the
// given containers, the requests made, and the time to the settled address.
async function step(label, act, expected, options = {}) {
  const { shell = null, keepScroll = [], scrollFirst = null } = options;
  await page.evaluate(
    ({ shell, scrollFirst }) => {
      window.__rzMarker = "kept";
      if (shell !== null) {
        const node = document.querySelector(shell);
        if (node !== null) {
          node.__rzMarker = "kept";
        }
      }
      if (scrollFirst !== null) {
        for (const [selector, top] of scrollFirst) {
          const node =
            selector === "window" ? null : document.querySelector(selector);
          if (selector === "window") {
            window.scrollTo(0, top);
          } else if (node !== null) {
            node.scrollTop = top;
          }
        }
      }
    },
    { shell, scrollFirst },
  );
  // Each kept scroll position, and how far that container can scroll now
  // (a view whose content is shorter clamps it, which is not a reset).
  const scrollOf = () =>
    page.evaluate((selectors) => {
      const out = {};
      for (const selector of selectors) {
        const node =
          selector === "window"
            ? document.scrollingElement
            : document.querySelector(selector);
        out[selector] =
          node === null
            ? { top: -1, max: -1 }
            : {
                top: Math.round(node.scrollTop),
                max: Math.max(
                  0,
                  Math.round(node.scrollHeight - node.clientHeight),
                ),
              };
      }
      return out;
    }, keepScroll);
  const before = await scrollOf();
  const from = requests.length;
  const started = Date.now();
  await act();
  await page.waitForURL(expected, { timeout: 20000 });
  // Settled: the loading placeholder (if any) replaced by the page.
  await page.waitForFunction(() => !document.querySelector(".rz-skel"), null, {
    timeout: 20000,
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  const settledMs = Date.now() - started;
  const after = await scrollOf();
  const state = await page.evaluate(
    (shell) => ({
      marker: window.__rzMarker ?? null,
      shellKept:
        shell === null
          ? null
          : (document.querySelector(shell)?.__rzMarker ?? null) === "kept",
      documents: performance.getEntriesByType("navigation").length,
    }),
    shell,
  );
  const made = requests.slice(from);
  const record = {
    label,
    url: page.url().replace(BASE, ""),
    documentLoad: made.includes("document") || state.marker !== "kept",
    shellKept: state.shellKept,
    rscRequests: made.filter((kind) => kind === "rsc").length,
    prefetches: made.filter((kind) => kind === "prefetch").length,
    actions: made.filter((kind) => kind === "action").length,
    settledMs,
    scrollBefore: before,
    scrollAfter: after,
  };
  results.push(record);
  if (record.documentLoad) {
    failures.push(`${label}: a document load`);
  }
  if (shell !== null && record.shellKept !== true) {
    failures.push(`${label}: the shell was rebuilt`);
  }
  for (const selector of keepScroll) {
    const kept = Math.min(before[selector].top, after[selector].max);
    if (before[selector].top < 0 || after[selector].top !== kept) {
      failures.push(
        `${label}: ${selector} scroll ${before[selector].top} -> ${after[selector].top}`,
      );
    }
  }
  return record;
}

const click = (selector) => () => page.locator(selector).first().click();
const hover = async (selector) => {
  await page.locator(selector).first().hover();
  await page.waitForTimeout(400);
};

// The public site: header, footer, logo, Back.
await open("/how-it-works");
await hover('header a[href="/help"]');
await step(
  "public header: How it works -> Help",
  click('header a[href="/help"]'),
  "**/help",
);
await step(
  "public footer: Help -> About",
  click('footer a[href="/about"]'),
  "**/about",
);
await step(
  "public header: About -> Find an attorney (dynamic)",
  click('header a[href="/find-an-attorney"]'),
  "**/find-an-attorney",
);
await step(
  "public logo -> Home (dynamic)",
  click('header a[href="/"]'),
  `${BASE}/`,
);
await step(
  "browser Back -> Find an attorney",
  () => page.goBack(),
  "**/find-an-attorney",
);

// A signed-out workspace page: its sign-in link opens the sign-in page.
await open("/attorney/earnings");
if (!FIXTURE) {
  await step(
    "attorney gate: Sign in",
    click('a[href^="/sign-in"]'),
    "**/sign-in**",
  );
}

// The client layout's shell: the site header stays the same element.
await open("/client/documents");
await step(
  "client shell: /client/documents -> /client/messages (router)",
  () => page.evaluate(() => window.next.router.push("/client/messages")),
  "**/client/messages",
  { shell: "header.rz-site-header" },
);

if (FIXTURE) {
  // The attorney workspace shell: sidebar sections, the calendar's views.
  await open("/attorney/messages");
  await hover('aside.w-side a[href="/attorney/earnings"]');
  await step(
    "attorney sidebar: Messages -> Earnings",
    click('aside.w-side nav a[href="/attorney/earnings"]'),
    "**/attorney/earnings",
    { shell: "aside.w-side" },
  );
  await step(
    "attorney sidebar: Earnings -> Calendar",
    click('aside.w-side nav a[href="/attorney/schedule/week"]'),
    "**/attorney/schedule/week",
    { shell: "aside.w-side" },
  );
  // A short window, so the calendar's page column scrolls.
  await page.setViewportSize({ width: 1280, height: 420 });
  for (const [label, view] of [
    ["Day", "day"],
    ["Month", "month"],
    ["Agenda", "agenda"],
    ["Week", "week"],
  ]) {
    await step(
      `calendar view: ${label}`,
      // Clicked where it is (a pointer click would first scroll the switch
      // into view, which is the browser driver's own scroll, not the app's).
      () =>
        page.evaluate((view) => {
          const links = [
            ...document.querySelectorAll('a[href^="/attorney/schedule/week"]'),
          ];
          const target =
            view === "week"
              ? links.find((a) => a.textContent.trim() === "Week")
              : links.find((a) =>
                  a.getAttribute("href").includes(`view=${view}`),
                );
          if (target === undefined) {
            throw new Error(`no ${view} switch on ${location.href}`);
          }
          target.click();
        }, view),
      view === "week"
        ? /\/attorney\/schedule\/week(\?|$)/
        : `**/attorney/schedule/week?view=${view}**`,
      {
        shell: "aside.w-side",
        keepScroll: [".w-page"],
        scrollFirst: [[".w-page", 160]],
      },
    );
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  await step(
    "attorney sidebar: Calendar -> Messages",
    click('aside.w-side nav a[href="/attorney/messages"]'),
    "**/attorney/messages",
    { shell: "aside.w-side" },
  );
  // The staff workspace shell: sidebar destinations.
  await open("/staff/audit");
  await step(
    "staff sidebar: Audit -> System health",
    click('nav.st-nav a[href="/staff/system-health"]'),
    "**/staff/system-health",
    { shell: "aside.st-side" },
  );
  await step(
    "staff sidebar: System health -> Policies",
    click('nav.st-nav a[href="/staff/policies"]'),
    "**/staff/policies",
    { shell: "aside.st-side" },
  );
  await step(
    "staff sidebar: Policies -> Verification",
    click('nav.st-nav a[href="/staff/verification"]'),
    "**/staff/verification",
    { shell: "aside.st-side" },
  );
}

const evidence = {
  base: url.origin,
  fixture: FIXTURE,
  results,
  consoleErrors: [...new Set(errors)].slice(0, 20),
  failures,
};
console.log(JSON.stringify(evidence, null, 2));
await browser.close();
if (failures.length > 0 || errors.length > 0) {
  process.exit(1);
}
