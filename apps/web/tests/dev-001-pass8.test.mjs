// DEV-001 pass 8: the client Talk Now bar's accepted variant (the owner's
// UI/UX design, Main.dc.html tnBar C-2; PASS3 N-C9) over the client's own
// accepted Talk Now consultation read (client_talk_now_consultation). CSP
// holds throughout: no inline style, no inline script, no storage and no
// fetch.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  CLIENT_TALK_NOW_CONSULTATION_COLUMNS,
  resolveClientTalkNowConsultation,
} from "../src/application/participant-workspaces.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const USER = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = { kind: "unreadable" };

// ---------------------------------------------------------------------------
// The bar (a client component, transpiled with stand-ins for its imports)
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-pass8-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const STANDINS = {
  "next/navigation":
    "export function usePathname() { return globalThis.__pass8Path ?? null; }",
  "./countdown.tsx":
    "export function Countdown({ until, fallback }) { return `[${until}|${fallback}]`; }",
  "./live-refresh.tsx":
    "export function LiveRefresh({ seconds }) { return `[refresh ${seconds}]`; }",
};

async function loadModule(path, name) {
  const output = ts.transpileModule(read(path), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, []);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime" || specifier === "react") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (Object.hasOwn(STANDINS, specifier)) {
        const file = `${specifier.replace(/[^a-z]/g, "_")}.mjs`;
        writeFileSync(join(directory, file), STANDINS[specifier]);
        return `${keyword}"${pathToFileURL(join(directory, file)).href}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const out = join(directory, `${name}.mjs`);
  writeFileSync(out, code);
  return import(pathToFileURL(out).href);
}

const CONSULTATION_HREF = `/client/consultations/${ID(2)}`;

test("P8-1. after acceptance the Talk Now bar says '{first} accepted' with 'Go to your consultation' (the client's own consultation page) on every client page but the request and consultation pages, without a countdown or refresh; a waiting request takes precedence; with neither it shows nothing", async () => {
  const bar = await loadModule(
    "src/presentation/client-talk-now-bar.tsx",
    "client-talk-now-bar",
  );
  const accepted = { attorneyFirstName: "Maya", href: CONSULTATION_HREF };
  const waiting = {
    attorneyFirstName: "Maya",
    responseDeadline: "2026-11-29T10:05:00.000Z",
    href: `/client/requests/${ID(1)}`,
  };
  const render = (path, props) => {
    globalThis.__pass8Path = path;
    return renderToStaticMarkup(
      createElement(bar.ClientTalkNowBar, { serverNow: 1, ...props }),
    );
  };
  try {
    assert.equal(
      render("/client", { request: null, accepted }),
      `<div class="l-possticky-t0-z39-bgpage-bb1-solid-line" data-tn-bar="1" role="status"><div class="wrap row l-g12-pt10-pb10-fwrwrap"><span class="sm l-fw600">Maya accepted</span><a class="btn btn-ink btn-sm l-mlauto" href="${CONSULTATION_HREF}">Go to your consultation</a></div></div>`,
    );
    assert.ok(
      render("/client/payments", {
        request: null,
        accepted: { ...accepted, attorneyFirstName: null },
      }).includes(">Your attorney accepted<"),
    );
    // The waiting request takes precedence (its countdown and refresh).
    const both = render("/client", { request: waiting, accepted });
    assert.ok(both.includes("Talk Now request to Maya · "));
    assert.ok(both.includes("[refresh 15]"));
    assert.ok(!both.includes("accepted"));
    for (const path of [
      `/client/requests/${ID(1)}`,
      `/client/consultations/${ID(2)}`,
      null,
    ]) {
      assert.equal(render(path, { request: null, accepted }), "", path);
    }
    assert.equal(render("/client", { request: null, accepted: null }), "");
    assert.equal(render("/client", { request: null }), "");
  } finally {
    delete globalThis.__pass8Path;
  }
  const code = codeOf(read("src/presentation/client-talk-now-bar.tsx"));
  assert.doesNotMatch(
    code,
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage|sessionStorage|setInterval|setTimeout/,
  );
});

test("P8-2. the client layout reads the accepted consultation only when no request is waiting, through its own client read with the client's participant workspace sources, and hands the bar only the attorney's first name and the client's own consultation page; it reads no request value of its own", () => {
  const layout = codeOf(read("app/client/layout.tsx")).replace(/\s+/g, " ");
  for (const fragment of [
    "const view = await resolveClientTalkNowConsultation(CLIENT_WORKSPACE_SOURCES);",
    'if (view.status !== "ready" || view.consultation === null) { return null; }',
    "attorneyFirstName: firstNameOf(view.consultation.attorneyName),",
    "href: clientConsultationPathFor(view.consultation.consultationId),",
    "const accepted = talkNow === null ? await acceptedTalkNowConsultation() : null;",
    "<ClientTalkNowBar request={talkNow} accepted={accepted} serverNow={Date.now()} />",
  ]) {
    assert.ok(layout.includes(fragment), fragment);
  }
  assert.equal(layout.match(/resolveClientTalkNowConsultation\(/g).length, 1);
  assert.doesNotMatch(
    layout,
    /headers\(|cookies\(|\bparams\b|searchParams|\.rpc\(|\.from\(|process\.env/,
  );
});

// ---------------------------------------------------------------------------
// The use case
// ---------------------------------------------------------------------------

function clientWorld(answer, { client = true, subject = SUBJECT } = {}) {
  const calls = [];
  const clientIntake = {
    session: { currentSubject: async () => subject },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: subject,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async (a) =>
        rows(
          a === SUBJECT && client
            ? [{ id: USER, auth_user_id: SUBJECT, account_state: "active" }]
            : [],
        ),
      clientProfilesOf: async (u) =>
        rows(u === USER ? [{ id: CLIENT, user_id: USER }] : []),
    }),
    writes: async () => ({}),
  };
  const reads = {
    talkNowConsultation: async (...args) => {
      calls.push(["talkNowConsultation", ...args]);
      return answer;
    },
  };
  return { calls, sources: { clientIntake, reads: async () => reads } };
}

const consultationRow = (overrides = {}) => ({
  request_id: ID(1),
  consultation_id: ID(2),
  attorney_display_name: "Maya Ellison",
  ...overrides,
});

test("P8-3. the accepted Talk Now consultation is read strictly for the verified client: exactly its three columns, none is none, one row is the consultation, a malformed, extra or second row or an unreadable answer is unavailable, and a visitor or a non-client is refused before anything is read", async () => {
  assert.deepEqual(Object.keys(consultationRow()), [
    ...CLIENT_TALK_NOW_CONSULTATION_COLUMNS,
  ]);
  let w = clientWorld(rows([consultationRow()]));
  assert.deepEqual(await resolveClientTalkNowConsultation(w.sources), {
    status: "ready",
    consultation: {
      requestId: ID(1),
      consultationId: ID(2),
      attorneyName: "Maya Ellison",
    },
  });
  assert.deepEqual(w.calls, [["talkNowConsultation"]]);
  w = clientWorld(rows([consultationRow({ attorney_display_name: null })]));
  assert.equal(
    (await resolveClientTalkNowConsultation(w.sources)).consultation
      .attorneyName,
    null,
  );
  w = clientWorld(rows([]));
  assert.deepEqual(await resolveClientTalkNowConsultation(w.sources), {
    status: "ready",
    consultation: null,
  });
  for (const answer of [
    UNREADABLE,
    rows([consultationRow(), consultationRow({ request_id: ID(3) })]),
    rows([consultationRow({ consultation_id: "not-a-uuid" })]),
    rows([consultationRow({ request_id: null })]),
    rows([consultationRow({ attorney_display_name: "" })]),
    rows([consultationRow({ attorney_display_name: 7 })]),
    rows([{ ...consultationRow(), extra: true }]),
    rows([{ request_id: ID(1), consultation_id: ID(2) }]),
  ]) {
    w = clientWorld(answer);
    assert.equal(
      (await resolveClientTalkNowConsultation(w.sources)).status,
      "unavailable",
      JSON.stringify(answer),
    );
  }
  w = clientWorld(rows([consultationRow()]), { subject: null });
  assert.equal(
    (await resolveClientTalkNowConsultation(w.sources)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  w = clientWorld(rows([consultationRow()]), { client: false });
  assert.notEqual(
    (await resolveClientTalkNowConsultation(w.sources)).status,
    "ready",
  );
  assert.deepEqual(w.calls, []);
});
