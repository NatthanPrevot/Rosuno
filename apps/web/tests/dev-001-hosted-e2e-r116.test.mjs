// DEV-001 hosted end-to-end report r116 (Staging at owner main cc02a16,
// "MVP release 2"): the defects found there, each with the test that would
// have caught it. R1 (published attorney photos never served) is proved in
// tests/attorney-photo.test.mjs AP-10, tests/site-appearance-image.test.mjs
// IMG-9 and the photo proof's PH-8. Every account, id and value here is
// synthetic test data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

import nextConfig from "../next.config.ts";
import { MAX_ASSET_BYTES } from "../src/application/appearance-image.ts";
import { PHOTO_MAX_BYTES } from "../src/application/attorney-photo.ts";
import {
  bytesOf,
  RESOURCE_BYTE_CEILING,
} from "../src/application/protected-resources.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const requireHere = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// R2: a document over 1 MB gave HTTP 500 instead of the field message
// ---------------------------------------------------------------------------

test("R2. the Server Action body limit admits every upload's own ceiling plus multipart room, and no more than 2 MB, so an over-ceiling file reaches its action and gets the field's message", () => {
  const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
  assert.equal(limit, "2mb");
  // Parsed exactly as Next.js parses it for the action handler.
  const bytes = requireHere("next/dist/compiled/bytes").parse(limit);
  assert.equal(bytes, 2 * 1024 * 1024);
  const ROOM = 64 * 1024;
  for (const ceiling of [
    RESOURCE_BYTE_CEILING,
    MAX_ASSET_BYTES,
    PHOTO_MAX_BYTES,
  ]) {
    assert.ok(bytes >= ceiling + ROOM, String(ceiling));
  }
  // A file a little over the ceiling, with its multipart framing, fits.
  assert.ok(bytes > RESOURCE_BYTE_CEILING * 1.5 + ROOM);
  assert.equal(RESOURCE_BYTE_CEILING, 1_000_000);
});

test("R2. every upload still refuses a file over its own ceiling before reading it", async () => {
  // The shared reader: the size is checked before any byte is read.
  const unread = (size) => ({
    size,
    arrayBuffer: () => {
      throw new Error("read");
    },
  });
  assert.equal(await bytesOf(unread(RESOURCE_BYTE_CEILING + 1)), "too-large");
  assert.equal(await bytesOf(unread(1_500_000)), "too-large");
  assert.equal(await bytesOf(unread(0)), "empty");
  // Every document, evidence and voice memo action reads its file only
  // through it.
  for (const [file, count] of [
    ["src/application/practice-areas.ts", 1],
    ["src/application/consultation-communication.ts", 2],
    ["src/application/staff-verification.ts", 1],
    ["src/application/voice-memo.ts", 1],
  ]) {
    const code = codeOf(read(file));
    assert.equal(
      code.match(/await bytesOf\(field\.file\)/g)?.length ?? 0,
      count,
      file,
    );
    assert.doesNotMatch(code, /\.arrayBuffer\(\)/, file);
  }
  // The photo and the appearance image check their size before reading.
  const photo = codeOf(read("src/application/attorney-photo.ts"));
  assert.ok(
    photo.indexOf("file.size > PHOTO_MAX_BYTES") > -1 &&
      photo.indexOf("file.size > PHOTO_MAX_BYTES") <
        photo.indexOf("await file.arrayBuffer()"),
  );
  const appearance = codeOf(read("app/staff/appearance/actions.ts"));
  assert.match(
    appearance,
    /file\.size < 1 \|\| file\.size > MAX_ASSET_BYTES\n\s*\? Promise\.resolve\(TOO_LARGE\)\n\s*: file\n\s*\.arrayBuffer\(\)/,
  );
});
