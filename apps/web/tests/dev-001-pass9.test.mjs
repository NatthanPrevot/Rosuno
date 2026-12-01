// DEV-001 pass 9: the attorney request list's Resolved group (PASS3
// A-REQ-3) over the attorney's own resolved Requests read
// (attorney_requests_resolved); the client's documents across their
// Consultations (PASS3 REC-5) over client_documents. Every attorney, client,
// Request, document, option code and instant is synthetic test data. CSP
// holds throughout: no inline style, no inline script, no storage and no
// fetch.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  MAX_RESOLVED,
  RESOLVED_COLUMNS,
  RESOLVED_OUTCOMES,
  resolveAttorneyResolvedRequests,
} from "../src/application/attorney-requests.ts";
import {
  CLIENT_DOCUMENT_COLUMNS,
  MAX_DOCUMENTS,
  resolveClientDocuments,
} from "../src/application/participant-workspaces.ts";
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
const USER = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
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
    // DEV-001 release 6 (pass 17a) re-pin: the first-party link.
    '<AppLink className="w-lrow" href={attorneyRequestPathFor(entry.id)}>',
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

// ---------------------------------------------------------------------------
// Item 2: the client's documents across their Consultations
// ---------------------------------------------------------------------------

// The client workspace sources with a fake verified client and read port;
// every read call is recorded. reads names the port's own answers.
function clientWorld(reads, { client = true, subject = SUBJECT } = {}) {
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
  const port = Object.fromEntries(
    Object.entries(reads).map(([name, answer]) => [
      name,
      async (...args) => {
        calls.push([name, ...args]);
        return answer;
      },
    ]),
  );
  return { calls, sources: { clientIntake, reads: async () => port } };
}

const clientDocumentRow = (n, overrides = {}) => ({
  consultation_id: ID(100 + (n % 3)),
  document_id: ID(n),
  version_label: "v1",
  mime_type: "application/pdf",
  byte_size: 2048,
  created_at: new Date(Date.UTC(2026, 10, 29, 12) - n * 60000).toISOString(),
  uploaded_by: "client",
  mine: true,
  sharing: "active",
  accessible: true,
  ...overrides,
});

test("P9-4. the client's documents are read strictly for the verified client: exactly the ten columns of the attorney's list, mine exactly when the client uploaded it (the client's own always opens; an attorney's may be revoked and closed), at most 200 shown and the 201st saying more exist; anything malformed, extra, repeated, beyond 201 or unreadable is unavailable; a visitor or a non-client is refused before anything is read", async () => {
  assert.deepEqual(Object.keys(clientDocumentRow(1)), [
    ...CLIENT_DOCUMENT_COLUMNS,
  ]);
  assert.equal(MAX_DOCUMENTS, 200);
  const answer = [
    clientDocumentRow(1),
    clientDocumentRow(2, {
      uploaded_by: "attorney",
      mine: false,
      mime_type: "image/png",
      byte_size: 512,
    }),
    clientDocumentRow(3, {
      uploaded_by: "attorney",
      mine: false,
      sharing: "revoked",
      accessible: false,
    }),
    clientDocumentRow(4, { sharing: "revoked", version_label: "v2" }),
  ];
  let w = clientWorld({ documents: rows(answer) });
  let view = await resolveClientDocuments(w.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.more, false);
  assert.deepEqual(view.documents[1], {
    consultationId: ID(102),
    documentId: ID(2),
    versionLabel: "v1",
    mimeType: "image/png",
    byteSize: 512,
    createdAt: answer[1].created_at,
    uploadedBy: "attorney",
    mine: false,
    sharing: "active",
    accessible: true,
  });
  assert.deepEqual(
    view.documents.map((d) => [d.documentId, d.mine, d.sharing, d.accessible]),
    [
      [ID(1), true, "active", true],
      [ID(2), false, "active", true],
      [ID(3), false, "revoked", false],
      [ID(4), true, "revoked", true],
    ],
  );
  assert.deepEqual(w.calls, [["documents"]]);
  w = clientWorld({ documents: rows([]) });
  assert.deepEqual(await resolveClientDocuments(w.sources), {
    status: "ready",
    documents: [],
    more: false,
  });
  const many = Array.from({ length: 201 }, (_, i) => clientDocumentRow(i + 1));
  w = clientWorld({ documents: rows(many) });
  view = await resolveClientDocuments(w.sources);
  assert.equal(view.documents.length, 200);
  assert.equal(view.more, true);
  for (const bad of [
    UNREADABLE,
    rows(Array.from({ length: 202 }, (_, i) => clientDocumentRow(i + 1))),
    rows([clientDocumentRow(1), clientDocumentRow(1)]),
    rows([{ ...clientDocumentRow(1), storage_object_path: "resources/x" }]),
    rows([clientDocumentRow(1, { uploaded_by: "attorney" })]),
    rows([clientDocumentRow(1, { mine: false })]),
    rows([clientDocumentRow(1, { accessible: false })]),
    rows([clientDocumentRow(1, { uploaded_by: "staff", mine: false })]),
    rows([clientDocumentRow(1, { mime_type: "text/html" })]),
    rows([clientDocumentRow(1, { byte_size: 0 })]),
    rows([clientDocumentRow(1, { byte_size: 1000001 })]),
    rows([clientDocumentRow(1, { version_label: "final" })]),
    rows([clientDocumentRow(1, { sharing: "pending" })]),
    rows([clientDocumentRow(1, { consultation_id: "x" })]),
    rows([clientDocumentRow(1, { created_at: null })]),
  ]) {
    w = clientWorld({ documents: bad });
    assert.equal(
      (await resolveClientDocuments(w.sources)).status,
      "unavailable",
      JSON.stringify(bad).slice(0, 160),
    );
  }
  w = clientWorld({ documents: rows(answer) }, { subject: null });
  assert.equal(
    (await resolveClientDocuments(w.sources)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  w = clientWorld({ documents: rows(answer) }, { client: false });
  assert.notEqual((await resolveClientDocuments(w.sources)).status, "ready");
  assert.deepEqual(w.calls, []);
});

test("P9-5. the client's documents page reads only its own use case with the client's participant workspace sources, names each document by its type, size and version (no file name is recorded), shows when and by whom it was added and its sharing, and opens or downloads nothing itself: each row links its own Consultation page's documents section, where access is decided again; the overview and My consultations link the page", () => {
  const page = read("app/client/documents/page.tsx");
  const code = flat(page);
  for (const fragment of [
    "const view = await resolveClientDocuments(CLIENT_WORKSPACE_SOURCES);",
    '<ClientAccount area="consultations" heading="Your documents">',
    "{`${DOCUMENT_TYPE_LABELS[document.mimeType]}, ${byteSizeText(document.byteSize)}, ${document.versionLabel}`}",
    // DEV-001 release 5, pass 16c: when it was added, in the viewer's own
    // zone.
    '<LocalTime at={document.createdAt} style="day-time" /> {` · ${uploaderLabel(document.uploadedBy, document.mine)}`}',
    "{sharingLabel(document.sharing, document.mine)}",
    "href={`${clientConsultationPathFor(document.consultationId)}#client-documents-title`}",
    'href="/sign-in?continuation=%2Fclient%2Fdocuments"',
    '{view.more ? <Text tone="muted">{MORE_DOCUMENTS_NOTE}</Text> : null}',
  ]) {
    assert.ok(code.includes(fragment), fragment);
  }
  assert.equal(code.match(/resolveClientDocuments\(/g).length, 1);
  assert.doesNotMatch(
    codeOf(page),
    /\bstyle=\{|dangerouslySetInnerHTML|storage|objectPath|resourceId|signedUrl|download|resource_authorize_access|searchParams|<form|action=/i,
  );
  // The section the link names exists on the client's Consultation page.
  assert.ok(
    read("app/client/consultations/[consultation]/page.tsx").includes(
      "id={`${prefix}-documents-title`}",
    ),
  );
  for (const file of [
    "app/client/page.tsx",
    "app/client/consultations/page.tsx",
  ]) {
    assert.equal(
      codeOf(read(file)).match(/href="\/client\/documents"/g).length,
      1,
      file,
    );
  }
});
