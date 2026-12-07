// MVP-001 S5: the public site (MBS section 18.1; MVP-001 Packet rule 11 and
// the section 3 gate "Public content, Privacy, Terms, disclosures":
// unapproved content is not rendered). The public navigation and every
// public content page are transpiled with the installed TypeScript compiler
// into a temporary directory outside the repository and rendered with the
// installed React server renderer; nothing else is written, and the
// directory is removed.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { PUBLIC_CONTENT_TOPICS } from "../src/application/public-content.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");

const directory = mkdtempSync(join(tmpdir(), "rosuno-s5-public-site-"));
after(() => rmSync(directory, { recursive: true, force: true }));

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

const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const content = new URL("src/application/public-content.ts", appRoot).href;
const local = (name) => pathToFileURL(join(directory, name)).href;

// A not-found stub that records the call, so a page that would 404 is seen.
writeFileSync(
  join(directory, "navigation.mjs"),
  "export function notFound() { throw new Error('NOT_FOUND'); }\n",
);

// DEV-001 release 6 (pass 17a): the first-party link, linked as written.
const appLink = writeAppLink(directory);
const relink = (code) =>
  code.replace(/(\bfrom\s+|\bimport\s+)"([^"]+)"/g, (_m, keyword, s) => {
    if (s === "react/jsx-runtime") {
      return `${keyword}"${jsxRuntime}"`;
    }
    if (s === "./app-link.tsx") {
      return `${keyword}"${appLink}"`;
    }
    if (s === "react") {
      return `${keyword}"${react}"`;
    }
    if (s === "next/navigation") {
      return `${keyword}"${local("navigation.mjs")}"`;
    }
    if (s.endsWith("design-system.tsx")) {
      return `${keyword}"${local("design-system.mjs")}"`;
    }
    if (s.endsWith("public-site.tsx")) {
      return `${keyword}"${local("public-site.mjs")}"`;
    }
    if (s.endsWith("site-chrome.tsx")) {
      return `${keyword}"${local("site-chrome.mjs")}"`;
    }
    if (s.endsWith("public-content.ts")) {
      return `${keyword}"${content}"`;
    }
    // DEV-001 release 6 (pass 17b2): the approved pages' copy and its
    // questions and answers.
    if (s.endsWith("public-pages.tsx")) {
      return `${keyword}"${local("public-pages.mjs")}"`;
    }
    if (s === "./faq-list.tsx") {
      return `${keyword}"${local("faq-list.mjs")}"`;
    }
    throw new Error(`unexpected import ${s}`);
  });

for (const [name, path] of [
  ["design-system.mjs", "src/presentation/design-system.tsx"],
  ["site-chrome.mjs", "src/presentation/site-chrome.tsx"],
  ["public-site.mjs", "src/presentation/public-site.tsx"],
  ["faq-list.mjs", "src/presentation/faq-list.tsx"],
  ["public-pages.mjs", "src/presentation/public-pages.tsx"],
]) {
  writeFileSync(join(directory, name), relink(transpile(read(path), path)));
}

async function render(path) {
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), relink(transpile(read(path), path)));
  const module = await import(local(name));
  const html = renderToStaticMarkup(module.default());
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    hrefs: [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    metadata: module.metadata,
  };
}

const NAVIGATION_TEXT =
  "Home Find an attorney How Rosuno works For attorneys About Help Contact Privacy Terms Disclosures";
const NAVIGATION_HREFS = [
  "/",
  "/find-an-attorney",
  "/how-it-works",
  "/for-attorneys",
  "/about",
  "/help",
  "/contact",
  "/privacy",
  "/terms",
  "/disclosures",
];

// DEV-001: the public site chrome of the owner's design (header and footer)
// frames every public page. Its text is fixed first-party navigation and the
// design's placeholders, pinned here once and held to the fail-closed rule.
// DEV-001 release 5 (pass 16e; hosted E2E O1) re-pin: the header's "Log in"
// and the footer's "Attorney sign in" both open the role-neutral sign-in
// page, so both say "Sign in", as that page does.
const CHROME_HEADER_TEXT =
  "rosuno Find an attorney Legal matters How it works Help For attorneys Sign in Sign up";
const CHROME_FOOTER_TEXT =
  "rosuno Talk to an attorney by video or audio — now, or at a time that suits you. [platform statement — counsel’s text] Clients Find an attorney Help me find an attorney How it works My consultations Finish account confirmation Attorneys Rosuno for attorneys Apply to join Sign in Rosuno About Help &amp; FAQ Contact Legal Privacy Terms Disclosures © Rosuno Legal and regulatory disclosures [jurisdiction disclosures — counsel’s text]";
const CHROME_HEADER_HREFS = [
  "/",
  "/find-an-attorney",
  "/#legal-issues",
  "/how-it-works",
  "/help",
  "/for-attorneys",
  "/sign-in",
  "/sign-up",
];
const CHROME_FOOTER_HREFS = [
  "/",
  "/find-an-attorney",
  // DEV-001 (journey fixes, D1): "Help me find an attorney" starts the guided
  // legal matter (the review page needs a selection and answered not found).
  "/client/intakes",
  "/how-it-works",
  "/client/consultations",
  "/auth/confirm",
  "/for-attorneys",
  "/attorney/apply",
  "/sign-in",
  "/about",
  "/help",
  "/contact",
  "/privacy",
  "/terms",
  "/disclosures",
  "/disclosures",
];
const FAIL_CLOSED =
  /policy|we collect|personal data|cookie|consent|retain|liab|warrant|disclaim|complain|contact us|@|phone|email|licensed|approved|live in|regulated/i;

async function renderChrome() {
  const module = await import(local("site-chrome.mjs"));
  const text = (html) =>
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const header = renderToStaticMarkup(
    module.SiteHeader({ session: "anonymous" }),
  );
  const footer = renderToStaticMarkup(module.SiteFooter());
  return {
    headerText: text(header),
    footerText: text(footer),
    headerHrefs: [...header.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    footerHrefs: [...footer.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
  };
}

test("S5-P0. the site chrome holds only fixed first-party links, labels and the design's placeholders", async () => {
  const chrome = await renderChrome();
  assert.equal(chrome.headerText, CHROME_HEADER_TEXT);
  assert.equal(chrome.footerText, CHROME_FOOTER_TEXT);
  assert.deepEqual(chrome.headerHrefs, CHROME_HEADER_HREFS);
  assert.deepEqual(chrome.footerHrefs, CHROME_FOOTER_HREFS);
  for (const text of [chrome.headerText, chrome.footerText]) {
    assert.doesNotMatch(text, FAIL_CLOSED);
  }
});

// DEV-001 release 6 staging fixes (L4): signed in, the footer follows the
// header: no account-confirmation link, and "Sign in" becomes the workspace
// (a staff member's "Admin"); every other link is unchanged.
test("S5-P0b. signed in, the footer offers the workspace in place of account confirmation and sign-in", async () => {
  const module = await import(local("site-chrome.mjs"));
  const hrefs = (session) =>
    [
      ...renderToStaticMarkup(module.SiteFooter({ session })).matchAll(
        /href="([^"]*)"/g,
      ),
    ].map((m) => m[1]);
  const signedOut = hrefs("anonymous");
  assert.deepEqual(signedOut, CHROME_FOOTER_HREFS);
  for (const [session, workspace] of [
    ["authenticated", "/workspace"],
    ["staff", "/staff"],
  ]) {
    assert.deepEqual(
      hrefs(session),
      signedOut
        .filter((href) => href !== "/auth/confirm")
        .map((href) => (href === "/sign-in" ? workspace : href)),
      session,
    );
  }
  const text = renderToStaticMarkup(
    module.SiteFooter({ session: "authenticated" }),
  );
  assert.ok(text.includes(">Your workspace<"));
  assert.equal(text.includes("Finish account confirmation"), false);
  assert.equal(text.includes(">Sign in<"), false);
  assert.ok(
    renderToStaticMarkup(module.SiteFooter({ session: "staff" })).includes(
      ">Admin<",
    ),
  );
});

const SIDE_TEXT = `Rosuno ${NAVIGATION_TEXT}`;

function assertContentPage(page, title, label) {
  assert.equal(
    page.text,
    `${CHROME_HEADER_TEXT} ${SIDE_TEXT} Rosuno ${title} ${title} information is not yet available. Return to the home page ${CHROME_FOOTER_TEXT}`,
    label,
  );
  assert.deepEqual(
    page.hrefs,
    [...CHROME_HEADER_HREFS, ...NAVIGATION_HREFS, "/", ...CHROME_FOOTER_HREFS],
    label,
  );
  assert.deepEqual(page.metadata, { title }, label);
  // DEV-001: the owner's UI/UX design names the site-pages list "Site pages";
  // its phone rule (one column, the list as a row) keys on that name.
  assert.match(page.html, /<nav [^>]*aria-label="Site pages">/);
  // The current page is marked in the site-pages list, exactly once.
  assert.equal(page.html.match(/aria-current="page"/g)?.length, 1, label);
  // Fail closed: nothing on the page could be policy, legal or contact text.
  assert.doesNotMatch(
    page.text.replace(NAVIGATION_TEXT, ""),
    FAIL_CLOSED,
    label,
  );
}

// DEV-001 release 6 (pass 17b2) re-pin, decision register row 37 (the
// owner's words: "Adopt the established UI/UX reference marketing copy
// wherever it is accurate, consistent with Rosuno's positioning and supported
// by actual functionality. Improve wording where justified."): How it works,
// For attorneys, About, Help and Contact now render that approved copy
// (src/presentation/public-pages.tsx) in place of the fail-closed statement
// MVP-001 Packet rule 11 required until the content was approved. Each is
// held to the content rules of that approval, as strictly as the statement
// was: the site chrome around it unchanged; its heading, its links and its
// counsel's placeholders exactly these; no sample figure (no digit but the
// steps' own numbers), sample name, rating, review, price, testimonial or
// partner; none of the unsupported claims below; and no legal, regulatory,
// policy or contact statement, the design's placeholder marking every place
// where the counsel's text is still to come. The pages whose text is the
// counsel's to write (Privacy, Terms, Disclosures) stay fail-closed, pinned
// exactly as before.
const SAMPLE_CONTENT =
  /\d|\$|★|sample|illustrative|for example|testimonial|\b(?:client|customer|user|verified) reviews?\b|\breviews? (?:from|by)\b|rating|partner|as seen|trusted by|thousands|clients served/i;
const UNSUPPORTED_CLAIMS =
  /\bbest\b|top[- ]rated|leading|#1|number one|guarantee|vetted|award|\bfree\b|secure|encrypt|confidential|privileged|attorney-client|24\/7|always available|certified|specialist|expert|money back|refund|instant(?:ly)? (?:match|connect)|recommend|perfect|right lawyer/i;
const LEGAL_STATEMENTS =
  /we collect|personal data|cookie|consent|retain|liab|warrant|disclaim|complain|contact us|@|phone number|call us|email|regulated|legal advice|legal services|law firm|terms of (?:use|service)|privacy|policy|binding|enforceable|jurisdiction disclosures/i;
const PLACEHOLDER = /^\[[a-z ]+ — counsel’s text\]$/;

const APPROVED = Object.freeze({
  "how-it-works": {
    title: "How Rosuno works",
    heading: "From a question to a conversation with an attorney.",
    article: true,
    hrefs: ["/find-an-attorney", "/find-an-attorney/help"],
    placeholders: ["[fee and payment timing — counsel’s text]"],
  },
  "for-attorneys": {
    title: "For attorneys",
    heading: "Consultations, on your terms.",
    article: false,
    hrefs: [
      "/sign-up?path=attorney",
      "/sign-in",
      "/sign-in",
      "/sign-up?path=attorney",
    ],
    placeholders: [],
  },
  about: {
    title: "About",
    heading: "Making it easier to talk to a lawyer.",
    article: true,
    hrefs: [],
    placeholders: ["[platform description — counsel’s text]"],
  },
  help: {
    title: "Help",
    heading: "How can we help?",
    article: true,
    hrefs: [],
    placeholders: [],
  },
  contact: {
    title: "Contact",
    heading: "Get in touch",
    article: true,
    hrefs: ["/client/complaints", "/find-an-attorney", "/help"],
    placeholders: ["[support contact details — counsel’s text]"],
  },
});

const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

function assertApprovedPage(page, rules, label) {
  // The site chrome around the page is the fixed one.
  assert.ok(page.text.startsWith(`${CHROME_HEADER_TEXT} `), label);
  assert.ok(page.text.endsWith(` ${CHROME_FOOTER_TEXT}`), label);
  const headerEnd = page.html.indexOf("</header>") + "</header>".length;
  const footerStart = page.html.lastIndexOf("<footer");
  let own = page.html.slice(headerEnd, footerStart);
  if (rules.article) {
    // The site-pages list beside the article, its page marked once.
    assert.match(own, /<nav [^>]*aria-label="Site pages">/, label);
    assert.equal(own.match(/aria-current="page"/g)?.length, 1, label);
    assert.ok(textOf(own).startsWith(SIDE_TEXT), label);
    own = own.slice(own.indexOf("<article"));
  } else {
    assert.doesNotMatch(own, /aria-label="Site pages"/, label);
  }
  const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(own);
  assert.equal(textOf(heading?.[1] ?? ""), rules.heading, label);
  assert.equal(own.match(/<h1\b/g)?.length, 1, label);
  assert.deepEqual(
    [...own.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    rules.hrefs,
    label,
  );
  const placeholders = [
    ...own.matchAll(/<span class="ph">([^<]*)<\/span>/g),
  ].map((m) => m[1]);
  assert.deepEqual(placeholders, rules.placeholders, label);
  for (const placeholder of placeholders) {
    assert.match(placeholder, PLACEHOLDER, label);
  }
  // The steps' own numbers are the only figures.
  const words = textOf(
    own
      .replace(/<span class="ph">[^<]*<\/span>/g, " ")
      .replace(
        /<span class="num rz-pp-num[^"]*" aria-hidden="true">[1-5]<\/span>/g,
        " ",
      ),
  );
  assert.doesNotMatch(
    words,
    SAMPLE_CONTENT,
    `${label}: ${words.match(SAMPLE_CONTENT)?.[0]}`,
  );
  assert.doesNotMatch(
    words,
    UNSUPPORTED_CLAIMS,
    `${label}: ${words.match(UNSUPPORTED_CLAIMS)?.[0]}`,
  );
  assert.doesNotMatch(
    words,
    LEGAL_STATEMENTS,
    `${label}: ${words.match(LEGAL_STATEMENTS)?.[0]}`,
  );
  assert.doesNotMatch(
    page.html,
    /\sstyle=|<img\b(?![^>]*src="\/images\/illustrations\/)/,
    label,
  );
  assert.deepEqual(page.metadata, { title: rules.title }, label);
}

test("S5-P1. the counsel's public pages render only the site chrome, the site-pages list, their title, the fixed statement that their information is not yet available, and the way home; the approved pages (decision register row 37) render their approved copy under the approval's content rules", async () => {
  for (const [topic, title] of Object.entries(PUBLIC_CONTENT_TOPICS)) {
    assertContentPage(
      await render(`app/(public)/${topic}/page.tsx`),
      title,
      topic,
    );
  }
  for (const [topic, rules] of Object.entries(APPROVED)) {
    assertApprovedPage(
      await render(`app/(public)/${topic}/page.tsx`),
      rules,
      topic,
    );
  }
  // The questions and answers behind the accordions (one shown open at a
  // time) are held to the same rules, and an answer the counsel still has to
  // write names its topic for the design's placeholder.
  const pages = await import(local("public-pages.mjs"));
  const entries = [
    ...pages.HELP_TOPICS,
    ...pages.ATTORNEY_FAQ,
    // And the Home page's closing questions.
    ...pages.HOME_FAQ,
  ];
  assert.deepEqual(
    entries.filter((e) => e.counsel !== undefined).map((e) => e.counsel),
    ["payment timing", "platform fees", "payment timing and payouts"],
  );
  for (const entry of entries) {
    const words = `${entry.question} ${entry.answer}`;
    for (const rule of [SAMPLE_CONTENT, UNSUPPORTED_CLAIMS, LEGAL_STATEMENTS]) {
      assert.doesNotMatch(words, rule, words);
    }
    if (entry.counsel !== undefined) {
      assert.match(`[${entry.counsel} — counsel’s text]`, PLACEHOLDER);
    }
  }
  assert.deepEqual(
    pages.HELP_TOPICS.map((e) => e.category),
    ["Requests", "Requests", "Consultations", "Payments", "Account"],
  );
  for (const list of [
    pages.HOW_STEPS,
    pages.ABOUT_PRINCIPLES,
    pages.ATTORNEY_TOOLS,
    pages.JOIN_STEPS,
  ]) {
    for (const item of list) {
      const words = `${item.title} ${item.text}`;
      for (const rule of [
        SAMPLE_CONTENT,
        UNSUPPORTED_CLAIMS,
        LEGAL_STATEMENTS,
      ]) {
        assert.doesNotMatch(words, rule, words);
      }
    }
  }
  for (const item of [...pages.YOU_SET, ...pages.ROSUNO_MANAGES]) {
    for (const rule of [SAMPLE_CONTENT, UNSUPPORTED_CLAIMS, LEGAL_STATEMENTS]) {
      assert.doesNotMatch(item, rule, item);
    }
  }
});

test("S5-P2. the privacy page says the same fixed statement in the same frame (DEV-001 release 6, pass 17b2 re-pin: the Help page draws its approved copy, pinned in S5-P1)", async () => {
  assertContentPage(
    await render("app/(public)/privacy/page.tsx"),
    "Privacy",
    "app/(public)/privacy/page.tsx",
  );
});
