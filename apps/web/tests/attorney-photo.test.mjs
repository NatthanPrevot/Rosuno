// DEV-001 pass 5 (Feature 4): the attorney profile photo.
//
// The application boundary over fake ports (the inspection and its 128 px
// minimum, the acknowledgment rule, the fixed outcomes, the staff decision),
// the photo route's answers (cache classes, the strong ETag and 304, the
// fixed image types, not found and unavailable), the public photo read, the
// adapter's literal calls, and the source contracts of the route, the pages
// and the portrait. Every account, id, digest and image is synthetic test
// data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  acknowledgmentMet,
  decideAttorneyPhoto,
  inspectPhoto,
  photoPathOf,
  readAttorneyPhoto,
  removeAttorneyPhoto,
  resolveOwnPhoto,
  resolvePublicPhotoPaths,
  resolveStaffPhoto,
  uploadAttorneyPhoto,
} from "../src/application/attorney-photo.ts";
import {
  createAttorneyPhotoReads,
  createAttorneyPhotoWrites,
  photoSaveAnswerOf,
  photoTextAnswerOf,
} from "../src/infrastructure/professional/attorney-photo-adapter.ts";
import { attorneyPhoto } from "../src/presentation/attorney-photo-delivery.ts";
import {
  cleanJpeg,
  cleanPng,
  cleanWebp,
  GIF,
  idat,
  IEND,
  ihdr,
  png,
  pngChunk,
  SVG,
} from "./site-appearance-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");
const importsOf = (source) =>
  [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(1);
const ATTORNEY = id(3);
const T0 = "2026-11-29T12:00:00+00:00";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const SHA = "a".repeat(64);
const PHOTO = cleanPng(160, 160);

const rows = (value) => ({ kind: "rows", rows: value });
const UNREADABLE = { kind: "unreadable" };

const selected = (text = "[final text pending counsel]", review = true) => ({
  outcome: "selected",
  review_required: review,
  acknowledgment_text: text,
});

function world(options = {}) {
  const calls = [];
  const reads = {
    requirements: async () => {
      calls.push(["requirements"]);
      return options.requirements ?? rows([selected()]);
    },
    status: async () => {
      calls.push(["status"]);
      return options.status ?? rows([]);
    },
    content: async (attorneyId, sha) => {
      calls.push(["content", attorneyId, sha]);
      return options.content ?? rows([]);
    },
    publicDigests: async (ids) => {
      calls.push(["publicDigests", ids]);
      return options.digests ?? rows([]);
    },
    staffPhoto: async (attorneyId) => {
      calls.push(["staffPhoto", attorneyId]);
      return options.staffPhoto ?? rows([]);
    },
  };
  const answer = (value) =>
    value ?? { kind: "outcome", outcome: "applied", sha256: null };
  const writes = {
    save: async (input) => {
      calls.push(["save", input]);
      return answer(options.save);
    },
    remove: async () => {
      calls.push(["remove"]);
      return answer(options.remove);
    },
    decide: async (...args) => {
      calls.push(["decide", ...args]);
      return answer(options.decide);
    },
  };
  return {
    calls,
    sources: {
      session: { currentSubject: async () => options.subject ?? ACCOUNT },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: options.subject ?? ACCOUNT,
          emailConfirmedAt: T0,
        }),
      },
      reads: async () => (options.noReads ? null : reads),
      writes: async () => writes,
    },
  };
}

const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of entries) {
    data.append(key, value);
  }
  return data;
};
const file = (bytes, type = "image/png") =>
  new File([bytes], "synthetic", { type });

// ---------------------------------------------------------------------------
// Inspection and the acknowledgment rule
// ---------------------------------------------------------------------------

test("AP-1. a photo is a still PNG, JPEG or WebP recognized by its own signature, at most 900,000 bytes and at least 128 pixels each way; SVG, GIF, animation and anything smaller or larger are refused", () => {
  assert.equal(inspectPhoto(SVG).status, "unsupported");
  assert.equal(inspectPhoto(GIF).status, "unsupported");
  const animated = png(
    ihdr(160, 160),
    pngChunk("acTL", Buffer.alloc(8)),
    idat(160, 160),
    IEND,
  );
  assert.equal(inspectPhoto(animated).status, "animated");
  assert.equal(inspectPhoto(new Uint8Array(900_001)).status, "too_large");
  assert.equal(inspectPhoto(cleanPng(127, 160)).status, "dimensions");
  assert.equal(inspectPhoto(cleanPng(160, 64)).status, "dimensions");
  assert.equal(inspectPhoto(cleanPng(16, 16)).status, "dimensions");
  const ok = inspectPhoto(cleanPng(128, 128));
  assert.equal(ok.status, "ok");
  assert.equal(ok.mediaType, "image/png");
  assert.deepEqual([ok.width, ok.height], [128, 128]);
  assert.equal(inspectPhoto(cleanJpeg(200, 150)).mediaType, "image/jpeg");
  assert.equal(inspectPhoto(cleanWebp(130, 130)).mediaType, "image/webp");
  assert.equal(inspectPhoto("not bytes").status, "invalid");
  // The acknowledgment is needed only when one is configured.
  const configured = {
    outcome: "selected",
    reviewRequired: true,
    acknowledgmentText: "[final text pending counsel]",
  };
  assert.equal(acknowledgmentMet(configured, false), false);
  assert.equal(acknowledgmentMet(configured, true), true);
  assert.equal(
    acknowledgmentMet({ ...configured, acknowledgmentText: null }, false),
    true,
  );
});

test("AP-2. an upload is offered only under a selected configuration, needs the configured acknowledgment, is inspected before anything is sent, and sends the stripped image once with its own type and size", async () => {
  // No configuration (or none selectable): nothing is sent.
  for (const outcome of ["none", "configuration_unavailable"]) {
    const w = world({
      requirements: rows([
        { outcome, review_required: null, acknowledgment_text: null },
      ]),
    });
    assert.deepEqual(
      await uploadAttorneyPhoto(
        w.sources,
        form([
          ["photo", file(PHOTO)],
          ["acknowledged", "yes"],
        ]),
      ),
      { status: "not-offered" },
    );
    assert.ok(!w.calls.some(([name]) => name === "save"));
  }
  // The configured acknowledgment must be confirmed.
  const unconfirmed = world();
  assert.deepEqual(
    await uploadAttorneyPhoto(
      unconfirmed.sources,
      form([["photo", file(PHOTO)]]),
    ),
    { status: "acknowledgment-required" },
  );
  assert.ok(!unconfirmed.calls.some(([name]) => name === "save"));
  // A refused image is never sent.
  for (const [bytes, problem] of [
    [SVG, "unsupported"],
    [GIF, "unsupported"],
    [cleanPng(100, 100), "dimensions"],
  ]) {
    const w = world();
    assert.deepEqual(
      await uploadAttorneyPhoto(
        w.sources,
        form([
          ["photo", file(bytes)],
          ["acknowledged", "yes"],
        ]),
      ),
      { status: "image", problem },
    );
    assert.ok(!w.calls.some(([name]) => name === "save"));
  }
  // Too large or empty: refused before anything is read.
  const big = world();
  assert.deepEqual(
    await uploadAttorneyPhoto(
      big.sources,
      form([["photo", file(new Uint8Array(900_001))]]),
    ),
    { status: "image", problem: "too_large" },
  );
  assert.deepEqual(big.calls, []);
  assert.deepEqual(
    await uploadAttorneyPhoto(world().sources, form([["acknowledged", "yes"]])),
    { status: "image", problem: "invalid" },
  );
  // Confirmed: one save with the inspected image.
  const w = world();
  assert.deepEqual(
    await uploadAttorneyPhoto(
      w.sources,
      form([
        ["photo", file(PHOTO, "application/octet-stream")],
        ["acknowledged", "yes"],
      ]),
    ),
    { status: "saved", change: "uploaded" },
  );
  const saves = w.calls.filter(([name]) => name === "save");
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0][1], {
    mediaType: "image/png",
    width: 160,
    height: 160,
    contentBase64: Buffer.from(PHOTO).toString("base64"),
    acknowledged: true,
  });
  // No acknowledgment configured: none is needed, and none is claimed.
  const plain = world({ requirements: rows([selected(null, false)]) });
  assert.equal(
    (await uploadAttorneyPhoto(plain.sources, form([["photo", file(PHOTO)]])))
      .status,
    "saved",
  );
  assert.equal(
    plain.calls.find(([name]) => name === "save")[1].acknowledged,
    false,
  );
  // The database's answers.
  const answers = [
    [{ kind: "outcome", outcome: "invalid", sha256: null }, "image"],
    [{ kind: "outcome", outcome: "denied", sha256: null }, "denied"],
    [
      { kind: "outcome", outcome: "configuration_unavailable", sha256: null },
      "not-offered",
    ],
    [
      { kind: "outcome", outcome: "rate_limited", sha256: null },
      "rate-limited",
    ],
    [{ kind: "rejected" }, "unavailable"],
    [UNREADABLE, "unconfirmed"],
  ];
  for (const [save, status] of answers) {
    const answered = world({ save });
    assert.equal(
      (
        await uploadAttorneyPhoto(
          answered.sources,
          form([
            ["photo", file(PHOTO)],
            ["acknowledged", "yes"],
          ]),
        )
      ).status,
      status,
    );
  }
  // A signed-out request reads and sends nothing.
  const signedOut = world();
  signedOut.sources.session.currentSubject = async () => null;
  assert.deepEqual(
    await uploadAttorneyPhoto(
      signedOut.sources,
      form([
        ["photo", file(PHOTO)],
        ["acknowledged", "yes"],
      ]),
    ),
    { status: "sign-in-required" },
  );
  assert.deepEqual(signedOut.calls, []);
});

test("AP-3. the own photo view is the configuration and the caller's photo with its private preview address; removal sends the one remove call", async () => {
  const w = world({
    status: rows([
      {
        state: "pending_review",
        sha256: SHA,
        media_type: "image/webp",
        updated_at: T0,
      },
    ]),
  });
  const view = await resolveOwnPhoto(w.sources, ATTORNEY);
  assert.equal(view.status, "ready");
  assert.deepEqual(view.configuration, {
    outcome: "selected",
    reviewRequired: true,
    acknowledgmentText: "[final text pending counsel]",
  });
  assert.equal(view.photo.path, `/attorneys/${ATTORNEY}/photo/${SHA}.webp`);
  assert.equal(view.photo.state, "pending_review");
  // Not an attorney who may keep a photo now: denied; unreadable or
  // malformed: unavailable; a bad id builds nothing.
  assert.deepEqual(
    await resolveOwnPhoto(world({ requirements: rows([]) }).sources, ATTORNEY),
    { status: "denied" },
  );
  assert.deepEqual(
    await resolveOwnPhoto(world({ status: UNREADABLE }).sources, ATTORNEY),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await resolveOwnPhoto(
      world({ status: rows([{ state: "published", sha256: "x" }]) }).sources,
      ATTORNEY,
    ),
    { status: "unavailable" },
  );
  assert.deepEqual(await resolveOwnPhoto(world().sources, "x"), {
    status: "unavailable",
  });
  const removal = world({
    remove: { kind: "outcome", outcome: "unchanged", sha256: null },
  });
  assert.deepEqual(
    await removeAttorneyPhoto(removal.sources, form([["intent", "remove"]])),
    { status: "saved", change: "removed" },
  );
  assert.deepEqual(
    removal.calls.filter(([name]) => name === "remove"),
    [["remove"]],
  );
});

test("AP-4. the staff decision names the attorney, the digest seen and publish or reject, with an optional note; the database's answers map to the review's fixed states", async () => {
  const valid = [
    ["attorney", ATTORNEY],
    ["photo", SHA],
    ["decision", "publish"],
  ];
  const w = world();
  assert.deepEqual(await decideAttorneyPhoto(w.sources, form(valid)), {
    status: "recorded",
  });
  assert.deepEqual(
    w.calls.find(([name]) => name === "decide"),
    ["decide", ATTORNEY, SHA, "publish", null],
  );
  for (const [outcome, status] of [
    ["conflict", "not-saved"],
    ["locked", "locked"],
    ["denied", "denied"],
    ["invalid", "unavailable"],
  ]) {
    assert.equal(
      (
        await decideAttorneyPhoto(
          world({ decide: { kind: "outcome", outcome, sha256: null } }).sources,
          form(valid),
        )
      ).status,
      status,
    );
  }
  for (const bad of [
    [
      ["attorney", "x"],
      ["photo", SHA],
      ["decision", "publish"],
    ],
    [
      ["attorney", ATTORNEY],
      ["photo", "A".repeat(64)],
      ["decision", "publish"],
    ],
    [
      ["attorney", ATTORNEY],
      ["photo", SHA],
      ["decision", "approve"],
    ],
  ]) {
    const refused = world();
    assert.deepEqual(await decideAttorneyPhoto(refused.sources, form(bad)), {
      status: "unavailable",
    });
    assert.deepEqual(refused.calls, []);
  }
  const long = await decideAttorneyPhoto(
    world().sources,
    form([...valid, ["note", "x".repeat(1001)]]),
  );
  assert.equal(long.status, "invalid");
  assert.deepEqual(Object.keys(long.fieldErrors), ["note"]);
  // The staff read: the database's scope-checked photo, with its preview
  // address.
  const staff = await resolveStaffPhoto(
    world({
      staffPhoto: rows([
        {
          state: "published",
          sha256: SHA,
          media_type: "image/jpeg",
          updated_at: T0,
        },
      ]),
    }).sources,
    ATTORNEY,
  );
  assert.equal(staff.photo.path, `/attorneys/${ATTORNEY}/photo/${SHA}.jpg`);
  assert.deepEqual(await resolveStaffPhoto(world().sources, ATTORNEY), {
    status: "ready",
    photo: null,
  });
});

// ---------------------------------------------------------------------------
// The photo route
// ---------------------------------------------------------------------------

const contentRow = (cacheClass, bytes = PHOTO, mediaType = "image/png") =>
  rows([
    {
      media_type: mediaType,
      content_base64: Buffer.from(bytes).toString("base64"),
      cache_class: cacheClass,
    },
  ]);
const request = (headers = {}) =>
  new Request("http://localhost/attorneys/x/photo/y", { headers });

test("AP-5. the photo route: a public photo is revalidated on every load with a strong ETag of its digest and answers 304 to it; a private one is never stored; the extension must match the stored type; anything else is not found, and a failed read is unavailable", async () => {
  const sha = sha256(PHOTO);
  const name = `${sha}.png`;
  const pub = world({ content: contentRow("public") });
  const served = await attorneyPhoto(request(), ATTORNEY, name, pub.sources);
  assert.equal(served.outcome, "served");
  assert.equal(served.response.status, 200);
  assert.equal(served.response.headers.get("content-type"), "image/png");
  assert.equal(
    served.response.headers.get("cache-control"),
    "private, no-cache",
  );
  assert.equal(served.response.headers.get("etag"), `"${sha}"`);
  assert.equal(
    served.response.headers.get("content-length"),
    String(PHOTO.length),
  );
  assert.deepEqual(
    Buffer.from(await served.response.arrayBuffer()),
    Buffer.from(PHOTO),
  );
  assert.deepEqual(
    pub.calls.filter(([n]) => n === "content"),
    [["content", ATTORNEY, sha]],
  );
  for (const tag of [`"${sha}"`, `W/"${sha}"`, `"x", "${sha}"`, "*"]) {
    const again = await attorneyPhoto(
      request({ "if-none-match": tag }),
      ATTORNEY,
      name,
      world({ content: contentRow("public") }).sources,
    );
    assert.equal(again.response.status, 304, tag);
    assert.equal(again.outcome, "not_modified");
    assert.equal(again.response.headers.get("etag"), `"${sha}"`);
    assert.equal(
      again.response.headers.get("cache-control"),
      "private, no-cache",
    );
  }
  const own = await attorneyPhoto(
    request({ "if-none-match": `"${sha}"` }),
    ATTORNEY,
    name,
    world({ content: contentRow("private") }).sources,
  );
  assert.equal(own.response.status, 200);
  assert.equal(own.response.headers.get("cache-control"), "private, no-store");
  assert.equal(own.response.headers.get("etag"), null);
  // The extension must be the stored type's.
  assert.equal(
    (
      await attorneyPhoto(
        request(),
        ATTORNEY,
        `${sha}.jpg`,
        world({ content: contentRow("public") }).sources,
      )
    ).response.status,
    404,
  );
  // A malformed name or id is not found without any read.
  for (const [attorney, asset] of [
    [ATTORNEY, `${sha}.svg`],
    [ATTORNEY, `${sha.toUpperCase()}.png`],
    [ATTORNEY, sha],
    [ATTORNEY, `${sha}.png.png`],
    ["x", name],
    [ATTORNEY, undefined],
  ]) {
    const w = world({ content: contentRow("public") });
    const answer = await attorneyPhoto(request(), attorney, asset, w.sources);
    assert.equal(answer.response.status, 404, String(asset));
    assert.equal(answer.outcome, "not_found");
    assert.equal(
      answer.response.headers.get("cache-control"),
      "private, no-store",
    );
    assert.deepEqual(w.calls, []);
  }
  // Nothing the caller may see: not found.
  assert.equal(
    (await attorneyPhoto(request(), ATTORNEY, name, world().sources)).response
      .status,
    404,
  );
  // A failed or malformed read: unavailable.
  for (const content of [
    UNREADABLE,
    contentRow("cached"),
    contentRow("public", PHOTO, "image/gif"),
    rows([
      { media_type: "image/png", content_base64: "%%", cache_class: "public" },
    ]),
    rows([
      {
        media_type: "image/png",
        content_base64: "AA==",
        cache_class: "public",
      },
      {
        media_type: "image/png",
        content_base64: "AA==",
        cache_class: "public",
      },
    ]),
  ]) {
    const answer = await attorneyPhoto(
      request(),
      ATTORNEY,
      name,
      world({ content }).sources,
    );
    assert.equal(answer.response.status, 503);
    assert.equal(answer.outcome, "unavailable");
  }
  assert.equal(
    (
      await attorneyPhoto(
        request(),
        ATTORNEY,
        name,
        world({ noReads: true }).sources,
      )
    ).outcome,
    "unavailable",
  );
});

test("AP-6. the public photo read: one call for at most 50 distinct valid ids, the listed attorneys' published photos as photo route addresses; any malformed or foreign row, or a failed read, gives no photo at all", async () => {
  const ids = [id(10), id(11), id(10), "x", id(12)];
  const w = world({
    digests: rows([
      { attorney_id: id(11), sha256: SHA, media_type: "image/jpeg" },
    ]),
  });
  const paths = await resolvePublicPhotoPaths(w.sources, ids);
  assert.deepEqual(
    [...paths],
    [[id(11), photoPathOf(id(11), SHA, "image/jpeg")]],
  );
  assert.deepEqual(w.calls, [["publicDigests", [id(10), id(11), id(12)]]]);
  const many = world();
  await resolvePublicPhotoPaths(
    many.sources,
    Array.from({ length: 60 }, (_, n) => id(100 + n)),
  );
  assert.equal(many.calls[0][1].length, 50);
  for (const digests of [
    UNREADABLE,
    rows([{ attorney_id: id(99), sha256: SHA, media_type: "image/png" }]),
    rows([{ attorney_id: id(11), sha256: "x", media_type: "image/png" }]),
    rows([{ attorney_id: id(11), sha256: SHA, media_type: "image/gif" }]),
    rows([{ attorney_id: id(11), sha256: SHA }]),
  ]) {
    assert.equal(
      (await resolvePublicPhotoPaths(world({ digests }).sources, ids)).size,
      0,
    );
  }
  const none = world();
  assert.equal((await resolvePublicPhotoPaths(none.sources, ["x"])).size, 0);
  assert.deepEqual(none.calls, []);
});

// Hosted E2E r116 R1: attorney_profile_photo_content answers PostgreSQL's
// encode(content, 'base64'), which breaks a line every 76 characters, and
// the strict decoder refused it, so every published photo answered 503.
// These literals are PostgreSQL 16's own answers for the synthetic bytes
// 0, 1, 2, … of each length: 120 bytes (two full lines and a short one),
// 57 (one full line of whole groups: PostgreSQL ends it with a line feed)
// and 56 (one full line completed by the padded group: no line feed).
const POSTGRES_WRAPPED = Object.freeze([
  [
    120,
    "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4\nOTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3Bx\ncnN0dXZ3",
  ],
  [
    57,
    "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4\n",
  ],
  [
    56,
    "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc=",
  ],
]);
const sequence = (length) => Uint8Array.from({ length }, (_, i) => i);
const wrappedRow = (text) =>
  rows([
    { media_type: "image/png", content_base64: text, cache_class: "public" },
  ]);

test("AP-10. the photo route serves content the database answers wrapped exactly as PostgreSQL's encode(…, 'base64') wraps it (a line feed after every 76 characters) or unwrapped; any other line break, whitespace or line length is unavailable", async () => {
  const serve = async (bytes, text) =>
    attorneyPhoto(
      request(),
      ATTORNEY,
      `${sha256(bytes)}.png`,
      world({ content: wrappedRow(text) }).sources,
    );
  for (const [length, text] of POSTGRES_WRAPPED) {
    const bytes = sequence(length);
    const answer = await serve(bytes, text);
    assert.equal(answer.response.status, 200, String(length));
    assert.equal(answer.outcome, "served");
    assert.deepEqual(
      Buffer.from(await answer.response.arrayBuffer()),
      Buffer.from(bytes),
    );
  }
  // A real photo of several lines, wrapped as PostgreSQL wraps it.
  const flat = Buffer.from(PHOTO).toString("base64");
  assert.ok(flat.length > 4 * 76 && flat.length % 76 !== 0);
  const wrapped = flat.match(/.{1,76}/g).join("\n");
  const photo = await serve(PHOTO, wrapped);
  assert.equal(photo.response.status, 200);
  assert.deepEqual(
    Buffer.from(await photo.response.arrayBuffer()),
    Buffer.from(PHOTO),
  );
  // Only PostgreSQL's own line feeds are normalized.
  const [, long] = POSTGRES_WRAPPED[0];
  const [, full] = POSTGRES_WRAPPED[1];
  const [, padded] = POSTGRES_WRAPPED[2];
  for (const [bytes, text] of [
    [sequence(120), long.replaceAll("\n", "\r\n")],
    [sequence(120), long.replaceAll("\n", " ")],
    [sequence(120), `${long}\n`],
    [sequence(120), `\n${long}`],
    [sequence(120), long.replace("\n", "\n\n")],
    [
      sequence(120),
      long
        .replaceAll("\n", "")
        .match(/.{1,64}/g)
        .join("\n"),
    ],
    [sequence(57), `${full}\n`],
    [sequence(56), `${padded}\n`],
    [PHOTO, `${wrapped}\n`],
    [PHOTO, wrapped.replace("\n", "\t")],
  ]) {
    const answer = await serve(bytes, text);
    assert.equal(answer.response.status, 503, JSON.stringify(text.slice(-8)));
    assert.equal(answer.outcome, "unavailable");
  }
});

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

test("AP-7. the adapter calls exactly the photo functions with their named arguments through the request's own client and reads each answer strictly", async () => {
  const sent = [];
  const client = {
    rpc: async (name, args) => {
      sent.push([name, args === undefined ? [] : Object.keys(args)]);
      if (name === "attorney_save_profile_photo") {
        return { data: [{ outcome: "applied", sha256: SHA }], error: null };
      }
      if (name === "attorney_remove_profile_photo") {
        return { data: "applied", error: null };
      }
      if (name === "staff_decide_profile_photo") {
        return { data: "conflict", error: null };
      }
      return { data: [], error: null };
    },
    from: () => {
      throw new Error("no table read here");
    },
  };
  const reads = await createAttorneyPhotoReads(async () => client)();
  await reads.requirements();
  await reads.status();
  await reads.content(ATTORNEY, SHA);
  await reads.publicDigests([ATTORNEY]);
  await reads.staffPhoto(ATTORNEY);
  const writes = await createAttorneyPhotoWrites(async () => client)();
  assert.deepEqual(
    await writes.save({
      mediaType: "image/png",
      width: 160,
      height: 160,
      contentBase64: "AA==",
      acknowledged: true,
    }),
    { kind: "outcome", outcome: "applied", sha256: SHA },
  );
  assert.equal((await writes.remove()).outcome, "applied");
  assert.equal(
    (await writes.decide(ATTORNEY, SHA, "reject", null)).outcome,
    "conflict",
  );
  assert.deepEqual(sent, [
    ["attorney_profile_photo_requirements", []],
    ["attorney_profile_photo_status", []],
    ["attorney_profile_photo_content", ["p_attorney_id", "p_sha256"]],
    ["public_attorney_photo_digests", ["p_attorney_ids"]],
    ["staff_attorney_profile_photo", ["p_attorney_id"]],
    [
      "attorney_save_profile_photo",
      [
        "p_media_type",
        "p_width",
        "p_height",
        "p_content_base64",
        "p_acknowledged",
      ],
    ],
    ["attorney_remove_profile_photo", []],
    [
      "staff_decide_profile_photo",
      ["p_attorney_id", "p_sha256", "p_decision", "p_note"],
    ],
  ]);
  // Strict answers: an applied save names its digest and nothing else does;
  // a database error inside the call is rejected; anything else unreadable.
  assert.equal(
    photoSaveAnswerOf({
      data: [{ outcome: "applied", sha256: null }],
      error: null,
    }).kind,
    "unreadable",
  );
  assert.equal(
    photoSaveAnswerOf({
      data: [{ outcome: "denied", sha256: SHA }],
      error: null,
    }).kind,
    "unreadable",
  );
  assert.deepEqual(
    photoSaveAnswerOf({
      data: [{ outcome: "rate_limited", sha256: null }],
      error: null,
    }),
    { kind: "outcome", outcome: "rate_limited", sha256: null },
  );
  assert.equal(
    photoTextAnswerOf({ data: "approved", error: null }).kind,
    "unreadable",
  );
  assert.equal(
    photoTextAnswerOf({ data: null, error: { code: "42501" }, status: 403 })
      .kind,
    "rejected",
  );
  assert.equal(
    photoTextAnswerOf({ data: null, error: { code: "08006" }, status: 503 })
      .kind,
    "unreadable",
  );
});

// ---------------------------------------------------------------------------
// Source contracts
// ---------------------------------------------------------------------------

test("AP-8. the route answers GET only through the delivery module; the pages show the photo only through the portrait; the upload accepts only PNG, JPEG and WebP and confirms the configured acknowledgment; the staff block decides only a pending photo", () => {
  const route = read(
    "app/(public)/attorneys/[attorney]/photo/[asset]/route.ts",
  );
  assert.deepEqual(
    [...codeOf(route).matchAll(/^export (?:async function|const) (\w+)/gm)].map(
      (m) => m[1],
    ),
    ["dynamic", "GET"],
  );
  assert.ok(
    codeOf(route).includes(
      'await logRequestEvent("warn", "attorney_photo.unavailable", {\n      route: "/attorneys/[attorney]/photo/[asset]",\n      outcome: answer.outcome,\n    });',
    ),
  );
  for (const file of [
    "src/presentation/attorney-card.tsx",
    "app/(public)/attorneys/[attorney]/page.tsx",
    // DEV-001 release 6 (pass 17b) re-pin: the profile screen the page and
    // the dialog draw, the dialog itself and the Review's attorney line.
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
    "app/@modal/(.)attorneys/[attorney]/page.tsx",
    "app/client/requests/new/page.tsx",
    // DEV-001 pass 15c: the shared public profile the page and the editor's
    // preview draw.
    "src/presentation/attorney-profile.tsx",
    "app/attorney/professional/page.tsx",
    "app/attorney/professional/forms.tsx",
    // DEV-001 release 6 (pass 18a): the profile studio (its chosen photo is
    // a canvas, never an image URL).
    "app/attorney/professional/profile-studio.tsx",
    // DEV-001 release 4 (pass 15a): the staff record is drawn by
    // record.tsx (the queue's record panel and the record's own page).
    "app/staff/verification/record.tsx",
    "app/(public)/find-an-attorney/page.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(code, /<img\b|style=\{|dangerouslySetInnerHTML/, file);
  }
  // DEV-001 pass 15c: the public profile page draws the photo through the
  // shared profile, which draws it only through the portrait (DEV-001
  // release 6, pass 17b re-pin: through the profile screen the page and the
  // dialog share; the Review's attorney line through the portrait).
  assert.match(
    codeOf(read("app/(public)/attorneys/[attorney]/profile-screen.tsx")),
    /<AttorneyProfile\b[\s\S]*photoUrl: photos\.get\(attorney\) \?\? null,/,
  );
  assert.match(
    codeOf(read("app/client/requests/new/page.tsx")),
    /<AttorneyPortrait name=\{name\} photoUrl=\{photoUrl\} \/>/,
  );
  for (const file of [
    "src/presentation/attorney-card.tsx",
    "src/presentation/attorney-profile.tsx",
    // DEV-001 release 6 (pass 18a) re-pin: the attorney's own photo is the
    // profile studio's, shared by the Public profile and About you.
    "app/attorney/professional/profile-studio.tsx",
    // DEV-001 release 4 (pass 15a): the staff record is drawn by
    // record.tsx (the queue's record panel and the record's own page).
    "app/staff/verification/record.tsx",
  ]) {
    assert.match(codeOf(read(file)), /<AttorneyPortrait\b/, file);
  }
  // One public photo read per page of results (DEV-001 release 6, pass 17b
  // re-pin: the profile's read is the profile screen's, which the page and
  // the dialog share; the Review reads the one attorney's photo once in each
  // of its two forms).
  assert.equal(
    codeOf(read("app/client/requests/new/page.tsx")).match(
      /resolvePublicPhotoPaths\(/g,
    ).length,
    2,
  );
  for (const file of [
    "app/(public)/attorneys/[attorney]/profile-screen.tsx",
    "app/(public)/find-an-attorney/page.tsx",
  ]) {
    assert.equal(
      codeOf(read(file)).match(/resolvePublicPhotoPaths\(/g).length,
      1,
      file,
    );
  }
  // DEV-001 release 6 (pass 18a) re-pin: the upload is the profile studio's
  // (About you and the Public profile): PNG, JPEG and WebP only, checked
  // before anything is sent, the configured acknowledgment confirmed (never
  // an unresolved placeholder as consent), and the photo sent only through
  // the existing upload action.
  const studio = codeOf(read("app/attorney/professional/profile-studio.tsx"));
  assert.ok(studio.includes('accept="image/png,image/jpeg,image/webp"'));
  assert.ok(
    studio.includes(
      'const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];',
    ),
  );
  assert.ok(
    studio.includes(
      "const acknowledgmentText = ready?.configuration.acknowledgmentText ?? null;",
    ),
  );
  assert.ok(
    studio.includes(
      "if (uploadBlocked || (acknowledgmentText !== null && !acknowledged)) {",
    ),
  );
  assert.ok(studio.includes('form.set("acknowledged", "yes");'));
  assert.ok(
    studio.includes("const result = await uploadPhoto(INITIAL_PHOTO, form);"),
  );
  const professional = codeOf(read("app/attorney/professional/page.tsx"));
  assert.ok(
    professional.includes(
      "resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, view.attorneyId)",
    ),
  );
  // Through the studio, on the Public profile page and in About you; the
  // applicant workspace reads the photo for its checklist.
  assert.equal(professional.match(/<ProfileStudio\n/g)?.length, 2);
  assert.ok(
    codeOf(read("app/attorney/application/page.tsx")).includes(
      "resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, setup.attorneyId)",
    ),
  );
  const staff = codeOf(read("app/staff/verification/record.tsx"));
  assert.ok(staff.includes('photo.photo.state === "pending_review" ? ('));
  // DEV-001 (pass 18f): one review form, Approve and Reject in one group
  // (each submit sends its own decision).
  assert.equal(staff.match(/<PhotoReviewForm\b/g).length, 1);
  const photoForms = codeOf(read("app/staff/verification/forms.tsx"));
  assert.ok(
    photoForms.includes('name="decision"\n            value="publish"'),
  );
  assert.ok(photoForms.includes('name="decision"\n            value="reject"'));
  // The application module is provider-neutral.
  for (const specifier of importsOf(
    read("src/application/attorney-photo.ts"),
  )) {
    assert.match(specifier, /^\.\/[a-z-]+\.ts$/, specifier);
  }
  assert.doesNotMatch(
    codeOf(read("src/application/attorney-photo.ts")),
    /supabase|process\.env|console|fetch\(/i,
  );
});

const directory = mkdtempSync(join(tmpdir(), "rosuno-photo-"));
after(() => rmSync(directory, { recursive: true, force: true }));

test("AP-9. the portrait shows the photo only for an address of the photo route itself, lazily, with an empty alt, and otherwise the initials", async () => {
  const source = ts
    .transpileModule(read("src/presentation/attorney-portrait.tsx"), {
      fileName: "attorney-portrait.tsx",
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
    })
    .outputText.replace(
      '"react/jsx-runtime"',
      JSON.stringify(import.meta.resolve("react/jsx-runtime")),
    );
  const path = join(directory, "attorney-portrait.mjs");
  writeFileSync(path, source);
  const { AttorneyPortrait, initialsOf } = await import(
    pathToFileURL(path).href
  );
  const good = photoPathOf(ATTORNEY, SHA, "image/png");
  assert.equal(
    renderToStaticMarkup(
      AttorneyPortrait({ name: "Ann Synthetic", photoUrl: good }),
    ),
    `<img class="rz-portrait__img" src="${good}" alt="" loading="lazy" decoding="async"/>`,
  );
  for (const photoUrl of [
    null,
    "https://evil.test/a.png",
    `${good}?x=1`,
    `//attorneys/${ATTORNEY}/photo/${SHA}.png`,
    `/attorneys/${ATTORNEY}/photo/${SHA}.svg`,
    "javascript:alert(1)",
  ]) {
    assert.equal(
      renderToStaticMarkup(
        AttorneyPortrait({ name: "Ann Synthetic", photoUrl }),
      ),
      '<span class="rz-portrait__initials" aria-hidden="true">AS</span>',
      String(photoUrl),
    );
  }
  assert.equal(initialsOf("ann  bo synthetic"), "AB");
});
