// DEV-001 release 5, pass 16c (the owner's directives of 2026-12-01): inline
// image previews of supporting documents for staff through a same-origin,
// staff-only route that decides access in the database first and serves only
// a PNG, JPEG or WebP image whose bytes are what was recorded; a staff record
// that is easier to work with (a section index, what waits on staff in one
// line, the long forms behind disclosures); information-request asks that
// match the five-section application; and a polish sweep (plain words
// instead of codes, local time, dashboard figures that link their filtered
// lists and say what zero means, the payment exception card, the activity
// log's filters as choices, and the public pages' links). Synthetic data
// only.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { auditQueryOf } from "../src/application/operations-workspace.ts";
import {
  PREVIEW_IMAGE_TYPES,
  previewImageTypeOf,
  RESOURCE_BYTE_CEILING,
} from "../src/application/protected-resources.ts";
import {
  QUEUE_NAMES,
  queueCountsOf,
} from "../src/application/staff-dashboard.ts";
import {
  DOCUMENT_PREVIEW_COLUMNS,
  previewStaffPracticeAreaDocument,
} from "../src/application/staff-practice-areas.ts";
import {
  boundedBytes,
  createSignedContentSource,
  signedAddressFor,
} from "../src/infrastructure/resources/signed-content.ts";
import {
  exceptionNextStepOf,
  exceptionStateOf,
  paymentExceptionWordsOf,
  reviewItemWordsOf,
  severityLabelOf,
  sourceLabelOf,
} from "../src/presentation/exception-labels.ts";
import {
  AUDIT_ACTOR_LABELS,
  AUDIT_RESOURCE_TYPE_LABELS,
  auditActorLabelOf,
  auditResourceTypeLabelOf,
  codeWordsOf,
} from "../src/presentation/operations-labels.ts";
import {
  paymentStateText,
  STAFF_PAYMENT_STATE_LABELS,
} from "../src/presentation/payment-labels.ts";
import { consultationStateText } from "../src/presentation/consultation-labels.ts";
import {
  APPROVED_HREF,
  AWAITING_HREF,
  dashboardTiles,
} from "../src/presentation/staff-dashboard-view.ts";
import {
  PREVIEW_CACHE_CONTROL,
  previewSrcOf,
  staffDocumentPreview,
  staffDocumentPreviewPath,
} from "../src/presentation/staff-document-preview.ts";
import {
  informationAsksOf,
  nothingWaitingOf,
  PERSONAL_INFORMATION_ASK,
  RECORD_SECTIONS,
  recordSectionsOf,
  waitingOnStaffOf,
} from "../src/presentation/staff-review-labels.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rows = (list) => ({ kind: "rows", rows: list });

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-16c-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const react = import.meta.resolve("react");
const loaded = new Map();
// DEV-001 release 6 (pass 17a): the interface's first-party link, linked to
// the stand-ins of next/link and next/navigation (./app-link-fixture.mjs).
const appLink = writeAppLink(directory);

// A presentation module transpiled as written, its .tsx imports likewise and
// its .ts imports as the real files (or a named stand-in: a server action
// module is never loaded here).
async function load(path, stubs = {}) {
  if (loaded.has(path)) {
    return loaded.get(path);
  }
  const output = ts.transpileModule(read(path), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], path);
  const imports = [];
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime") {
        return `${keyword}"${jsxRuntime}"`;
      }
      if (specifier === "react") {
        return `${keyword}"${react}"`;
      }
      if (Object.hasOwn(stubs, specifier)) {
        return `${keyword}"${stubs[specifier]}"`;
      }
      const target = new URL(specifier, new URL(path, appRoot));
      if (
        target.href === new URL("src/presentation/app-link.tsx", appRoot).href
      ) {
        return `${keyword}"${appLink}"`;
      }
      if (specifier.endsWith(".tsx")) {
        const relative = target.pathname.slice(appRoot.pathname.length);
        imports.push(relative);
        return `${keyword}"${pathToFileURL(join(directory, `${relative.replace(/[/[\]]/g, "_")}.mjs`)).href}"`;
      }
      return `${keyword}"${target.href}"`;
    },
  );
  for (const dependency of imports) {
    await load(dependency);
  }
  const name = `${path.replace(/[/[\]]/g, "_")}.mjs`;
  writeFileSync(join(directory, name), code);
  const module = await import(pathToFileURL(join(directory, name)).href);
  loaded.set(path, module);
  return module;
}

const ACTIONS_STUB = (() => {
  const file = join(directory, "staff-actions-stub.mjs");
  writeFileSync(
    file,
    `const action = async (state) => state;
export const changeStage = action, decidePhoto = action, openArtifact = action, recordDetermination = action, recordDiscipline = action, recordEvidence = action, requestInformation = action;
`,
  );
  return pathToFileURL(file).href;
})();

// ---------------------------------------------------------------------------
// Synthetic image bytes (signatures only; nothing here is a real document)
// ---------------------------------------------------------------------------

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 26, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
  0x4c, 13, 0, 0, 0, 0x2f, 0, 0, 0, 0,
]);
const PDF = new TextEncoder().encode("%PDF-1.7 synthetic");
const digestOfBytes = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

// ---------------------------------------------------------------------------
// 1. Inline image previews of supporting documents for staff
// ---------------------------------------------------------------------------

test("P16C-1. an image a preview may serve is recognised from its own leading bytes only: a PNG, a JPEG or a WebP image; a PDF, any other type and a truncated signature are none", () => {
  assert.deepEqual(PREVIEW_IMAGE_TYPES, [
    "image/png",
    "image/jpeg",
    "image/webp",
  ]);
  assert.equal(previewImageTypeOf(PNG), "image/png");
  assert.equal(previewImageTypeOf(JPEG), "image/jpeg");
  assert.equal(previewImageTypeOf(WEBP), "image/webp");
  for (const bytes of [
    PDF,
    new TextEncoder().encode("GIF89a synthetic"),
    new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
    PNG.subarray(0, 8),
    WEBP.subarray(0, 12),
    new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,
    ]),
    new Uint8Array([]),
  ]) {
    assert.equal(previewImageTypeOf(bytes), null);
  }
  assert.equal(previewImageTypeOf("not bytes"), null);
});

const AUTH = id(1);
const USER = id(2);
const STAFF = id(3);
const DOC = id(701);
const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const SIGNED = `${PROJECT}/storage/v1/object/sign/rosuno-private-resources/resources/${DOC}/original?token=s1.x-y`;

// The practice-area review's sources with every call recorded, in order.
function previewWorld({
  subject = AUTH,
  staffRows = [{ id: STAFF, user_id: USER, staff_state: "active" }],
  metadata = null,
  access = "authorized",
  bytes = PNG,
  mime = "image/png",
  size = null,
  digest = null,
  visibility = "available",
  retention = "active",
} = {}) {
  const calls = [];
  const row = {
    id: DOC,
    resource_kind: "practice_area_document",
    mime_type: mime,
    byte_size: size ?? bytes.byteLength,
    content_digest: digest ?? digestOfBytes(bytes),
    visibility_state: visibility,
    retention_state: retention,
  };
  return {
    calls,
    sources: {
      session: { currentSubject: async () => subject },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: AUTH,
          emailConfirmedAt: "2026-10-01T00:00:00Z",
        }),
      },
      reads: async () => ({
        usersOf: async (accountId) => {
          calls.push(["usersOf", accountId]);
          return rows([
            { id: USER, auth_user_id: AUTH, account_state: "active" },
          ]);
        },
        staffProfilesOf: async (userId) => {
          calls.push(["staffProfilesOf", userId]);
          return rows(staffRows);
        },
        documentPreviewOf: async (resourceId) => {
          calls.push(["documentPreviewOf", resourceId]);
          return rows(metadata ?? [row]);
        },
      }),
      writes: async () => ({}),
      clock: () => Date.parse("2026-12-01T12:00:00Z"),
      resources: async () => ({
        authorizeAccess: async (resourceId, kind) => {
          calls.push(["authorizeAccess", resourceId, kind]);
          return access === "authorized"
            ? {
                kind: "answer",
                outcome: "authorized",
                value: `resources/${resourceId}/original`,
              }
            : { kind: "answer", outcome: access, value: null };
        },
      }),
      storage: async () => ({
        store: async () => false,
        signedUrl: async (resourceId, disposition) => {
          calls.push(["signedUrl", resourceId, disposition]);
          return SIGNED;
        },
      }),
      content: async () => ({
        read: async (url, resourceId, maxBytes) => {
          calls.push(["read", url, resourceId, maxBytes]);
          return bytes;
        },
      }),
      digest: async (value) => digestOfBytes(value),
    },
  };
}

test("P16C-2. a preview reads the verified staff member, then the document's metadata under the database's policy, then asks the database to authorize the exact resource (the download's own path), signs an inline address only then and reads the bytes last, which must be exactly the recorded size, digest and type", async () => {
  for (const [bytes, mime] of [
    [PNG, "image/png"],
    [JPEG, "image/jpeg"],
    [WEBP, "image/webp"],
  ]) {
    const w = previewWorld({ bytes, mime });
    const view = await previewStaffPracticeAreaDocument(w.sources, DOC);
    assert.equal(view.status, "ready", mime);
    assert.equal(view.mediaType, mime);
    assert.deepEqual([...view.bytes], [...bytes]);
    assert.deepEqual(w.calls, [
      ["usersOf", AUTH],
      ["staffProfilesOf", USER],
      ["documentPreviewOf", DOC],
      ["authorizeAccess", DOC, "practice_area_document"],
      ["signedUrl", DOC, "inline"],
      ["read", SIGNED, DOC, bytes.byteLength],
    ]);
  }
  assert.deepEqual(DOCUMENT_PREVIEW_COLUMNS, [
    "id",
    "resource_kind",
    "mime_type",
    "byte_size",
    "content_digest",
    "visibility_state",
    "retention_state",
  ]);
  // The adapter reads exactly those columns of exactly that one resource of
  // the practice-area kind, under the request's own session.
  const adapter = codeOf(
    read("src/infrastructure/staff/staff-practice-area-adapter.ts"),
  );
  assert.ok(
    adapter.includes(
      '.select(DOCUMENT_PREVIEW_COLUMNS.join(", "))\n                  .eq("id", resourceId)\n                  .eq("resource_kind", "practice_area_document")\n                  .limit(2),',
    ),
  );
  assert.ok(adapter.includes("content: createSignedContentSource(),"));
  assert.ok(adapter.includes("digest: sha256ContentDigest,"));
});

test("P16C-3. a preview is refused (the same not-found answer as an unknown id) for anyone signed out, anyone without an active staff profile, a document outside the reviewer's scope or not authorized by the database (aal1 included), a PDF or any other type, bytes that do not begin with the recorded type's signature, another size or digest, a document over the limit, not available or held; nothing is authorized, signed or read past the first refusal", async () => {
  const cases = [
    ["signed out", { subject: null }, []],
    ["not staff", { staffRows: [] }, ["usersOf", "staffProfilesOf"]],
    [
      "staff not active",
      {
        staffRows: [{ id: STAFF, user_id: USER, staff_state: "deactivated" }],
      },
      ["usersOf", "staffProfilesOf"],
    ],
    // The resources' metadata policy answers nothing outside the reviewer's
    // scope (or at aal1): nothing is asked of the database's authorization.
    [
      "out of scope (metadata)",
      { metadata: [] },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "a PDF",
      { bytes: PDF, mime: "application/pdf" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "an SVG",
      { mime: "image/svg+xml" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "over the limit",
      { size: RESOURCE_BYTE_CEILING + 1 },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "pending",
      { visibility: "pending" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "retention ended",
      { retention: "expired" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    [
      "no digest recorded",
      { digest: "sha256:short" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf"],
    ],
    // The database's own authorization refuses (no scope, its own profile,
    // aal1), says not available, or a Legal Hold: nothing is signed.
    [
      "refused by the database",
      { access: "refused" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf", "authorizeAccess"],
    ],
    [
      "held",
      { access: "held" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf", "authorizeAccess"],
    ],
    [
      "not available",
      { access: "not_available" },
      ["usersOf", "staffProfilesOf", "documentPreviewOf", "authorizeAccess"],
    ],
    // Bytes that are not what was recorded.
    [
      "declared PNG, bytes JPEG",
      { bytes: JPEG, mime: "image/png" },
      [
        "usersOf",
        "staffProfilesOf",
        "documentPreviewOf",
        "authorizeAccess",
        "signedUrl",
        "read",
      ],
    ],
    [
      "declared JPEG, bytes PDF",
      { bytes: PDF, mime: "image/jpeg" },
      [
        "usersOf",
        "staffProfilesOf",
        "documentPreviewOf",
        "authorizeAccess",
        "signedUrl",
        "read",
      ],
    ],
    [
      "another digest",
      { digest: `sha256:${"0".repeat(64)}` },
      [
        "usersOf",
        "staffProfilesOf",
        "documentPreviewOf",
        "authorizeAccess",
        "signedUrl",
        "read",
      ],
    ],
    [
      "another size",
      { size: PNG.byteLength + 1 },
      [
        "usersOf",
        "staffProfilesOf",
        "documentPreviewOf",
        "authorizeAccess",
        "signedUrl",
        "read",
      ],
    ],
  ];
  for (const [label, options, expected] of cases) {
    const w = previewWorld(options);
    const view = await previewStaffPracticeAreaDocument(w.sources, DOC);
    assert.deepEqual(view, { status: "not-found" }, label);
    assert.deepEqual(
      w.calls.map((call) => call[0]),
      expected,
      label,
    );
  }
  // Anything but a canonical id reads nothing at all.
  for (const value of ["", "x", `${DOC}/x`, `${DOC} `, null, 1]) {
    const w = previewWorld();
    assert.deepEqual(
      await previewStaffPracticeAreaDocument(w.sources, value),
      { status: "not-found" },
      String(value),
    );
    assert.deepEqual(w.calls, []);
  }
  // A failed read on the way is unavailable (the route still answers 404).
  const failing = previewWorld();
  failing.sources.content = async () => ({ read: async () => null });
  assert.deepEqual(
    await previewStaffPracticeAreaDocument(failing.sources, DOC),
    { status: "unavailable" },
  );
});

test("P16C-4. the route's answer: the step-up gate first, then the preview; an image is served inline, never stored, with its type from a fixed table and exactly these headers; anything else is a bodiless 404 that never stores", async () => {
  const ready = async () => ({
    status: "ready",
    mediaType: "image/png",
    bytes: PNG,
  });
  const served = await staffDocumentPreview(DOC, async () => true, {}, ready);
  assert.equal(served.outcome, "served");
  assert.equal(served.response.status, 200);
  assert.deepEqual(Object.fromEntries(served.response.headers), {
    "cache-control": "no-store, private",
    "content-disposition": "inline",
    "content-length": String(PNG.byteLength),
    "content-type": "image/png",
  });
  assert.equal(PREVIEW_CACHE_CONTROL, "no-store, private");
  assert.deepEqual(
    [...new Uint8Array(await served.response.arrayBuffer())],
    [...PNG],
  );
  const notFound = async (answer) => {
    assert.equal(answer.response.status, 404);
    assert.deepEqual(Object.fromEntries(answer.response.headers), {
      "cache-control": "no-store, private",
    });
    assert.equal((await answer.response.arrayBuffer()).byteLength, 0);
  };
  // A staff session not confirmed with the authenticator (aal1) is answered
  // before anything is read.
  let asked = 0;
  const counting = async () => {
    asked += 1;
    return ready();
  };
  const aal1 = await staffDocumentPreview(DOC, async () => false, {}, counting);
  await notFound(aal1);
  assert.equal(aal1.outcome, "not_found");
  assert.equal(asked, 0);
  // Anything but a canonical id asks nothing, not even the gate.
  let gated = 0;
  for (const value of ["x", "", `${DOC}.png`, undefined]) {
    const answer = await staffDocumentPreview(
      value,
      async () => {
        gated += 1;
        return true;
      },
      {},
      counting,
    );
    await notFound(answer);
  }
  assert.equal(gated, 0);
  assert.equal(asked, 0);
  for (const view of [
    { status: "not-found" },
    { status: "unavailable" },
    // A type outside the fixed table, whatever the preview said.
    { status: "ready", mediaType: "image/svg+xml", bytes: PNG },
  ]) {
    const answer = await staffDocumentPreview(
      DOC,
      async () => true,
      {},
      async () => view,
    );
    await notFound(answer);
    assert.equal(
      answer.outcome,
      view.status === "unavailable" ? "unavailable" : "not_found",
    );
  }
  // A preview that throws is unavailable, never a 500 with details.
  await notFound(
    await staffDocumentPreview(
      DOC,
      async () => true,
      {},
      async () => {
        throw new Error("synthetic");
      },
    ),
  );
  // The route is one call with the staff gate, writes one fixed log line
  // when a read failed, and the same-origin address is exactly its path.
  const route = codeOf(
    read("app/staff/verification/documents/[resource]/preview/route.ts"),
  );
  assert.ok(
    route.includes(
      'const answer = await staffDocumentPreview(\n    resource,\n    () => steppedUp("staff"),\n    STAFF_PRACTICE_AREA_SOURCES,\n  );',
    ),
  );
  assert.ok(route.includes('"staff_document_preview.unavailable"'));
  assert.equal(
    staffDocumentPreviewPath(DOC),
    `/staff/verification/documents/${DOC}/preview`,
  );
  for (const value of ["x", "", null, `../${DOC}`]) {
    assert.equal(staffDocumentPreviewPath(value), null);
  }
  assert.equal(
    previewSrcOf({ resourceId: DOC, available: true }),
    `/staff/verification/documents/${DOC}/preview`,
  );
  for (const available of [false, null, undefined]) {
    assert.equal(previewSrcOf({ resourceId: DOC, available }), null);
  }
});

test("P16C-5. next.config.ts gives exactly the preview's path the sandboxed image set (one segment between documents/ and preview, last so it holds at a preview address too) and leaves the page policy as it was: images, plugins and frames from nowhere new", () => {
  const config = read("next.config.ts");
  assert.ok(
    config.includes(
      '"/((?!auth/confirm$|appearance/assets/[^/]+$|attorneys/[^/]+/photo/[^/]+$|staff/verification/documents/[^/]+/preview$).*)",',
    ),
  );
  assert.ok(
    config.includes(
      '      {\n        source: "/staff/verification/documents/:resource/preview",\n        headers: ASSET_HEADERS,\n      },\n      // DEV-001 pass 7: non-production only (see NOT_INDEXED_RULES).\n      ...NOT_INDEXED_RULES,',
    ),
  );
  for (const directive of [
    "\"img-src 'self'\",",
    "\"object-src 'none'\",",
    "\"style-src 'self'\",",
    "\"default-src 'self'\",",
  ]) {
    assert.ok(config.includes(directive), directive);
  }
  assert.equal(config.match(/img-src/g).length, 1);
});

test("P16C-6. the signed content reader accepts only the address the storage port issues for this resource on the configured origin, follows no redirect, stores nothing, and stops as soon as more bytes arrive than allowed", async () => {
  assert.equal(signedAddressFor(SIGNED, DOC, PROJECT)?.href, SIGNED);
  assert.equal(signedAddressFor(SIGNED, DOC, `${PROJECT}/`)?.href, SIGNED);
  const local = `http://127.0.0.1:54321/storage/v1/object/sign/rosuno-private-resources/resources/${DOC}/original?token=abc`;
  assert.equal(
    signedAddressFor(local, DOC, "http://127.0.0.1:54321")?.href,
    local,
  );
  for (const [url, resource, origin] of [
    [SIGNED, id(702), PROJECT],
    [SIGNED, DOC, "https://zyxwvutsrqponmlkjihg.supabase.co"],
    [SIGNED, DOC, "https://example.invalid"],
    [`${SIGNED}&download=`, DOC, PROJECT],
    [`${SIGNED}#x`, DOC, PROJECT],
    [`${SIGNED}&token=two`, DOC, PROJECT],
    [SIGNED.replace("token=", "t="), DOC, PROJECT],
    [SIGNED.replace("https://", "https://user:pass@"), DOC, PROJECT],
    [SIGNED.replace("https://", "http://"), DOC, PROJECT],
    [SIGNED.replace("/sign/", "/public/"), DOC, PROJECT],
    [SIGNED.replace("rosuno-private-resources", "other"), DOC, PROJECT],
    [SIGNED.replace("/original", "/original/.."), DOC, PROJECT],
    [SIGNED.replace("s1.x-y", "bad token"), DOC, PROJECT],
    ["not a url", DOC, PROJECT],
    [SIGNED, DOC, undefined],
  ]) {
    assert.equal(signedAddressFor(url, resource, origin), null, url);
  }
  const stream = (chunks) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      }),
    );
  assert.deepEqual(
    [
      ...(await boundedBytes(
        stream([PNG.subarray(0, 5), PNG.subarray(5)]),
        64,
      )),
    ],
    [...PNG],
  );
  assert.equal(await boundedBytes(stream([PNG, PNG]), PNG.byteLength), null);
  assert.equal(
    await boundedBytes(
      new Response(PNG, { headers: { "content-length": "999999999" } }),
      64,
    ),
    null,
  );
  const fetched = [];
  const reader = await createSignedContentSource(
    { NEXT_PUBLIC_SUPABASE_URL: PROJECT },
    async (input, init) => {
      fetched.push([input, init.redirect, init.cache, init.credentials]);
      return new Response(PNG, { status: 200 });
    },
    1000,
  )();
  assert.deepEqual([...(await reader.read(SIGNED, DOC, 64))], [...PNG]);
  assert.deepEqual(fetched, [[SIGNED, "error", "no-store", "omit"]]);
  // Another resource's address, a ceiling above the document limit and a
  // non-200 answer read nothing usable.
  assert.equal(await reader.read(SIGNED, id(702), 64), null);
  assert.equal(await reader.read(SIGNED, DOC, RESOURCE_BYTE_CEILING + 1), null);
  assert.equal(fetched.length, 1);
  const refused = await createSignedContentSource(
    { NEXT_PUBLIC_SUPABASE_URL: PROJECT },
    async () => new Response(PNG, { status: 403 }),
    1000,
  )();
  assert.equal(await refused.read(SIGNED, DOC, 64), null);
  const slow = await createSignedContentSource(
    { NEXT_PUBLIC_SUPABASE_URL: PROJECT },
    () => new Promise(() => {}),
    20,
  )();
  assert.equal(await slow.read(SIGNED, DOC, 64), null);
});

test("P16C-7. a document tile previews an image of this site as a thumbnail that opens a larger preview in place (a disclosure, no script) with a link to the image on its own; a PDF stays a tile with its own Open; the record and the practice-area review give their tiles the preview address", async () => {
  const tile = await load("src/presentation/document-tile.tsx");
  const src = `/staff/verification/documents/${DOC}/preview`;
  const image = renderToStaticMarkup(
    createElement(tile.DocumentTile, {
      name: "Supporting document 1",
      mimeType: "image/jpeg",
      byteSize: 186000,
      sameOriginSrc: src,
      action: createElement("button", { type: "submit" }, "Download"),
    }),
  );
  assert.ok(
    image.includes(
      `<details class="rz-doc__pv"><summary class="rz-doc__pvs"><img class="rz-doc__img" src="${src}" alt="Supporting document 1" loading="lazy" decoding="async"/><span class="rz-doc__pvl" data-when="closed">Enlarge</span><span class="rz-doc__pvl" data-when="open">Close the preview</span></summary><a class="rz-doc__full" href="${src}" target="_blank" rel="noopener noreferrer">Open the image on its own</a></details>`,
    ),
  );
  assert.equal(image.match(/<img\b/g).length, 1);
  assert.ok(image.includes("JPEG image · 186 KB"));
  assert.ok(image.includes("Download"));
  const pdf = renderToStaticMarkup(
    createElement(tile.DocumentTile, {
      name: "Supporting document 2",
      mimeType: "application/pdf",
      byteSize: 412000,
      sameOriginSrc: src,
    }),
  );
  assert.doesNotMatch(pdf, /<img|<details|<iframe|<object|<embed/);
  assert.ok(pdf.includes('data-preview="tile"'));
  for (const file of [
    "app/staff/verification/record.tsx",
    "app/staff/verification/practice-areas/[authorisation]/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.ok(code.includes("sameOriginSrc={previewSrcOf(document)}"), file);
    assert.doesNotMatch(
      code,
      /<iframe|<object|<embed|srcDoc|style=\{|dangerouslySetInnerHTML/,
      file,
    );
  }
  assert.equal(
    codeOf(read("app/staff/verification/record.tsx")).match(
      /sameOriginSrc=\{previewSrcOf\(document\)\}/g,
    ).length,
    2,
  );
  // The open preview is CSS only.
  const css = read("app/styles/product-attorney.css");
  assert.ok(css.includes(".rz-doc:has(> .rz-doc__pv[open]) {"));
  assert.ok(css.includes(".rz-doc__pv[open] .rz-doc__img {"));
});

// ---------------------------------------------------------------------------
// 2. The staff record: index, what waits on staff, long forms collapsed
// ---------------------------------------------------------------------------

test("P16C-8. the record opens with one line of what waits on staff and an index of its sections (each an anchor the record holds), kept in view on a wide screen and a sideways row of chips on a phone", async () => {
  assert.deepEqual(
    waitingOnStaffOf({ toVerify: 2, toDecide: 2, applicationDecision: true }),
    [
      "2 records to verify",
      "2 practice areas to decide",
      "the application decision",
    ],
  );
  assert.deepEqual(
    waitingOnStaffOf({ toVerify: 1, toDecide: 1, applicationDecision: false }),
    ["1 record to verify", "1 practice area to decide"],
  );
  assert.deepEqual(
    waitingOnStaffOf({ toVerify: 0, toDecide: 0, applicationDecision: false }),
    [],
  );
  assert.equal(
    nothingWaitingOf("applicant"),
    "nothing right now; the application is with the applicant.",
  );
  assert.equal(nothingWaitingOf("approved"), "nothing right now.");
  assert.deepEqual(
    recordSectionsOf(true).map((section) => section.label),
    [
      "Status",
      "Application",
      "Verification",
      "Practice areas",
      "Documents",
      "Eligibility",
      "Information request",
    ],
  );
  assert.deepEqual(
    recordSectionsOf(false).map((section) => section.label),
    ["Status", "Verification", "Practice areas", "Documents", "Eligibility"],
  );
  const record = codeOf(read("app/staff/verification/record.tsx"));
  for (const section of RECORD_SECTIONS) {
    assert.ok(record.includes(`id="${section.href.slice(1)}"`), section.href);
  }
  // The line and the index come first, then the "Recorded" notice and the
  // status block.
  const first = record.indexOf(
    "<WaitingOnStaff items={waitingOnStaff} none={nothingWaiting} />",
  );
  const index = record.indexOf(
    '<RecordIndex label="Sections of this record" entries={sectionIndex} />',
  );
  const notice = record.indexOf("<RecordedNotice />");
  assert.ok(first > 0 && first < index && index < notice);
  // What waits is counted from what the record already read: the records
  // still on file that can take evidence and have none, and the practice
  // areas the review's own rule still offers to ask more about (submitted
  // or under review).
  // DEV-001 release 6 (pass 18a) re-pin (LIFECYCLE 1.4 item 1): and a
  // licence whose evidence records no accepted status.
  assert.ok(
    record.includes(
      'const toVerify = verifiable.filter(\n    (record) =>\n      record.canRecordFinding &&\n      (record.evidence.length === 0 ||\n        (record.kind === "license" && record.status === null)),\n  );',
    ),
  );
  assert.ok(
    record.includes(
      'reviewActionsOf(review.header, review.openRequest).includes(\n          "request_information",\n        );',
    ),
  );
  const presentation = await load("src/presentation/staff-record.tsx");
  const html = renderToStaticMarkup(
    createElement("div", null, [
      createElement(presentation.WaitingOnStaff, {
        key: "w",
        items: ["2 records to verify", "2 practice areas to decide"],
        none: "nothing right now.",
      }),
      createElement(presentation.RecordIndex, {
        key: "i",
        label: "Sections of this record",
        entries: recordSectionsOf(true),
      }),
    ]),
  );
  assert.ok(
    html.includes(
      '<p class="st-waiton" data-waiting="yes"><b>Waiting on staff:</b> 2 records to verify · 2 practice areas to decide</p>',
    ),
  );
  assert.ok(
    html.includes(
      '<nav class="st-rindex" aria-label="Sections of this record"><ul><li><a href="#staff-review-status">Status</a></li><li><a href="#staff-review-application">Application</a></li>',
    ),
  );
  const none = renderToStaticMarkup(
    createElement(presentation.WaitingOnStaff, {
      items: [],
      none: "nothing right now.",
    }),
  );
  assert.ok(none.includes('data-waiting="no"'));
  assert.ok(none.includes("nothing right now."));
  const css = read("app/styles/product-staff.css");
  assert.match(
    css,
    /\.W\.st \.st-rindex \{\n {2}position: sticky;\n {2}top: 0;/,
  );
  assert.match(
    css,
    /@media \(max-width: 700px\) \{\n {2}\.W\.st \.st-rindex \{\n {4}position: static;[\s\S]*?overflow-x: auto;/,
  );
  assert.ok(css.includes("scroll-margin-top: 64px;"));
});

test("P16C-9. 'Record verification evidence' and 'Add a discipline record' are each behind a disclosure closed by default, opened by themselves after anything but success, and nothing is removed from the record", async () => {
  const forms = await load("app/staff/verification/forms.tsx", {
    "./actions.ts": ACTIONS_STUB,
  });
  const evidence = renderToStaticMarkup(
    createElement(forms.EvidenceForm, {
      disclosure: {
        summary: "Record verification evidence",
        hint: "2 records without evidence yet",
      },
      claims: [
        {
          kind: "license",
          id: id(11),
          label: "Licence · Synthetic State A",
          licenceStatuses: null,
          disciplineStatuses: null,
        },
      ],
      children: createElement("p", null, "Synthetic note"),
    }),
  );
  assert.ok(
    evidence.startsWith(
      '<details class="rz-disclosure st-formdisc"><summary class="rz-disclosure__summary"><span class="st-formdisc__t"><span>Record verification evidence</span><span class="st-formdisc__h">2 records without evidence yet</span></span>',
    ),
  );
  assert.doesNotMatch(evidence, /<details[^>]* open/);
  assert.ok(evidence.includes('id="evidence-form"'));
  assert.ok(evidence.includes("Synthetic note"));
  const discipline = renderToStaticMarkup(
    createElement(forms.DisciplineForm, {
      disclosure: { summary: "Add a discipline record found at a source" },
      attorney: id(12),
      jurisdictions: [{ value: id(13), label: "Synthetic State A" }],
      statuses: null,
    }),
  );
  assert.ok(
    discipline.startsWith(
      '<details class="rz-disclosure st-formdisc"><summary class="rz-disclosure__summary"><span class="st-formdisc__t"><span>Add a discipline record found at a source</span></span>',
    ),
  );
  assert.doesNotMatch(discipline, /<details[^>]* open/);
  // Without a disclosure, a form is drawn as before.
  const plain = renderToStaticMarkup(
    createElement(forms.EvidenceForm, { claims: [] }),
  );
  assert.match(plain, /^<form [^>]*class="st-evform" id="evidence-form"/);
  assert.doesNotMatch(plain, /<details class="rz-disclosure/);
  const code = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(
    code.includes(
      'if (state.status !== "idle" && state.status !== "recorded") {\n      setOpen(true);\n    }',
    ),
  );
  assert.equal(code.match(/useDisclosureFor\(state\)/g).length, 2);
  const record = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(record.includes('summary: "Record verification evidence",'));
  assert.ok(
    record.includes('summary: "Add a discipline record found at a source",'),
  );
  assert.equal(record.match(/<EvidenceForm\b/g).length, 1);
  assert.equal(record.match(/<DisciplineForm\b/g).length, 1);
  // DEV-001 (pass 18f): the evidence form moved beside each record; the
  // one "Not available yet" note (automated and AI-assisted checks) stays
  // once in "Other checks", whether findings are open or not.
  assert.equal(record.match(/<NotAvailableYet\b/g).length, 1);
  assert.ok(
    record.includes('what={["Run an automated check", "Use AI assistance"]}'),
  );
});

// ---------------------------------------------------------------------------
// 3. Information-request asks match the five-section application
// ---------------------------------------------------------------------------

test("P16C-10. the profile ask names the application's Personal information (the name shown to clients and years in practice), never the headline or the about text the workspace prepares; every ask is one the applicant can act on in the application", () => {
  assert.equal(
    PERSONAL_INFORMATION_ASK,
    "Check and correct your personal information: the name shown to clients and your years in practice",
  );
  const asks = informationAsksOf([
    { kind: "license", jurisdiction: "State A", title: "L", evidence: [] },
    {
      kind: "insurance",
      jurisdiction: "State A",
      title: "I",
      evidence: [{ discrepancy: true }],
    },
  ]);
  assert.deepEqual(asks, [
    "Check and correct your licence details · State A",
    "Correct or withdraw your insurance · State A",
    PERSONAL_INFORMATION_ASK,
  ]);
  for (const ask of asks) {
    assert.doesNotMatch(ask, /headline|about you|biography|photo|upload/i);
    assert.ok(ask.length <= 200, ask);
  }
  assert.doesNotMatch(
    codeOf(read("src/presentation/staff-review-labels.ts")),
    /Complete your profile/,
  );
});

// ---------------------------------------------------------------------------
// 4. The polish sweep
// ---------------------------------------------------------------------------

test("P16C-11. staff read plain words, not codes: payment and consultation states, the activity log's actions, performers and records, and the review items; an unknown code reads in words made from it, never bare", () => {
  for (const [state, label] of Object.entries(STAFF_PAYMENT_STATE_LABELS)) {
    assert.equal(paymentStateText(state), label);
  }
  assert.equal(paymentStateText(null), "No payment");
  assert.equal(
    paymentStateText("synthetic_state"),
    "Payment state not recognised",
  );
  assert.equal(consultationStateText("no_show"), "Did not take place");
  assert.equal(consultationStateText("synthetic"), "State not recognised");
  assert.equal(codeWordsOf("payment.authorized"), "Payment authorized");
  assert.equal(
    codeWordsOf("resource_access_authorized"),
    "Resource access authorized",
  );
  assert.equal(auditResourceTypeLabelOf("payment_transaction"), "Payments");
  assert.equal(auditResourceTypeLabelOf("synthetic_thing"), "Synthetic thing");
  assert.equal(auditActorLabelOf("system"), "Rosuno (automatic)");
  assert.equal(auditActorLabelOf("synthetic_actor"), "Synthetic actor");
  for (const label of [
    ...Object.values(AUDIT_RESOURCE_TYPE_LABELS),
    ...Object.values(AUDIT_ACTOR_LABELS),
  ]) {
    assert.doesNotMatch(label, /_/);
  }
  // No staff page this pass touched renders an enum by replacing its
  // underscores; the codes and identifiers stay under Technical details.
  for (const file of [
    "app/staff/consultations/page.tsx",
    "app/staff/consultations/[consultation]/page.tsx",
    "app/staff/complaints/[case]/page.tsx",
    "app/staff/finance/exceptions/page.tsx",
    "app/staff/review-item-list.tsx",
    "app/staff/break-glass/[grant]/page.tsx",
    "app/staff/jobs/page.tsx",
    "app/staff/audit/page.tsx",
  ]) {
    assert.doesNotMatch(codeOf(read(file)), /\.replaceAll\("_", " "\)/, file);
  }
  const payment = codeOf(read("app/staff/finance/[payment]/page.tsx"));
  assert.doesNotMatch(payment, /\(\$\{payment\.requestId\}\)/);
  assert.ok(payment.includes('["Request", payment.requestId],'));
});

test("P16C-12. a payment exception card says what happened, its state and the next step in plain words, links the payment and the consultation records through existing reads, and keeps the codes and the evidence under Technical details", () => {
  const types = [
    "amount_mismatch",
    "currency_mismatch",
    "environment_mismatch",
    "provider_reference_mismatch",
    "provider_state_contradiction",
    "reconciliation_mismatch",
    "unknown_payment_reference",
    "unexpected_provider_capture",
    "unexpected_provider_refund",
    "authorization_after_terminal",
    "checkout_after_terminal",
    "capture_failed",
    "capture_gate_closed",
    "capture_unavailable_at_completion",
    "refund_failed",
    "provider_operation_exhausted",
    "ledger_allocation_invalid",
    "funds_retained_after_request_end",
    "dispute_opened",
    "dispute_updated",
    "dispute_closed",
    "cancellation_payment_review",
    "outcome_payment_review",
  ];
  const titles = new Set();
  for (const type of types) {
    const words = paymentExceptionWordsOf(type);
    assert.notEqual(words.title, "Payment exception", type);
    assert.doesNotMatch(`${words.title} ${words.happened}`, /_/, type);
    titles.add(words.title);
  }
  assert.equal(titles.size, types.length);
  assert.equal(
    paymentExceptionWordsOf("future_type").title,
    "Payment exception",
  );
  assert.equal(
    reviewItemWordsOf("media_room_missing").title,
    "Consultation room missing",
  );
  assert.equal(reviewItemWordsOf("future_type").title, "Review item");
  assert.equal(severityLabelOf("critical"), "Critical");
  assert.equal(severityLabelOf("x"), "Priority not recorded");
  assert.equal(
    sourceLabelOf("external_event_receipt"),
    "A notice from the payment provider",
  );
  assert.equal(sourceLabelOf("x"), "Another Rosuno record");
  const open = { status: "open", assigned: false, assignedToMe: false };
  const mine = { status: "open", assigned: true, assignedToMe: true };
  const theirs = { status: "open", assigned: true, assignedToMe: false };
  const resolved = { status: "resolved", assigned: true, assignedToMe: true };
  assert.equal(exceptionStateOf(open), "Open · not assigned yet");
  assert.equal(exceptionStateOf(mine), "Open · assigned to you");
  assert.equal(
    exceptionStateOf(theirs),
    "Open · assigned to another staff member",
  );
  assert.equal(exceptionStateOf(resolved), "Resolved");
  assert.match(
    exceptionNextStepOf(open),
    /^Assign it to yourself, compare the payment record/,
  );
  assert.match(exceptionNextStepOf(mine), /^Compare the payment record/);
  assert.match(
    exceptionNextStepOf(theirs),
    /^Another staff member is handling it/,
  );
  assert.match(exceptionNextStepOf(resolved), /^Nothing more to do/);
  assert.match(
    exceptionNextStepOf(mine, "review"),
    /^Look at the record it concerns/,
  );
  const page = codeOf(read("app/staff/finance/exceptions/page.tsx"));
  for (const fragment of [
    '["State", exceptionStateOf(exception)],',
    "<b>What happened</b>\n                  {words.happened}",
    "<b>Next step</b>\n                  {exceptionNextStepOf(exception)}",
    "await resolveFinancePaymentConsultation(FINANCE_SOURCES, paymentId),",
    "href={staffConsultationPathFor(consultationId)}",
    "Open the payment record",
    "Open the consultation record",
    '["Evidence kept", exception.evidence],',
    '["Type", exception.exceptionType],',
  ]) {
    assert.ok(page.includes(fragment), fragment);
  }
  // No new write: the card's only forms are the existing ones.
  assert.equal(page.match(/<AssignExceptionForm\b/g).length, 1);
  assert.equal(page.match(/<ResolveExceptionForm\b/g).length, 1);
  assert.doesNotMatch(page, /<QuietNote>\{exception\.evidence\}/);
});

test("P16C-13. each dashboard figure links the filtered list it counts, and a figure of zero says what zero means", () => {
  const NOW = Date.parse("2026-11-29T15:00:00.000Z");
  const queue = (name, value) => ({ queue: name, value, marker_at: null });
  const zero = queueCountsOf(QUEUE_NAMES.map((name) => queue(name, 0)));
  const dashboard = (market) => ({
    counts: { kind: "ready", value: zero },
    schedule: { kind: "ready", value: { items: [], complete: true } },
    marketplace:
      market === null
        ? null
        : {
            kind: "ready",
            value: {
              total: market,
              byJurisdiction: new Map(),
            },
          },
    jurisdictionNames: new Map(),
  });
  const tiles = dashboardTiles(
    dashboard({ listed: 0, availableNow: 0, scheduled: 0 }),
    ["referrals", "consultations", "verification"],
    NOW,
  );
  assert.deepEqual(
    tiles.map((tile) => [tile.id, tile.value, tile.href, tile.note]),
    [
      [
        "awaiting",
        0,
        AWAITING_HREF,
        { kind: "text", text: "No request is waiting for an attorney" },
      ],
      [
        "upcoming",
        0,
        "/staff/consultations?view=upcoming",
        { kind: "text", text: "No confirmed consultation in the next 14 days" },
      ],
      [
        "live",
        0,
        "/staff/consultations?view=upcoming",
        { kind: "text", text: "No consultation is live" },
      ],
      [
        "talk-now",
        0,
        APPROVED_HREF,
        { kind: "text", text: "No attorney is listed yet" },
      ],
    ],
  );
  assert.equal(AWAITING_HREF, "/staff/consultations?view=awaiting");
  assert.equal(APPROVED_HREF, "/staff/attorneys?section=approved");
  // Without the bookings page, the awaiting figure links the referrals.
  assert.equal(
    dashboardTiles(dashboard(null), ["referrals"], NOW)[0].href,
    "/staff/referrals",
  );
  const listed = dashboardTiles(
    dashboard({ listed: 3, availableNow: 0, scheduled: 2 }),
    ["verification"],
    NOW,
  );
  assert.deepEqual(listed[0].note, {
    kind: "text",
    text: "No listed attorney is available right now · 2 take scheduled requests",
  });
  const fallbacks = dashboardTiles(
    dashboard(null),
    ["verification", "complaints", "finance", "data-requests"],
    NOW,
  );
  assert.deepEqual(
    fallbacks.map((tile) => [tile.id, tile.note.text]),
    [
      ["applications", "No application is waiting for review"],
      ["complaints", "No complaint is open"],
      ["payment-exceptions", "No payment exception is open"],
      ["data-requests", "No data request is waiting"],
    ],
  );
  for (const tile of [...tiles, ...fallbacks]) {
    const path = tile.href.split("?")[0];
    assert.ok(existsSync(new URL(`app${path}/page.tsx`, appRoot)), tile.href);
  }
});

test("P16C-14. the activity log's filters are choices: the period in the viewer's own days (posting the exact UTC minute of each edge, which the server reads strictly; whole UTC days still read as before), the event type and who performed it; the exact code and identifiers stay under Technical filters", () => {
  const query = (search) => auditQueryOf(search).query;
  assert.deepEqual(
    query({ from: "2026-11-01T05:00", until: "2026-11-03T05:00" }),
    {
      from: "2026-11-01T05:00:00.000Z",
      until: "2026-11-03T05:00:00.000Z",
      actionCode: null,
      resourceType: null,
      resourceId: null,
      performerType: null,
      performerId: null,
      securityOnly: false,
    },
  );
  assert.equal(
    query({ from: "2026-11-01", until: "2026-11-02" }).until,
    "2026-11-03T00:00:00.000Z",
  );
  assert.deepEqual(
    auditQueryOf({ from: "2026-11-01T05:00" }).values.from,
    "2026-11-01T05:00",
  );
  for (const bad of [
    { from: "2026-11-01T24:00" },
    { from: "2026-02-30T10:00" },
    { from: "2026-11-01T10:60" },
    { from: "2026-11-01T10:00:00" },
    { from: "2026-11-01T10:00Z" },
    { from: "2026-11-03T05:00", until: "2026-11-03T05:00" },
    { from: "2026-11-03T05:00", until: "2026-11-01T05:00" },
  ]) {
    assert.equal(query(bad), null, JSON.stringify(bad));
  }
  // The local day fields, in a zone with daylight saving time (a child
  // process with its own TZ): the start of the chosen day, and the start of
  // the day after the last one; read back as the same days.
  const module = pathToFileURL(
    fileURLToPath(new URL("src/presentation/local-datetime.ts", appRoot)),
  ).href;
  const probe = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { utcEdgeOf, localDayOf } from ${JSON.stringify(module)};
console.log(JSON.stringify([
  utcEdgeOf("2026-11-01", "start"), utcEdgeOf("2026-11-01", "end"),
  utcEdgeOf("2026-03-08", "end"), utcEdgeOf("2026-02-30", "start"), utcEdgeOf("", "end"),
  localDayOf("2026-11-01T04:00", "start"), localDayOf("2026-11-02T05:00", "end"),
  localDayOf("2026-11-01", "end"), localDayOf("junk", "start"),
]));`,
    ],
    { env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8" },
  );
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout), [
    "2026-11-01T04:00",
    "2026-11-02T05:00",
    "2026-03-09T04:00",
    "",
    "",
    "2026-11-01",
    "2026-11-01",
    "2026-11-01",
    "",
  ]);
  const page = codeOf(read("app/staff/audit/page.tsx"));
  for (const fragment of [
    '<LocalDayField\n                id="audit-from"\n                name="from"\n                label="From"\n                edge="start"\n                initial={values.from}\n              />',
    '<LocalDayField\n                id="audit-until"\n                name="until"\n                label="Until (included)"\n                edge="end"\n                initial={values.until}\n              />',
    'name="resource_type"\n                label="Event type"',
    'name="performer_type"\n                label="Performed by"',
    "<summary>Technical filters</summary>",
    "<LocalTime at={event.occurredAt} />",
    "{codeWordsOf(event.actionCode)}",
  ]) {
    assert.ok(page.includes(fragment), fragment);
  }
  assert.equal(page.match(/<SelectField\b/g).length, 2);
  // The day field posts only its hidden value, under the field's name.
  const field = codeOf(read("src/presentation/local-day-field.tsx"));
  assert.ok(
    field.includes('<input type="hidden" name={name} value={posted} />'),
  );
  assert.doesNotMatch(field, /<TextField[^>]*\bname=/);
});

test("P16C-15. a person reads every time this pass touched in their own zone: no client, attorney or staff page it converted formats a UTC text, and the notes say so", () => {
  for (const file of [
    "app/attorney/consultations/history/page.tsx",
    "app/attorney/consultations/[consultation]/page.tsx",
    "app/attorney/reviews/page.tsx",
    "app/attorney/earnings/page.tsx",
    "app/attorney/notifications/page.tsx",
    "app/attorney/documents/page.tsx",
    "app/attorney/messages/page.tsx",
    "app/attorney/dashboard/page.tsx",
    "app/client/documents/page.tsx",
    "app/client/payments/page.tsx",
    "app/client/privacy/page.tsx",
    "app/client/messages/page.tsx",
    "app/client/consultations/[consultation]/page.tsx",
    "app/client/intakes/[intake]/page.tsx",
    "app/(public)/find-an-attorney/select/forms.tsx",
    "app/staff/break-glass/page.tsx",
    "app/staff/break-glass/[grant]/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /\b(?:utcText|whenText|clockText|dayText|utcDateTime)\(|\.toISOString\(\)\.slice\(0, 16\)/,
      file,
    );
    assert.ok(code.includes("<LocalTime"), file);
  }
  // The jobs keep the exact UTC instant only under each job's Technical
  // details.
  const jobs = codeOf(read("app/staff/jobs/page.tsx"));
  assert.equal(jobs.match(/\butcDateTime\(/g).length, 1);
  assert.ok(
    jobs
      .slice(jobs.indexOf("<TechnicalDetails"))
      .includes('["Created, exact UTC", utcDateTime(job.createdAt)],'),
  );
  assert.ok(jobs.includes("return <LocalTime at={timestamp} />;"));
  // The request pages keep only the countdown's first-render fallback.
  const request = codeOf(read("app/attorney/requests/[request]/page.tsx"));
  assert.equal(request.match(/\butcText\(/g).length, 2);
  assert.equal(request.match(/fallback=\{utcText\(respondBy\)\}/g).length, 2);
  assert.doesNotMatch(
    read("src/presentation/workspace-labels.ts"),
    /Times are shown in UTC/,
  );
  assert.doesNotMatch(
    read("src/presentation/attorney-request-labels.ts"),
    /DECIDE_BY_NOTE =\n {2}"Times are in UTC/,
  );
  assert.doesNotMatch(
    codeOf(read("app/client/complaints/page.tsx")),
    /Times in UTC|\bwhenText\(/,
  );
});

test("P16C-16. the public For attorneys, How it works and Help pages exist with their fail-closed statements (no invented claim), and every header, footer and site-pages link resolves to a page or route of this site", async () => {
  for (const file of [
    "app/(public)/for-attorneys/page.tsx",
    "app/(public)/how-it-works/page.tsx",
    "app/(public)/help/page.tsx",
  ]) {
    assert.ok(existsSync(new URL(file, appRoot)), file);
  }
  const chrome = read("src/presentation/site-chrome.tsx");
  const site = read("src/presentation/public-site.tsx");
  const hrefs = new Set(
    [...`${chrome}\n${site}`.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]),
  );
  for (const literal of chrome.matchAll(/href="(\/[^"]*)"/g)) {
    hrefs.add(literal[1]);
  }
  assert.ok(hrefs.size >= 20);
  // DEV-001 release 6 (pass 17b2) re-pin: the public pages live in the
  // app/(public) route group, which adds nothing to their addresses, so a
  // link resolves to a page or route at its path in the app or in the group.
  for (const href of hrefs) {
    const path = href.split(/[?#]/)[0];
    const suffix = path === "/" ? "" : path;
    assert.ok(
      ["app", "app/(public)"].some(
        (root) =>
          existsSync(new URL(`${root}${suffix}/page.tsx`, appRoot)) ||
          existsSync(new URL(`${root}${suffix}/route.ts`, appRoot)),
      ),
      href,
    );
  }
  // The home page holds the header's "Legal matters" anchor.
  assert.ok(read("app/(public)/page.tsx").includes('id="legal-issues"'));
});
