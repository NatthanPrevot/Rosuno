// DEV-001 release 6, pass 18g (owner decisions #54, #55, #56 and #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS).
//
// Fixture-only checks (synthetic data) of:
// - the website's own public page limit: the fixed-window limiter, the
//   counted paths, the trusted address and the 429 answers;
// - the public read headers the server sends with its own database reads
//   (the database's site key and the visitor's keyed digest, never the
//   address);
// - the two privileged ports (the site key read and the recovery arms);
// - the recovery delivery: the email code and the replacement link are
//   generated on the server, only their hashes are armed, and each is
//   emailed once under a fixed idempotency key;
// - the staff recovery commands (the phone call-back, the email code's
//   start and its check) and the reset's replacement link;
// - the attorney's replacement link flow and the step-up gate's pending
//   replacement path;
// - the focus-area wording.
// The database rules are proven on a disposable database by
// tests/dev-001-release6-pass18g-db-proof.mjs.

import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  addressRateKeyOf,
  createFixedWindowLimiter,
} from "../src/application/request-rate-limit.ts";
import {
  beginReplacement,
  confirmReplacement,
  finishReplacement,
  pendingReplacementOf,
  readPendingReplacement,
  resolveReplacementLink,
} from "../src/application/authenticator-replacement.ts";
import { resolveStepUpGate } from "../src/application/session-assurance.ts";
import {
  BEGIN_EMAIL_CHECK_OUTCOMES,
  beginAuthenticatorEmailCheck,
  PHONE_CHECK_OUTCOMES,
  recordAuthenticatorPhoneCheck,
  recordAuthenticatorRecoveryCheck,
  VERIFY_EMAIL_CODE_OUTCOMES,
  verifyAuthenticatorEmailCode,
} from "../src/application/staff-catalogs.ts";
import { REFUSAL_REASONS } from "../src/application/staff-configuration.ts";
import {
  createPublicPageLimit,
  PUBLIC_PAGE_LIMIT,
  PUBLIC_PAGE_MAX_KEYS,
  PUBLIC_PAGE_WINDOW_MS,
} from "../src/infrastructure/discovery/public-page-limit.ts";
import {
  createPublicReadHeaders,
  FAILED_READ_TTL_MS,
  SITE_KEY_TTL_MS,
  visitorDigestOf,
} from "../src/infrastructure/discovery/public-read-identity.ts";
import {
  createPublicReadSiteKeyPort,
  createRecoveryArmPort,
} from "../src/infrastructure/identity/registration-provisioning.ts";
import {
  createRecoveryDelivery,
  emailCodeHashOf,
  newEmailCode,
  newReplacementToken,
  replacementTokenHashOf,
} from "../src/infrastructure/staff/recovery-delivery.ts";
import {
  FOCUS_AREAS_LABEL,
  FOCUS_AREAS_NOTE,
} from "../src/presentation/practice-area-labels.ts";
import { outcomeMessage } from "../src/presentation/staff-configuration-labels.ts";
import {
  addStaff,
  configurationSources,
  createWorld as createConfigurationWorld,
  form,
  grant,
} from "./configuration-fixtures.mjs";
import {
  addAccount,
  createWorld as createStepUpWorld,
  sourcesFor,
} from "./step-up-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const repositoryRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const readRepository = (path) =>
  readFileSync(new URL(path, repositoryRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*\n/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SITE_KEY = "a".repeat(64);
const TOKEN = "T".repeat(43);
const EXPIRES = "2026-12-10T10:00:00+00:00";

// ---------------------------------------------------------------------------
// Owner decision #57: the website's own public page limit
// ---------------------------------------------------------------------------

test("P18G-1. the fixed-window limiter admits the limit per key per window, then answers the whole seconds to wait; a new window admits again", () => {
  for (const bad of [
    { limit: 0, windowMs: 1000, maxKeys: 1 },
    { limit: 1, windowMs: 1.5, maxKeys: 1 },
    { limit: 1, windowMs: 1000, maxKeys: -1 },
    { limit: "3", windowMs: 1000, maxKeys: 1 },
  ]) {
    assert.throws(() => createFixedWindowLimiter(bad), TypeError);
  }
  let now = 1_000_000;
  const limiter = createFixedWindowLimiter({
    limit: 3,
    windowMs: 60_000,
    maxKeys: 10,
    now: () => now,
  });
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(limiter.admit("a"), { admitted: true });
  }
  assert.deepEqual(limiter.admit("a"), {
    admitted: false,
    retryAfterSeconds: 60,
  });
  // Another key has its own window.
  assert.deepEqual(limiter.admit("b"), { admitted: true });
  now += 59_001;
  assert.deepEqual(limiter.admit("a"), {
    admitted: false,
    retryAfterSeconds: 1,
  });
  now += 999;
  assert.deepEqual(limiter.admit("a"), { admitted: true });
  assert.deepEqual(limiter.admit("a"), { admitted: true });
  assert.deepEqual(limiter.admit("a"), { admitted: true });
  assert.equal(limiter.admit("a").admitted, false);
});

test("P18G-2. the limiter holds at most maxKeys windows in two generations: a generation whose windows have all ended goes first, and when the newer one fills the older is dropped whole, with constant work per request (DEV-001 pass 18h)", () => {
  let now = 0;
  const limiter = createFixedWindowLimiter({
    limit: 1,
    windowMs: 1000,
    maxKeys: 2,
    now: () => now,
  });
  assert.equal(limiter.admit("a").admitted, true);
  assert.equal(limiter.admit("b").admitted, true);
  // Both windows open: the earliest key is dropped for a new one.
  assert.equal(limiter.admit("c").admitted, true);
  assert.equal(limiter.admit("b").admitted, false);
  assert.equal(limiter.admit("c").admitted, false);
  // "a" was dropped, so it starts again (bounded memory, never a refusal
  // forever).
  assert.equal(limiter.admit("a").admitted, true);
  // After the windows end every key starts again.
  now = 5000;
  for (const key of ["a", "b", "c", "d"]) {
    assert.equal(limiter.admit(key).admitted, true, key);
  }
  // DEV-001 pass 18h: a flood of distinct keys never holds more than
  // maxKeys windows, and open windows of the newer generation keep counting.
  let clock = 0;
  const bounded = createFixedWindowLimiter({
    limit: 2,
    windowMs: 60_000,
    maxKeys: 1000,
    now: () => clock,
  });
  for (let i = 0; i < 50_000; i += 1) {
    assert.equal(bounded.admit(`k${i}`).admitted, true);
    assert.ok(bounded.heldWindows() <= 1000);
  }
  assert.equal(bounded.admit("k49999").admitted, true);
  assert.equal(bounded.admit("k49999").admitted, false);
  // A generation older than a whole window is dropped at once (all its
  // windows have ended): nothing is lost, and memory falls back.
  clock = 60_000;
  assert.equal(bounded.admit("k49999").admitted, true);
  clock = 120_000;
  assert.equal(bounded.admit("fresh").admitted, true);
  assert.equal(bounded.heldWindows(), 2);
  const code = codeOf(read("src/application/request-rate-limit.ts"));
  // No scan of the held windows on any path: no loop over a Map, no
  // rebuilding filter.
  const limiterCode = code.slice(
    code.indexOf("export function createFixedWindowLimiter("),
    code.indexOf("const IPV4 ="),
  );
  assert.doesNotMatch(
    limiterCode,
    /\bfor\s*\(|\.forEach\(|\.entries\(|\.keys\(|\.values\(|\bwhile\s*\(/,
  );
  // No Map deletion anywhere (the repository-wide rule).
  assert.doesNotMatch(code, /\.delete\(/);
});

test("P18G-2b. a client address is counted under its key: IPv4 as it is, IPv6 by its /64 prefix, an IPv4-mapped IPv6 address as its IPv4 address (DEV-001 pass 18h)", () => {
  for (const [address, key] of [
    ["192.0.2.44", "192.0.2.44"],
    ["2001:db8::44", "2001:db8:0:0::/64"],
    ["2001:DB8:0:0:ffff:1:2:3", "2001:db8:0:0::/64"],
    ["2001:db8:0:1::7", "2001:db8:0:1::/64"],
    ["2001:db8:85a3:8d3:1319:8a2e:370:7348", "2001:db8:85a3:8d3::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::ffff:192.0.2.9", "192.0.2.9"],
    ["::ffff:c000:209", "192.0.2.9"],
  ]) {
    assert.equal(addressRateKeyOf(address), key, address);
  }
  // Two addresses of one /64 share a key; neighbouring /64s do not.
  assert.equal(
    addressRateKeyOf("2001:db8:1:2:aaaa::1"),
    addressRateKeyOf("2001:db8:1:2:bbbb::2"),
  );
  assert.notEqual(
    addressRateKeyOf("2001:db8:1:2::1"),
    addressRateKeyOf("2001:db8:1:3::1"),
  );
  // Text that is not an address literal is still counted, under itself.
  for (const text of ["1::2::3", "1:2:3:4:5:6:7:8:9", "abc"]) {
    assert.equal(addressRateKeyOf(text), text);
  }
});

const EDGE = "34.117.33.233, 35.191.17.81,35.253.99.231";
const requestFor = (pathname, forwardedFor = `192.0.2.44, ${EDGE}`) => ({
  nextUrl: { pathname },
  headers: {
    get: (name) => (name === "x-forwarded-for" ? forwardedFor : null),
  },
});

test("P18G-3. the page limit counts only the directory, the selection page, a profile and its start times, per trusted visitor address, and answers 429 with Retry-After", async () => {
  assert.equal(PUBLIC_PAGE_LIMIT, 180);
  assert.equal(PUBLIC_PAGE_WINDOW_MS, 60_000);
  assert.equal(PUBLIC_PAGE_MAX_KEYS, 20_000);
  const admitted = [];
  const limit = createPublicPageLimit({
    admit: (key) => {
      admitted.push(key);
      return admitted.length > 2
        ? { admitted: false, retryAfterSeconds: 42 }
        : { admitted: true };
    },
  });
  // Not counted: other paths, and a request with no trusted address.
  for (const path of [
    "/",
    "/sign-in",
    "/attorneys",
    "/attorneys/x/photo",
    "/find-an-attorney/elsewhere",
    "/api/jobs/run",
  ]) {
    assert.equal(limit(requestFor(path)), null, path);
  }
  for (const forwarded of [
    null,
    "192.0.2.44",
    `192.0.2.44, 1.2.3.4, 5.6.7.8`,
  ]) {
    assert.equal(
      limit(requestFor("/find-an-attorney", forwarded)),
      null,
      String(forwarded),
    );
  }
  assert.deepEqual(admitted, []);
  assert.equal(limit(requestFor("/find-an-attorney")), null);
  assert.equal(limit(requestFor("/find-an-attorney/select/")), null);
  assert.deepEqual(admitted, ["192.0.2.44", "192.0.2.44"]);
  {
    // DEV-001 pass 18h: an IPv6 visitor is counted by its /64 prefix.
    const keys = [];
    const v6 = createPublicPageLimit({
      admit: (key) => {
        keys.push(key);
        return { admitted: true };
      },
    });
    assert.equal(
      v6(requestFor("/find-an-attorney", `2001:db8:7:8::1, ${EDGE}`)),
      null,
    );
    assert.equal(
      v6(requestFor("/find-an-attorney", `2001:db8:7:8:ffff::2, ${EDGE}`)),
      null,
    );
    assert.deepEqual(keys, ["2001:db8:7:8::/64", "2001:db8:7:8::/64"]);
  }
  const page = limit(requestFor(`/attorneys/${ID(1)}`));
  assert.equal(page.status, 429);
  assert.equal(page.headers.get("retry-after"), "42");
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  assert.match(page.headers.get("content-type"), /^text\/html/);
  const body = await page.text();
  assert.match(body, /Please wait a minute, then try again\./);
  assert.doesNotMatch(body, /<script|style=|192\.0\.2\.44/);
  const starts = limit(requestFor(`/attorneys/${ID(1)}/starts`));
  assert.equal(starts.status, 429);
  assert.match(starts.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await starts.json(), { status: "rate_limited" });
});

// ---------------------------------------------------------------------------
// Owner decision #57: the public read headers and the site key port
// ---------------------------------------------------------------------------

test("P18G-4. the public read headers carry the database's site key and the visitor's keyed digest of the counted address key (IPv6 by /64), never the address; the key is held for ten minutes, a failed re-read keeps the key held, and a failed first read is retried after five seconds (DEV-001 pass 18h)", async () => {
  let now = 0;
  let reads = 0;
  let key = SITE_KEY;
  let address = "192.0.2.44";
  const headers = createPublicReadHeaders({
    readSiteKey: async () => {
      reads += 1;
      return key;
    },
    visitorAddress: async () => address,
    now: () => now,
  });
  const expected = createHmac("sha256", SITE_KEY)
    .update("192.0.2.44")
    .digest("hex");
  assert.equal(visitorDigestOf(SITE_KEY, "192.0.2.44"), expected);
  const [first, second] = await Promise.all([headers(), headers()]);
  assert.deepEqual(first, {
    "x-rosuno-site-key": SITE_KEY,
    "x-rosuno-visitor": expected,
  });
  assert.deepEqual(second, first);
  assert.equal(reads, 1);
  assert.ok(Object.isFrozen(first));
  assert.doesNotMatch(JSON.stringify(first), /192\.0\.2\.44/);
  // No trusted address: the key only (the database then counts it in its
  // one server bucket).
  address = null;
  assert.deepEqual(await headers(), { "x-rosuno-site-key": SITE_KEY });
  // Held for SITE_KEY_TTL_MS.
  assert.equal(SITE_KEY_TTL_MS, 600_000);
  assert.equal(FAILED_READ_TTL_MS, 5_000);
  now = SITE_KEY_TTL_MS - 1;
  await headers();
  assert.equal(reads, 1);
  // A failed re-read keeps the key already held (it never changes) and is
  // retried after FAILED_READ_TTL_MS: the site is never collapsed into the
  // server's own address.
  now = SITE_KEY_TTL_MS;
  key = "not a key";
  assert.deepEqual(await headers(), { "x-rosuno-site-key": SITE_KEY });
  assert.equal(reads, 2);
  now += FAILED_READ_TTL_MS - 1;
  assert.deepEqual(await headers(), { "x-rosuno-site-key": SITE_KEY });
  assert.equal(reads, 2);
  now += 1;
  key = SITE_KEY;
  // IPv6: the digest of the /64 key, the same for the whole /64.
  address = "2001:db8::44";
  const v6 = (await headers())["x-rosuno-visitor"];
  assert.equal(
    v6,
    createHmac("sha256", SITE_KEY).update("2001:db8:0:0::/64").digest("hex"),
  );
  assert.equal(v6, visitorDigestOf(SITE_KEY, "2001:db8:0:0:9:9:9:9"));
  assert.equal(reads, 3);
  // Before any key was ever read, a failure sends nothing and is retried
  // after five seconds, not a minute.
  let clock = 0;
  let attempts = 0;
  let answer = null;
  const cold = createPublicReadHeaders({
    readSiteKey: async () => {
      attempts += 1;
      if (answer === null) {
        throw new Error("synthetic");
      }
      return answer;
    },
    visitorAddress: async () => "192.0.2.44",
    now: () => clock,
  });
  assert.deepEqual(await cold(), {});
  clock = FAILED_READ_TTL_MS - 1;
  assert.deepEqual(await cold(), {});
  assert.equal(attempts, 1);
  clock = FAILED_READ_TTL_MS;
  answer = SITE_KEY;
  assert.deepEqual(await cold(), first);
  assert.equal(attempts, 2);
});

const PROJECT_REF = "syntheticprojectrefa";
const ENVIRONMENT = Object.freeze({
  NEXT_PUBLIC_SUPABASE_URL: `https://${PROJECT_REF}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic7f3a",
  ROSUNO_SUPABASE_ADMIN_KEY: "sb_secret_synthetic7f3a",
  ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: PROJECT_REF,
});

// A privileged client stand-in: records each rpc and answers what the test
// gives, through the abort signal builder.
function rpcClient(answer) {
  const calls = [];
  const client = {
    rpc: (name, args) => {
      calls.push(args === undefined ? [name] : [name, args]);
      return {
        abortSignal: (signal) => {
          assert.ok(signal instanceof AbortSignal);
          return Promise.resolve().then(() => answer(name, args));
        },
      };
    },
  };
  const made = [];
  return {
    calls,
    made,
    create: (...args) => {
      made.push(args);
      return client;
    },
  };
}

test("P18G-5. the site key port is built only for a verified binding and answers only a 64-hex key", async () => {
  {
    const stand = rpcClient(() => ({ data: SITE_KEY, error: null }));
    assert.equal(
      await createPublicReadSiteKeyPort(
        { ...ENVIRONMENT, ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: undefined },
        stand.create,
      ),
      null,
    );
    assert.deepEqual(stand.made, []);
    const port = await createPublicReadSiteKeyPort(ENVIRONMENT, stand.create);
    assert.ok(Object.isFrozen(port));
    assert.deepEqual(Object.keys(port), ["read"]);
    assert.equal(await port.read(), SITE_KEY);
    assert.deepEqual(stand.calls, [["public_read_site_key"]]);
    assert.equal(stand.made.length, 1);
    assert.equal(stand.made[0][1], ENVIRONMENT.ROSUNO_SUPABASE_ADMIN_KEY);
  }
  for (const answer of [
    { data: "A".repeat(64), error: null },
    { data: SITE_KEY.slice(1), error: null },
    { data: SITE_KEY, error: { code: "42501" } },
    { data: null, error: null },
  ]) {
    const stand = rpcClient(() => answer);
    const port = await createPublicReadSiteKeyPort(ENVIRONMENT, stand.create);
    assert.equal(await port.read(), null, JSON.stringify(answer));
  }
  const throwing = rpcClient(() => {
    throw new Error("synthetic");
  });
  assert.equal(
    await (
      await createPublicReadSiteKeyPort(ENVIRONMENT, throwing.create)
    ).read(),
    null,
  );
});

test("P18G-6. the recovery arm port checks the uuid and the hash before its one literal call each, and reads the answer strictly", async () => {
  const HASH = "b".repeat(64);
  const stand = rpcClient((name) =>
    name === "authenticator_email_challenge_arm"
      ? {
          data: [{ outcome: "armed", destination: "attorney@example.test" }],
          error: null,
        }
      : {
          data: [
            {
              outcome: "armed",
              destination: "attorney@example.test",
              expires_at: EXPIRES,
            },
          ],
          error: null,
        },
  );
  const port = await createRecoveryArmPort(ENVIRONMENT, stand.create);
  assert.deepEqual(Object.keys(port), [
    "armEmailChallenge",
    "armReplacementGrant",
  ]);
  assert.deepEqual(await port.armEmailChallenge(ID(1), HASH), {
    outcome: "armed",
    destination: "attorney@example.test",
    expiresAt: null,
  });
  assert.deepEqual(await port.armReplacementGrant(ID(2), HASH), {
    outcome: "armed",
    destination: "attorney@example.test",
    expiresAt: EXPIRES,
  });
  assert.deepEqual(stand.calls, [
    [
      "authenticator_email_challenge_arm",
      { p_challenge_id: ID(1), p_code_hash: HASH },
    ],
    [
      "authenticator_replacement_grant_arm",
      { p_reset_id: ID(2), p_token_hash: HASH },
    ],
  ]);
  // Unchecked arguments make no call.
  assert.equal(await port.armEmailChallenge("x", HASH), null);
  assert.equal(await port.armEmailChallenge(ID(1), "B".repeat(64)), null);
  assert.equal(await port.armReplacementGrant(ID(2), "12345678"), null);
  assert.equal(stand.calls.length, 2);
  // Strict answers.
  for (const data of [
    [],
    [{ outcome: "armed", destination: null }],
    [{ outcome: "armed", destination: "a@b.c", extra: 1 }],
    [{ outcome: "maybe", destination: null }],
    [{ outcome: "not_found", destination: "a@b.c" }],
    [
      { outcome: "not_found", destination: null },
      { outcome: "not_found", destination: null },
    ],
  ]) {
    const other = rpcClient(() => ({ data, error: null }));
    const arm = await createRecoveryArmPort(ENVIRONMENT, other.create);
    assert.equal(
      await arm.armEmailChallenge(ID(1), HASH),
      null,
      JSON.stringify(data),
    );
  }
  for (const outcome of [
    "invalid",
    "not_found",
    "not_armable",
    "contact_changed",
  ]) {
    const other = rpcClient(() => ({
      data: [{ outcome, destination: null, expires_at: null }],
      error: null,
    }));
    const arm = await createRecoveryArmPort(ENVIRONMENT, other.create);
    assert.deepEqual(await arm.armReplacementGrant(ID(2), HASH), {
      outcome,
      destination: null,
      expiresAt: null,
    });
  }
  const noExpiry = rpcClient(() => ({
    data: [{ outcome: "armed", destination: "a@b.c", expires_at: "soon" }],
    error: null,
  }));
  assert.equal(
    await (
      await createRecoveryArmPort(ENVIRONMENT, noExpiry.create)
    ).armReplacementGrant(ID(2), HASH),
    null,
  );
});

// ---------------------------------------------------------------------------
// Owner decisions #54 and #55: the recovery delivery
// ---------------------------------------------------------------------------

test("P18G-7. the email code is 8 digits and the link token 256 bits; only their SHA-256 (the code bound to its challenge) is armed", () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(newEmailCode(), /^[0-9]{8}$/);
    assert.match(newReplacementToken(), /^[A-Za-z0-9_-]{43}$/);
  }
  assert.equal(
    new Set(Array.from({ length: 50 }, newReplacementToken)).size,
    50,
  );
  // The database's rules (the disposable-database proof checks the same
  // vectors against the database's own hashing).
  assert.equal(
    emailCodeHashOf(ID(1), "12345678"),
    createHash("sha256")
      .update(`${ID(1)}:12345678`)
      .digest("hex"),
  );
  // Fixed vectors (the same as the database proof's).
  assert.equal(
    emailCodeHashOf(ID(1), "12345678"),
    "91338c523940c64c00c960e47eb2750e0fd034a3999b83651eef18ca62d51c64",
  );
  assert.equal(
    replacementTokenHashOf(TOKEN),
    "8a652abf7512959a7ecf7abe32a2bb4634c0b03fc93008b0365ed67933bff00c",
  );
  assert.equal(
    replacementTokenHashOf(TOKEN),
    createHash("sha256").update(TOKEN).digest("hex"),
  );
});

function deliveryWorld(overrides = {}) {
  const log = [];
  const arm = {
    armEmailChallenge: async (id, hash) => {
      log.push(["armEmailChallenge", id, hash]);
      return "emailArm" in overrides
        ? overrides.emailArm
        : {
            outcome: "armed",
            destination: "attorney@example.test",
            expiresAt: null,
          };
    },
    armReplacementGrant: async (id, hash) => {
      log.push(["armReplacementGrant", id, hash]);
      return "grantArm" in overrides
        ? overrides.grantArm
        : {
            outcome: "armed",
            destination: "attorney@example.test",
            expiresAt: EXPIRES,
          };
    },
  };
  const provider = {
    send: async (message, key) => {
      log.push(["send", message, key]);
      if (overrides.send !== undefined) {
        return overrides.send();
      }
      return { kind: "accepted", reference: "synthetic" };
    },
  };
  const delivery = createRecoveryDelivery({
    configured: () => overrides.configured ?? true,
    arm: async () => (overrides.noArm ? null : arm),
    provider: () => (overrides.noProvider ? null : provider),
    origin: () => (overrides.noOrigin ? null : "https://rosuno.example"),
    code: () => overrides.code ?? "01234567",
    token: () => overrides.token ?? TOKEN,
  });
  return { log, delivery };
}

test("P18G-8. without email settings, the privileged binding, the arm port, the provider or the origin there is no delivery port", async () => {
  for (const overrides of [
    { configured: false },
    { noArm: true },
    { noProvider: true },
    { noOrigin: true },
  ]) {
    const { delivery, log } = deliveryWorld(overrides);
    assert.equal(await delivery(), null, JSON.stringify(overrides));
    assert.deepEqual(log, []);
  }
});

test("P18G-9. the email code is armed by its hash and emailed once to the address the database answers, under a fixed key; any other answer is not delivered", async () => {
  {
    const { delivery, log } = deliveryWorld();
    const port = await delivery();
    assert.equal(await port.sendEmailCode(ID(1)), "sent");
    assert.equal(log.length, 2);
    assert.deepEqual(log[0], [
      "armEmailChallenge",
      ID(1),
      emailCodeHashOf(ID(1), "01234567"),
    ]);
    const [, message, key] = log[1];
    assert.equal(key, `recovery-code-${ID(1)}`);
    assert.equal(message.to, "attorney@example.test");
    assert.equal(message.subject, "Your Rosuno identity check code");
    assert.match(message.text, /Your identity check code is 01234567\./);
    assert.match(message.text, /expires in 15 minutes/);
    assert.match(message.html, /01234567/);
    assert.doesNotMatch(message.html, /<script|style=/);
  }
  for (const [overrides, outcome] of [
    [
      {
        emailArm: {
          outcome: "contact_changed",
          destination: null,
          expiresAt: null,
        },
      },
      "contact_changed",
    ],
    [
      {
        emailArm: {
          outcome: "not_armable",
          destination: null,
          expiresAt: null,
        },
      },
      "not_armable",
    ],
    [
      {
        emailArm: { outcome: "not_found", destination: null, expiresAt: null },
      },
      "not_delivered",
    ],
    [{ emailArm: null }, "not_delivered"],
    [
      { send: () => ({ kind: "failed", reason: "synthetic" }) },
      "not_delivered",
    ],
    [
      {
        send: () => {
          throw new Error("synthetic");
        },
      },
      "not_delivered",
    ],
  ]) {
    const { delivery } = deliveryWorld(overrides);
    assert.equal(
      await (await delivery()).sendEmailCode(ID(1)),
      outcome,
      JSON.stringify(overrides),
    );
  }
  // A malformed code is never armed or sent.
  const { delivery, log } = deliveryWorld({ code: "1234" });
  assert.equal(await (await delivery()).sendEmailCode(ID(1)), "not_delivered");
  assert.deepEqual(log, []);
});

test("P18G-10. the replacement link is armed by its token's hash and emailed once with the link and its expiry, under a fixed key", async () => {
  {
    const { delivery, log } = deliveryWorld();
    const port = await delivery();
    assert.equal(await port.sendReplacementLink(ID(2)), "sent");
    assert.deepEqual(log[0], [
      "armReplacementGrant",
      ID(2),
      replacementTokenHashOf(TOKEN),
    ]);
    const [, message, key] = log[1];
    assert.equal(key, `replacement-link-${ID(2)}`);
    assert.equal(message.to, "attorney@example.test");
    const link = `https://rosuno.example/account/authenticator/replace?token=${TOKEN}`;
    assert.ok(message.text.includes(link));
    assert.ok(message.html.includes(`<a href="${link}">${link}</a>`));
    assert.match(
      message.text,
      /expires on December 10, 2026 at 10:00 AM Coordinated Universal Time \(UTC\)\./,
    );
  }
  for (const [overrides, outcome] of [
    [
      {
        grantArm: {
          outcome: "not_armable",
          destination: null,
          expiresAt: null,
        },
      },
      "not_armable",
    ],
    [
      { grantArm: { outcome: "armed", destination: "a@b.c", expiresAt: null } },
      "not_delivered",
    ],
    [{ token: "short" }, "not_delivered"],
    [
      { send: () => ({ kind: "not_sent", reason: "synthetic" }) },
      "not_delivered",
    ],
  ]) {
    const { delivery } = deliveryWorld(overrides);
    assert.equal(
      await (await delivery()).sendReplacementLink(ID(2)),
      outcome,
      JSON.stringify(overrides),
    );
  }
});

// ---------------------------------------------------------------------------
// Owner decision #54: the staff recovery commands
// ---------------------------------------------------------------------------

function recoveryWorld() {
  const w = createConfigurationWorld();
  const admin = addStaff(w, 1);
  grant(w, admin.userId, "reset_attorney_authenticator");
  const plain = addStaff(w, 2);
  grant(w, plain.userId, "manage_jurisdiction_configuration");
  return { w, admin, plain };
}

function recoverySources(w, who, options = {}) {
  const calls = [];
  const answer =
    (name, fallback) =>
    async (...args) => {
      calls.push([name, ...args]);
      return options[name] ?? fallback;
    };
  const writes = {
    recordPhoneCheck: answer("recordPhoneCheck", {
      kind: "answer",
      outcome: "created",
      value: ID(10),
    }),
    beginEmailCheck: answer("beginEmailCheck", {
      kind: "answer",
      outcome: "created",
      value: ID(11),
    }),
    verifyEmailCode: answer("verifyEmailCode", {
      kind: "answer",
      outcome: "created",
      value: ID(12),
    }),
    recordRecoveryCheck: answer("recordRecoveryCheck", {
      kind: "answer",
      outcome: "superseded",
      value: null,
    }),
  };
  const sources = {
    staff: configurationSources(w, who.authId),
    reads: async () => ({}),
    writes: async () => writes,
  };
  if (options.delivery !== null) {
    sources.delivery = async () => ({
      sendEmailCode: async (id) => {
        calls.push(["sendEmailCode", id]);
        return options.delivery ?? "sent";
      },
      sendReplacementLink: async (id) => {
        calls.push(["sendReplacementLink", id]);
        return "sent";
      },
    });
  }
  return { calls, sources };
}

const utcMinute = (ms) => new Date(ms).toISOString().slice(0, 16);
const PAST = utcMinute(Date.now() - 60 * 60 * 1000);
const STALE = utcMinute(Date.now() - 25 * 60 * 60 * 1000);

test("P18G-11. the phone call-back is recorded with its source type: a bar record needs its reference and the number called; the account's verified phone is read by the database", async () => {
  const { w, admin, plain } = recoveryWorld();
  const bar = {
    attorney: ID(3),
    source_type: "bar_record",
    bar_record_reference: "  Synthetic bar record 123  ",
    phone: "+1 555 010 0100",
    performed_at: PAST,
    outcome: "succeeded",
    notes: "Synthetic notes.",
  };
  {
    const { sources, calls } = recoverySources(w, admin);
    const state = await recordAuthenticatorPhoneCheck(sources, form(bar));
    assert.equal(state.status, "recorded");
    assert.deepEqual(calls, [
      [
        "recordPhoneCheck",
        ID(3),
        "bar_record",
        "Synthetic bar record 123",
        "+1 555 010 0100",
        new Date(`${PAST}:00.000Z`).toISOString(),
        "succeeded",
        "Synthetic notes.",
      ],
    ]);
  }
  {
    const { sources, calls } = recoverySources(w, admin);
    const state = await recordAuthenticatorPhoneCheck(
      sources,
      form({
        ...bar,
        source_type: "account_verified_phone",
        bar_record_reference: "ignored",
        phone: "ignored",
      }),
    );
    assert.equal(state.status, "recorded");
    assert.equal(calls[0][2], "account_verified_phone");
    assert.equal(calls[0][3], null);
    assert.equal(calls[0][4], null);
  }
  for (const [field, value] of [
    ["source_type", "phone_book"],
    ["bar_record_reference", "   "],
    ["phone", "call me"],
    ["phone", "+1 23"],
    ["performed_at", "2999-01-01T00:00"],
    ["performed_at", STALE],
    ["performed_at", "yesterday"],
    ["outcome", "maybe"],
    ["notes", ""],
  ]) {
    const { sources, calls } = recoverySources(w, admin);
    const state = await recordAuthenticatorPhoneCheck(
      sources,
      form({ ...bar, [field]: value }),
    );
    assert.equal(state.status, "invalid", `${field}=${value}`);
    assert.ok(Object.hasOwn(state.fieldErrors, field), `${field}=${value}`);
    assert.deepEqual(calls, []);
  }
  {
    const { sources, calls } = recoverySources(w, plain);
    assert.equal(
      (await recordAuthenticatorPhoneCheck(sources, form(bar))).status,
      "denied",
    );
    assert.deepEqual(calls, []);
  }
  {
    const { sources } = recoverySources(w, admin, {
      recordPhoneCheck: {
        kind: "answer",
        outcome: "account_phone_unavailable",
        value: null,
      },
    });
    const state = await recordAuthenticatorPhoneCheck(sources, form(bar));
    assert.deepEqual(state, {
      status: "refused",
      reason: "account_phone_unavailable",
    });
  }
  // The earlier free-form check is closed by the database.
  {
    const { sources } = recoverySources(w, admin);
    const state = await recordAuthenticatorRecoveryCheck(
      sources,
      form({
        attorney: ID(3),
        check_kind: "bar_record_phone_callback",
        contact_source: "Synthetic",
        contact_used: "+1 555 0100",
        performed_at: PAST,
        outcome: "succeeded",
        notes: "Synthetic.",
      }),
    );
    assert.deepEqual(state, { status: "refused", reason: "superseded" });
  }
});

test("P18G-12. the email code check is opened for the account email or a bar-listed email, then the server arms and sends the code; without email nothing is opened", async () => {
  const { w, admin, plain } = recoveryWorld();
  {
    const { sources, calls } = recoverySources(w, admin);
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({
        attorney: ID(3),
        destination_kind: "account_email",
        bar_email: "ignored@example.test",
        bar_record_reference: "ignored",
      }),
    );
    assert.equal(state.status, "recorded");
    assert.deepEqual(calls, [
      ["beginEmailCheck", ID(3), "account_email", null, null],
      ["sendEmailCode", ID(11)],
    ]);
  }
  {
    const { sources, calls } = recoverySources(w, admin);
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({
        attorney: ID(3),
        destination_kind: "bar_record_email",
        bar_email: " attorney@bar.example ",
        bar_record_reference: " Bar record 123 ",
      }),
    );
    assert.equal(state.status, "recorded");
    assert.deepEqual(calls[0], [
      "beginEmailCheck",
      ID(3),
      "bar_record_email",
      "attorney@bar.example",
      "Bar record 123",
    ]);
  }
  for (const [fields, field] of [
    [{ destination_kind: "sms" }, "destination_kind"],
    [
      {
        destination_kind: "bar_record_email",
        bar_email: "not an email",
        bar_record_reference: "R",
      },
      "bar_email",
    ],
    [
      {
        destination_kind: "bar_record_email",
        bar_email: "a@b.example",
        bar_record_reference: " ",
      },
      "bar_record_reference",
    ],
  ]) {
    const { sources, calls } = recoverySources(w, admin);
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({ attorney: ID(3), ...fields }),
    );
    assert.equal(state.status, "invalid", field);
    assert.ok(Object.hasOwn(state.fieldErrors, field), field);
    assert.deepEqual(calls, []);
  }
  {
    const { sources, calls } = recoverySources(w, admin, { delivery: null });
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({ attorney: ID(3), destination_kind: "account_email" }),
    );
    assert.deepEqual(state, {
      status: "refused",
      reason: "email_not_configured",
    });
    assert.deepEqual(calls, []);
  }
  for (const [sent, reason] of [
    ["contact_changed", "contact_changed"],
    ["not_delivered", "code_not_delivered"],
    ["not_armable", "code_not_delivered"],
  ]) {
    const { sources } = recoverySources(w, admin, { delivery: sent });
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({ attorney: ID(3), destination_kind: "account_email" }),
    );
    assert.deepEqual(state, { status: "refused", reason }, sent);
  }
  {
    const { sources, calls } = recoverySources(w, admin, {
      beginEmailCheck: { kind: "answer", outcome: "rate_limited", value: null },
    });
    const state = await beginAuthenticatorEmailCheck(
      sources,
      form({ attorney: ID(3), destination_kind: "account_email" }),
    );
    assert.deepEqual(state, { status: "refused", reason: "rate_limited" });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ["beginEmailCheck"],
    );
  }
  {
    const { sources, calls } = recoverySources(w, plain);
    assert.equal(
      (
        await beginAuthenticatorEmailCheck(
          sources,
          form({ attorney: ID(3), destination_kind: "account_email" }),
        )
      ).status,
      "denied",
    );
    assert.deepEqual(calls, []);
  }
});

test("P18G-13. the code the attorney reads back is checked by the database: 8 digits (spaces and dashes ignored), and each refusal has its own words", async () => {
  const { w, admin } = recoveryWorld();
  {
    const { sources, calls } = recoverySources(w, admin);
    const state = await verifyAuthenticatorEmailCode(
      sources,
      form({ challenge: ID(11), code: " 0123-4567 " }),
    );
    assert.equal(state.status, "recorded");
    assert.deepEqual(calls, [["verifyEmailCode", ID(11), "01234567"]]);
  }
  for (const code of ["1234567", "123456789", "abcdefgh", ""]) {
    const { sources, calls } = recoverySources(w, admin);
    const state = await verifyAuthenticatorEmailCode(
      sources,
      form({ challenge: ID(11), code }),
    );
    assert.equal(state.status, "invalid", code);
    assert.deepEqual(Object.keys(state.fieldErrors), ["code"]);
    assert.deepEqual(calls, []);
  }
  {
    const { sources, calls } = recoverySources(w, admin);
    assert.equal(
      (
        await verifyAuthenticatorEmailCode(
          sources,
          form({ challenge: "x", code: "01234567" }),
        )
      ).status,
      "unavailable",
    );
    assert.deepEqual(calls, []);
  }
  for (const outcome of [
    "code_already_used",
    "code_void",
    "code_not_sent",
    "code_expired",
    "wrong_code",
    "too_many_attempts",
    "contact_changed",
  ]) {
    const { sources } = recoverySources(w, admin, {
      verifyEmailCode: { kind: "answer", outcome, value: null },
    });
    const state = await verifyAuthenticatorEmailCode(
      sources,
      form({ challenge: ID(11), code: "01234567" }),
    );
    assert.deepEqual(state, { status: "refused", reason: outcome }, outcome);
  }
});

test("P18G-14. every refusal the recovery functions can answer is a known reason with its own message, and none speaks of turning two-step sign-in off", () => {
  const terminal = new Set(["created", "invalid", "denied", "not_found"]);
  for (const list of [
    PHONE_CHECK_OUTCOMES,
    BEGIN_EMAIL_CHECK_OUTCOMES,
    VERIFY_EMAIL_CODE_OUTCOMES,
  ]) {
    for (const outcome of list.filter((o) => !terminal.has(o))) {
      assert.ok(REFUSAL_REASONS.includes(outcome), outcome);
    }
  }
  for (const reason of [
    "superseded",
    "account_phone_unavailable",
    "account_email_unavailable",
    "rate_limited",
    "code_already_used",
    "code_void",
    "code_not_sent",
    "code_expired",
    "wrong_code",
    "too_many_attempts",
    "contact_changed",
    "email_not_configured",
    "code_not_delivered",
    "replacement_not_delivered",
  ]) {
    assert.ok(REFUSAL_REASONS.includes(reason), reason);
    const message = outcomeMessage({ status: "refused", reason });
    assert.ok(message.title && message.body, reason);
    assert.doesNotMatch(
      `${message.title} ${message.body}`,
      /turn(?:ed|s)? off|disabl|bypass|\bSMS\b/i,
      reason,
    );
  }
});

// ---------------------------------------------------------------------------
// Owner decision #55: the attorney's replacement link
// ---------------------------------------------------------------------------

function replacementWorld(options = {}) {
  const world = createStepUpWorld();
  const account = addAccount(world, 1, {
    attorney: "approved",
    factors: options.factors ?? [],
    level: options.level ?? "aal1",
  });
  const asked = [];
  const answers = {
    status: "ready",
    begin: "ready",
    redeem: "redeemed",
    pending: [],
    ...options.answers,
  };
  const port = {
    status: async (token) => {
      asked.push(["status", token]);
      return answers.status;
    },
    begin: async (token) => {
      asked.push(["begin", token]);
      if (answers.begin === "ready") {
        // The database removes every factor the account holds.
        account.factors.splice(0);
      }
      return answers.begin;
    },
    redeem: async (token) => {
      asked.push(["redeem", token]);
      return typeof answers.redeem === "function"
        ? answers.redeem()
        : answers.redeem;
    },
    pending: async () => {
      asked.push(["pending"]);
      return answers.pending;
    },
  };
  const authenticator = sourcesFor(world, account.authId);
  return {
    world,
    account,
    asked,
    sources: { authenticator, port: async () => port },
  };
}

test("P18G-15. the link page reads the link's state for the caller's own account only; a malformed token is not found without asking", async () => {
  for (const status of [
    "ready",
    "expired",
    "used",
    "superseded",
    "not_found",
  ]) {
    const { sources, asked } = replacementWorld({ answers: { status } });
    assert.deepEqual(await resolveReplacementLink(sources, TOKEN), { status });
    assert.deepEqual(asked, [["status", TOKEN]]);
  }
  for (const token of [undefined, "", "x", [TOKEN, TOKEN], `${TOKEN}=`]) {
    const { sources, asked } = replacementWorld();
    assert.deepEqual(await resolveReplacementLink(sources, token), {
      status: "not_found",
    });
    assert.deepEqual(asked, []);
  }
  {
    const { sources } = replacementWorld({ answers: { status: "maybe" } });
    assert.deepEqual(await resolveReplacementLink(sources, TOKEN), {
      status: "unavailable",
    });
  }
  {
    // Not an attorney: nothing is asked.
    const world = createStepUpWorld();
    const account = addAccount(world, 2, { staff: "active" });
    const asked = [];
    const view = await resolveReplacementLink(
      {
        authenticator: sourcesFor(world, account.authId),
        port: async () => {
          asked.push("port");
          return null;
        },
      },
      TOKEN,
    );
    assert.deepEqual(view, { status: "not-attorney" });
    assert.deepEqual(asked, []);
  }
});

test("P18G-16. starting removes every factor through the database, then the ordinary setup starts; the first code verifies the session and the link is redeemed once", async () => {
  const { sources, asked, account } = replacementWorld({
    factors: [{ status: "verified" }],
  });
  const started = await beginReplacement(sources, form({ token: TOKEN }));
  assert.equal(started.status, "pending");
  assert.deepEqual(asked, [["begin", TOKEN]]);
  assert.equal(account.factors.length, 1);
  assert.equal(account.factors[0].status, "unverified");
  // A wrong code redeems nothing.
  const wrong = await confirmReplacement(
    sources,
    form({ token: TOKEN, code: "000000", to: "attorney" }),
  );
  assert.equal(wrong.status, "wrong-code");
  assert.deepEqual(asked, [["begin", TOKEN]]);
  const done = await confirmReplacement(
    sources,
    form({ token: TOKEN, code: "123456", to: "attorney" }),
  );
  assert.deepEqual(done, { status: "redeemed" });
  assert.deepEqual(asked.at(-1), ["redeem", TOKEN]);
  assert.equal(account.level, "aal2");
});

test("P18G-17. an ended link says so; a redemption that cannot see the new assurance yet asks again from a fresh request", async () => {
  for (const begin of ["expired", "used", "superseded", "not_found"]) {
    const { sources, account } = replacementWorld({
      factors: [{ status: "verified" }],
      answers: { begin },
    });
    assert.deepEqual(await beginReplacement(sources, form({ token: TOKEN })), {
      status: "link",
      link: begin,
    });
    assert.equal(account.factors[0].status, "verified");
  }
  for (const fields of [{}, { token: "x" }, { token: [TOKEN, TOKEN] }]) {
    const { sources, asked } = replacementWorld();
    assert.deepEqual(await beginReplacement(sources, form(fields)), {
      status: "link",
      link: "not_found",
    });
    assert.deepEqual(asked, []);
  }
  {
    let answer = "factor_required";
    const { sources, asked } = replacementWorld({
      answers: { redeem: () => answer },
    });
    await beginReplacement(sources, form({ token: TOKEN }));
    const first = await confirmReplacement(
      sources,
      form({ token: TOKEN, code: "123456", to: "attorney" }),
    );
    assert.deepEqual(first, { status: "finish" });
    answer = "redeemed";
    assert.deepEqual(await finishReplacement(sources, form({ token: TOKEN })), {
      status: "redeemed",
    });
    assert.deepEqual(asked.filter((a) => a[0] === "redeem").length, 2);
  }
  for (const redeem of ["expired", "used", "superseded", "not_found"]) {
    const { sources } = replacementWorld({ answers: { redeem } });
    assert.deepEqual(await finishReplacement(sources, form({ token: TOKEN })), {
      status: "link",
      link: redeem,
    });
  }
  {
    const { sources } = replacementWorld({ answers: { redeem: "maybe" } });
    assert.deepEqual(await finishReplacement(sources, form({ token: TOKEN })), {
      status: "unavailable",
    });
  }
});

test("P18G-18. the pending replacement is read strictly: none, or one row with a known link state", async () => {
  assert.equal(pendingReplacementOf([]), null);
  assert.deepEqual(
    pendingReplacementOf([
      { reset_at: EXPIRES, link_state: "sent", link_expires_at: EXPIRES },
    ]),
    { resetAt: EXPIRES, linkState: "sent", linkExpiresAt: EXPIRES },
  );
  assert.deepEqual(
    pendingReplacementOf([
      { reset_at: EXPIRES, link_state: "missing", link_expires_at: null },
    ]),
    { resetAt: EXPIRES, linkState: "missing", linkExpiresAt: null },
  );
  for (const bad of [
    null,
    "rows",
    [{ reset_at: EXPIRES, link_state: "sent", link_expires_at: null }],
    [{ reset_at: EXPIRES, link_state: "lost", link_expires_at: EXPIRES }],
    [{ reset_at: "x", link_state: "sent", link_expires_at: EXPIRES }],
    [
      {
        reset_at: EXPIRES,
        link_state: "sent",
        link_expires_at: EXPIRES,
        token: TOKEN,
      },
    ],
    [
      { reset_at: EXPIRES, link_state: "sent", link_expires_at: EXPIRES },
      { reset_at: EXPIRES, link_state: "sent", link_expires_at: EXPIRES },
    ],
  ]) {
    assert.equal(pendingReplacementOf(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(await readPendingReplacement(async () => null), undefined);
  assert.equal(
    await readPendingReplacement(async () => ({
      pending: async () => {
        throw new Error("synthetic");
      },
    })),
    undefined,
  );
});

test("P18G-19. after a reset, a pending replacement sends the attorney to the set-up page instead of a code from another authenticator; staff never ask", async () => {
  const gateWorld = (level, cutoff, pending) => {
    const world = createStepUpWorld();
    const account = addAccount(world, 1, {
      attorney: "approved",
      factors: [{}],
      level,
    });
    const asked = [];
    return {
      asked,
      sources: sourcesFor(world, account.authId, {
        sources: {
          resetCutoff: async () => ({ met: async () => cutoff }),
          replacement: async () => ({
            pending: async () => {
              asked.push("pending");
              return pending;
            },
          }),
        },
      }),
    };
  };
  const ROW = [
    { reset_at: EXPIRES, link_state: "sent", link_expires_at: EXPIRES },
  ];
  {
    const { sources, asked } = gateWorld("aal2", false, ROW);
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "enrollment-required",
    });
    assert.deepEqual(asked, ["pending"]);
  }
  {
    const { sources } = gateWorld("aal2", false, []);
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "step-up-required",
    });
  }
  {
    // A verified session the database counts passes without asking.
    const { sources, asked } = gateWorld("aal2", true, ROW);
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "pass",
    });
    assert.deepEqual(asked, []);
  }
  {
    const { sources } = gateWorld("aal1", true, ROW);
    assert.deepEqual(await resolveStepUpGate(sources, "attorney"), {
      status: "enrollment-required",
    });
  }
  for (const pending of [[], "rows", null, [...ROW, ...ROW]]) {
    const { sources } = gateWorld("aal1", true, pending);
    assert.deepEqual(
      await resolveStepUpGate(sources, "attorney"),
      { status: "step-up-required" },
      JSON.stringify(pending),
    );
  }
  {
    const world = createStepUpWorld();
    const account = addAccount(world, 2, {
      staff: "active",
      factors: [{}],
      level: "aal1",
    });
    const asked = [];
    const sources = sourcesFor(world, account.authId, {
      sources: {
        replacement: async () => ({
          pending: async () => {
            asked.push("pending");
            return ROW;
          },
        }),
      },
    });
    assert.deepEqual(await resolveStepUpGate(sources, "staff"), {
      status: "step-up-required",
    });
    assert.deepEqual(asked, []);
  }
});

// ---------------------------------------------------------------------------
// Owner decision #56: focus areas, never verified certifications
// ---------------------------------------------------------------------------

test("P18G-20. specializations are shown as focus areas chosen by the attorney, never as verified certifications", () => {
  assert.equal(FOCUS_AREAS_LABEL, "Focus areas");
  assert.equal(
    FOCUS_AREAS_NOTE,
    "Focus areas are chosen by the attorney. They are not verified certifications.",
  );
  for (const file of [
    "src/presentation/attorney-card.tsx",
    "src/presentation/attorney-profile.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.match(code, /FOCUS_AREAS_LABEL|Focus areas/, file);
    assert.doesNotMatch(
      code,
      /certified specialist|verified speciali|board[- ]certified/i,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// The migrations' source contracts
// ---------------------------------------------------------------------------

test("P18G-21. the public read limit wraps exactly the sixteen public reads, each volatile and admitted once; the limiter and the site key are closed to every client role", () => {
  const sql = readRepository(
    "supabase/migrations/20261219020000_dev_001_public_read_rate_limits.sql",
  );
  const wrapped = [
    ...sql.matchAll(
      /create or replace function public\.(\w+)\([\s\S]*?\n\$function\$;/g,
    ),
  ].filter((m) => /public_read_admit\('/.test(m[0]));
  assert.equal(wrapped.length, 16);
  for (const [body, name] of wrapped) {
    assert.equal(
      body.match(/public\.public_read_admit\('(\w+)'\)/g).length,
      1,
      name,
    );
    assert.ok(body.includes(`public.public_read_admit('${name}')`), name);
    assert.match(body, /\bvolatile\b/i, name);
    assert.doesNotMatch(body, /\b(?:stable|immutable)\b/i, name);
  }
  assert.match(
    sql,
    /revoke all on function public\.public_read_admit\(text\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql,
    /revoke all on function public\.public_read_site_key\(\) from public, anon, authenticated, service_role;\ngrant execute on function public\.public_read_site_key\(\) to service_role;/,
  );
  assert.match(sql, /errcode = 'PT429'/);
  assert.doesNotMatch(sql, /\bdelete from public\.public_read_site_keys\b/);
  // DEV-001 pass 18h: the limiter's own contract.
  const admit = sql.slice(
    sql.indexOf("create function public.public_read_admit(p_read text)"),
    sql.indexOf("create function public.public_read_site_key()"),
  );
  const code = admit.replace(/--.*$/gm, "");
  // Each request counts in its own backend's row; the source is the sum.
  assert.match(
    code,
    /insert into public\.public_read_rate_windows as w \(bucket, window_start, shard, hits\)\n {2}values \(v_bucket, v_window, pg_catalog\.pg_backend_pid\(\), 1\)\n {2}on conflict \(bucket, window_start, shard\) do update/,
  );
  assert.match(code, /select coalesce\(sum\(w\.hits\), 0\) into v_hits/);
  // The address is cf-connecting-ip only, IPv6 by /64; never x-forwarded-for.
  assert.doesNotMatch(code, /x-forwarded-for/);
  assert.match(code, /v_headers ->> 'cf-connecting-ip'/);
  assert.match(code, /network\(set_masklen\(v_ip, 64\)\)::text/);
  // A missing address shares one high-limit fallback bucket; the site key
  // without a visitor value is counted in one high-limit server bucket.
  assert.match(
    code,
    /v_class := 'fallback';\n {6}v_key := 'unknown';\n {6}v_limit := c_fallback_limit;/,
  );
  assert.match(
    code,
    /v_class := 'server';\n {6}v_key := 'site';\n {6}v_limit := c_server_limit;/,
  );
  assert.doesNotMatch(code, /\breturn;\n\s*end if;\n\s*v_class := 'visitor'/);
  // Pruning: off the hot path, after the limit check, at random.
  assert.doesNotMatch(code, /\bdelete\b/);
  assert.ok(
    code.indexOf("if pg_catalog.random() < c_prune_chance then") >
      code.indexOf("errcode = 'PT429'"),
  );
  const prune = sql.slice(
    sql.indexOf("create function public.public_read_rate_windows_prune()"),
    sql.indexOf("create function public.public_read_admit(p_read text)"),
  );
  assert.match(prune, /pg_catalog\.pg_try_advisory_xact_lock\(/);
  assert.match(prune, /limit c_batch\n {4}for update skip locked/);
  assert.doesNotMatch(
    prune,
    /pg_advisory_xact_lock\(|pg_advisory_lock\(|\block table\b/,
  );
  assert.match(
    sql,
    /revoke all on function public\.public_read_rate_windows_prune\(\) from public, anon, authenticated, service_role;\n/,
  );
  assert.doesNotMatch(
    sql,
    /grant execute on function public\.public_read_rate_windows_prune/,
  );
  assert.doesNotMatch(sql, /\bcron\./);
});

test("P18G-21b. the recovery migration's corrections: the account email needs a confirmation older than 30 days and a settled email identity; the email code check locks the account before the challenge; after a redeemed replacement a factor created after the redemption counts (DEV-001 pass 18h)", () => {
  const sql = readRepository(
    "supabase/migrations/20261219010000_dev_001_recovery_channels.sql",
  );
  const contact = sql.slice(
    sql.indexOf("create function public.account_recovery_contact("),
    sql.indexOf(
      "create function public.session_meets_authenticator_recovery()",
    ),
  );
  assert.match(
    contact,
    /and u\.email_confirmed_at < clock_timestamp\(\) - \$2\n/,
  );
  assert.doesNotMatch(contact, /email_confirmed_at <= clock_timestamp\(\)\n/);
  assert.match(
    contact,
    /from auth\.identities as i\n\s+where i\.user_id = \$1\n\s+and i\.provider = ''email''/,
  );
  assert.match(contact, /and i\.updated_at < clock_timestamp\(\) - \$3/);
  assert.match(
    contact,
    /if v_identities is distinct from 1 or v_settled is distinct from 1 then\n\s+return null;/,
  );
  const verify = sql.slice(
    sql.indexOf(
      "create function public.staff_verify_authenticator_email_code(",
    ),
    sql.indexOf(
      "-- staff_record_authenticator_recovery_check (latest: 20261218010000): closed.",
    ),
  );
  const userLock = verify.indexOf(
    "from public.users as u\n  where u.id = v_attorney_user\n  for update;",
  );
  const challengeLock = verify.indexOf(
    "and c.attorney_user_id = v_attorney_user\n  for update;",
  );
  assert.ok(
    userLock > 0 && challengeLock > userLock,
    `${userLock} ${challengeLock}`,
  );
  assert.equal(verify.match(/\bfor (?:update|share)\b/g).length, 2);
  const begin = sql.slice(
    sql.indexOf(
      "create function public.staff_begin_authenticator_email_check(",
    ),
    sql.indexOf("create function public.authenticator_email_challenge_arm("),
  );
  assert.ok(
    begin.indexOf("for update;") <
      begin.indexOf("update public.authenticator_email_challenges"),
  );
  const meets = sql.slice(
    sql.indexOf(
      "create function public.session_meets_authenticator_recovery()",
    ),
    sql.indexOf("-- current_session_aal2 (latest: 20261217010000)."),
  );
  assert.match(
    meets,
    /f\.status::text = ''verified'' and \(f\.id = \$3 or f\.created_at > \$4\)/,
  );
  assert.match(meets, /using v_factor, v_sub, v_approved, v_redeemed;/);
  assert.match(
    meets,
    /public\.session_predates_authenticator_reset\(\) is not false then\n\s+return false;/,
  );
});

test("P18G-22. the recovery arms run for service_role alone; every function names no actor and fixes its search path", () => {
  const sql = readRepository(
    "supabase/migrations/20261219010000_dev_001_recovery_channels.sql",
  );
  for (const [name, args] of [
    ["authenticator_email_challenge_arm", "uuid, text"],
    ["authenticator_replacement_grant_arm", "uuid, text"],
  ]) {
    assert.ok(
      sql.includes(
        `revoke all on function public.${name}(${args})\n  from public, anon, authenticated, service_role;\ngrant execute on function public.${name}(${args}) to service_role;\n`,
      ),
      name,
    );
    assert.equal(
      sql.match(
        new RegExp(`grant execute on function public\\.${name}\\(`, "g"),
      ).length,
      1,
      name,
    );
  }
  const functions = [
    ...sql.matchAll(
      /create (?:or replace )?function public\.(\w+)\(([^)]*)\)[\s\S]*?\n\$function\$;/g,
    ),
  ];
  assert.ok(functions.length >= 16, String(functions.length));
  for (const [body, name, args] of functions) {
    assert.match(body, /\nset search_path = pg_catalog(?:, pg_temp)?\n/, name);
    assert.doesNotMatch(args, /p_(?:actor|staff|caller|user)(?:_id)?\b/, name);
  }
});
