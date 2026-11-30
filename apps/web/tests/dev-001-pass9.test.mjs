// DEV-001 pass 9: the attorney request list's Resolved group (PASS3
// A-REQ-3) over the attorney's own resolved Requests read
// (attorney_requests_resolved). Every attorney, Request, option code and
// instant is synthetic test data. CSP holds throughout: no inline style, no
// inline script, no storage and no fetch.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  MAX_RESOLVED,
  RESOLVED_COLUMNS,
  RESOLVED_OUTCOMES,
  resolveAttorneyResolvedRequests,
} from "../src/application/attorney-requests.ts";
import { createAttorneyRequestReads } from "../src/infrastructure/requests/attorney-request-adapter.ts";
import { RESOLVED_OUTCOME_LABELS } from "../src/presentation/attorney-request-labels.ts";
import { stepUpPrefixOf } from "./step-up-gate-pins.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = { kind: "unreadable" };

// ---------------------------------------------------------------------------
// Item 1: the attorney's resolved Requests
// ---------------------------------------------------------------------------

// The attorney request sources with a fake principal and read port; every
// call is recorded.
function attorneyWorld(answer, { stage = "approved", subject = SUBJECT } = {}) {
  const calls = [];
  const sources = {
    session: { currentSubject: async () => subject },
    attorney: {
      contextsOf: async () => (stage === null ? [] : ["attorney"]),
      principalOf: async () =>
        stage === null
          ? { contexts: [], stage: null }
          : { contexts: ["attorney"], stage },
    },
    reads: async () => ({
      resolved: async (...args) => {
        calls.push(["resolved", ...args]);
        return answer;
      },
    }),
  };
  return { calls, sources };
}

// One resolved Request row as attorney_requests_resolved answers it; n
// orders the creation instants (a larger n is older).
const resolvedRow = (n, overrides = {}) => ({
  request_id: ID(n),
  outcome: "declined",
  request_path: "scheduled",
  requested_modality: "synthetic_video",
  duration_minutes: 30,
  slot_start_at: "2026-12-02T10:00:00+00:00",
  slot_end_at: "2026-12-02T10:30:00+00:00",
  created_at: new Date(Date.UTC(2026, 10, 29, 12) - n * 60000).toISOString(),
  decided_at: "2026-11-29T12:30:00+00:00",
  ...overrides,
});

test("P9-1. the resolved Requests are read strictly for the admitted attorney: exactly the nine columns, newest first, every outcome (accepted and declined with their decision instant, withdrawn, expired and could_not_proceed without one), at most 25 shown and the 26th saying older ones exist; anything malformed, extra, repeated, out of order, beyond 26 or unreadable is unavailable; a visitor or a non-attorney is refused before anything is read", async () => {
  assert.deepEqual(Object.keys(resolvedRow(1)), [...RESOLVED_COLUMNS]);
  assert.deepEqual(
    [...RESOLVED_OUTCOMES],
    ["accepted", "declined", "expired", "withdrawn", "could_not_proceed"],
  );
  assert.equal(MAX_RESOLVED, 25);
  const answer = [
    resolvedRow(1, { outcome: "accepted" }),
    resolvedRow(2, {
      outcome: "accepted",
      request_path: "instant",
      slot_start_at: null,
      slot_end_at: null,
    }),
    resolvedRow(3),
    resolvedRow(4, { outcome: "withdrawn", decided_at: null }),
    resolvedRow(5, { outcome: "expired", decided_at: null }),
    resolvedRow(6, { outcome: "could_not_proceed", decided_at: null }),
  ];
  let w = attorneyWorld(rows(answer));
  let view = await resolveAttorneyResolvedRequests(w.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.more, false);
  assert.deepEqual(
    view.entries.map((e) => [
      e.id,
      e.outcome,
      e.path,
      e.slotStart,
      e.decidedAt,
    ]),
    [
      [
        ID(1),
        "accepted",
        "scheduled",
        answer[0].slot_start_at,
        answer[0].decided_at,
      ],
      [ID(2), "accepted", "instant", null, answer[1].decided_at],
      [
        ID(3),
        "declined",
        "scheduled",
        answer[2].slot_start_at,
        answer[2].decided_at,
      ],
      [ID(4), "withdrawn", "scheduled", answer[3].slot_start_at, null],
      [ID(5), "expired", "scheduled", answer[4].slot_start_at, null],
      [ID(6), "could_not_proceed", "scheduled", answer[5].slot_start_at, null],
    ],
  );
  assert.deepEqual(view.entries[0], {
    id: ID(1),
    outcome: "accepted",
    path: "scheduled",
    modality: "synthetic_video",
    durationMinutes: 30,
    slotStart: answer[0].slot_start_at,
    slotEnd: answer[0].slot_end_at,
    createdAt: answer[0].created_at,
    decidedAt: answer[0].decided_at,
  });
  assert.deepEqual(w.calls, [["resolved"]]);
  w = attorneyWorld(rows([]));
  assert.deepEqual(await resolveAttorneyResolvedRequests(w.sources), {
    status: "ready",
    entries: [],
    more: false,
  });
  const many = Array.from({ length: 26 }, (_, i) => resolvedRow(i + 1));
  w = attorneyWorld(rows(many));
  view = await resolveAttorneyResolvedRequests(w.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.entries.length, 25);
  assert.equal(view.more, true);
  assert.equal(view.entries[24].id, ID(25));
  for (const bad of [
    UNREADABLE,
    rows(Array.from({ length: 27 }, (_, i) => resolvedRow(i + 1))),
    rows([resolvedRow(1), resolvedRow(1)]),
    rows([resolvedRow(2), resolvedRow(1)]),
    rows([{ ...resolvedRow(1), client_id: ID(9) }]),
    rows([{ ...resolvedRow(1), attorney_listed_price_minor: 5000 }]),
    rows([resolvedRow(1, { request_id: "not-a-uuid" })]),
    rows([resolvedRow(1, { outcome: "awaiting_attorney" })]),
    rows([resolvedRow(1, { outcome: "cancelled" })]),
    rows([resolvedRow(1, { request_path: "later" })]),
    rows([resolvedRow(1, { requested_modality: "Video!" })]),
    rows([resolvedRow(1, { duration_minutes: 0 })]),
    rows([resolvedRow(1, { duration_minutes: null })]),
    rows([resolvedRow(1, { slot_end_at: null })]),
    rows([resolvedRow(1, { request_path: "instant" })]),
    rows([resolvedRow(1, { created_at: "yesterday" })]),
    rows([resolvedRow(1, { decided_at: null })]),
    rows([resolvedRow(1, { outcome: "expired" })]),
    rows([resolvedRow(1, { outcome: "withdrawn" })]),
  ]) {
    w = attorneyWorld(bad);
    assert.equal(
      (await resolveAttorneyResolvedRequests(w.sources)).status,
      "unavailable",
      JSON.stringify(bad).slice(0, 160),
    );
  }
  w = attorneyWorld(rows(answer), { subject: null });
  assert.equal(
    (await resolveAttorneyResolvedRequests(w.sources)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  w = attorneyWorld(rows(answer), { stage: null });
  assert.equal(
    (await resolveAttorneyResolvedRequests(w.sources)).status,
    "denied",
  );
  assert.deepEqual(w.calls, []);
});

test("P9-2. the attorney request adapter calls attorney_requests_resolved by its literal name, without an argument, through the request's own client", async () => {
  const calls = [];
  const client = {
    rpc: async (name, args) => {
      calls.push([name, args]);
      return { data: [], error: null };
    },
  };
  const reads = await createAttorneyRequestReads(async () => client, 1000)();
  assert.deepEqual(await reads.resolved(), { kind: "rows", rows: [] });
  assert.deepEqual(calls, [["attorney_requests_resolved", undefined]]);
  const adapter = codeOf(
    read("src/infrastructure/requests/attorney-request-adapter.ts"),
  );
  assert.equal(
    adapter.match(/client\.rpc\("attorney_requests_resolved"\)/g).length,
    1,
  );
});

test("P9-3. the request list reads the resolved Requests only after the queue is ready, through the same sources, and draws the design's Resolved group: each row opens the request's own page with the outcome's own words and the design's status class, the consultation asked for, its timing and the decision (or request) time; nothing of the client and no amount; without the read the waiting Requests are shown with a note", () => {
  const page = read("app/attorney/requests/page.tsx");
  const code = flat(page);
  assert.ok(
    codeOf(page).includes(
      `${stepUpPrefixOf("app/attorney/requests/page.tsx")}  const view = await resolveAttorneyQueue(ATTORNEY_REQUEST_SOURCES);\n`,
    ),
  );
  for (const fragment of [
    'if (view.status !== "ready") {',
    "const resolved = await resolveAttorneyResolvedRequests( ATTORNEY_REQUEST_SOURCES, );",
    '{resolved.status !== "ready" ? ( <p className="xs subtle">{RESOLVED_UNAVAILABLE_NOTE}</p> ) : resolved.entries.length === 0 ? null : (',
    '<p className="w-grp">Resolved</p>',
    "{resolved.entries.map((entry) => ( <ResolvedRow key={entry.id} entry={entry} /> ))}",
    '<a className="w-lrow" href={attorneyRequestPathFor(entry.id)}>',
    "const outcome = RESOLVED_OUTCOME_LABELS[entry.outcome];",
    "<span className={`xs w-rst ${outcome.status}`}>{outcome.label}</span>",
    'Decided <LocalTime at={entry.decidedAt} style="day-time" />',
    'Requested <LocalTime at={entry.createdAt} style="day-time" />',
  ]) {
    assert.ok(code.includes(fragment), fragment);
  }
  assert.ok(
    code.indexOf("const view = await resolveAttorneyQueue(") <
      code.indexOf("const resolved = await resolveAttorneyResolvedRequests("),
  );
  assert.ok(
    code.indexOf('if (view.status !== "ready") {') <
      code.indexOf("const resolved = await resolveAttorneyResolvedRequests("),
  );
  assert.equal(code.match(/resolveAttorneyResolvedRequests\(/g).length, 1);
  const row = code.slice(
    code.indexOf("function ResolvedRow("),
    code.indexOf("export default async function"),
  );
  assert.doesNotMatch(
    row,
    /client|intake|message|Price|moneyText|listedPriceMinor|platformFee/i,
  );
  assert.doesNotMatch(
    page,
    // LocalTime's own style prop names a format ("day-time"); an inline style
    // object would be style={{...}}.
    /\bstyle=\{|dangerouslySetInnerHTML|searchParams|localStorage|fetch\(/,
  );
  assert.deepEqual(RESOLVED_OUTCOME_LABELS, {
    accepted: { label: "Accepted", status: "ok" },
    declined: { label: "Declined", status: "no" },
    expired: { label: "Expired", status: "muted" },
    withdrawn: { label: "Withdrawn by the client", status: "muted" },
    could_not_proceed: { label: "Could not go ahead", status: "muted" },
  });
  // The design's status classes exist in the attorney stylesheet.
  const css = read("app/styles/attorney.css");
  for (const status of ["ok", "no", "muted"]) {
    assert.match(css, new RegExp(`\\.W \\.w-rst\\.${status}\\b`), status);
  }
});
