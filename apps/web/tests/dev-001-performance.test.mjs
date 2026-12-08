// DEV-001 performance pass: the request-scoped read memo shares only identical
// read-only answers within one request, and forgets everything on any other
// request.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createReadMemo,
  readKeyOf,
} from "../src/infrastructure/identity/request-read-memo.ts";

const BASE = "https://db.example.test";
const AUTH = { apikey: "k", Authorization: "Bearer caller-a" };

function countingFetch() {
  const calls = [];
  const fetchFn = async (input, init) => {
    calls.push([String(input), init?.method ?? "GET"]);
    const status = String(input).includes("fail") ? 500 : 200;
    return new Response(JSON.stringify({ n: calls.length }), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchFn };
}

test("1. identical reads are asked once and answered twice", async () => {
  const { calls, fetchFn } = countingFetch();
  const memo = createReadMemo(fetchFn);
  const url = `${BASE}/rest/v1/users?select=id&auth_user_id=eq.x`;
  const [a, b] = await Promise.all([
    memo.fetch(url, { headers: AUTH }),
    memo.fetch(url, { headers: AUTH }),
  ]);
  assert.deepEqual(await a.json(), { n: 1 });
  assert.deepEqual(await b.json(), { n: 1 });
  const rpc = `${BASE}/rest/v1/rpc/staff_queue_counts`;
  await memo.fetch(rpc, { method: "POST", headers: AUTH, body: "{}" });
  // A function call is never shared, and it forgets the stored answers.
  const again = await memo.fetch(rpc, {
    method: "POST",
    headers: AUTH,
    body: "{}",
  });
  assert.deepEqual(await again.json(), { n: 3 });
  const user = `${BASE}/auth/v1/user`;
  await memo.fetch(user, { headers: AUTH });
  await memo.fetch(user, { headers: AUTH });
  assert.equal(calls.length, 4);
  assert.deepEqual(memo.stats(), { shared: 2, sent: 4 });
});

test("2. a different caller, body or URL is never shared", async () => {
  const { calls, fetchFn } = countingFetch();
  const memo = createReadMemo(fetchFn);
  const url = `${BASE}/rest/v1/users?select=id`;
  await memo.fetch(url, { headers: AUTH });
  await memo.fetch(url, {
    headers: { ...AUTH, Authorization: "Bearer caller-b" },
  });
  await memo.fetch(`${url}&limit=1`, { headers: AUTH });
  assert.equal(calls.length, 3);
});

test("3. any write, function call or other request forgets every answer", async () => {
  const { calls, fetchFn } = countingFetch();
  const memo = createReadMemo(fetchFn);
  const url = `${BASE}/rest/v1/users?select=id`;
  const others = [
    [`${BASE}/rest/v1/users?id=eq.1`, { method: "PATCH", body: "{}" }],
    [`${BASE}/rest/v1/rpc/attorney_presence_heartbeat`, { method: "POST" }],
    [`${BASE}/rest/v1/rpc/public_attorney_profile`, { method: "POST" }],
    [`${BASE}/auth/v1/token?grant_type=refresh_token`, { method: "POST" }],
    [`${BASE}/auth/v1/logout`, { method: "POST" }],
    [`${BASE}/storage/v1/object/x`, { method: "GET" }],
  ];
  for (const [other, init] of others) {
    await memo.fetch(url, { headers: AUTH });
    await memo.fetch(other, { ...init, headers: AUTH });
    await memo.fetch(url, { headers: AUTH });
  }
  // The first read, then per round the other request and the read asked
  // afresh (each round's opening read is shared from the previous round's).
  assert.equal(calls.length, 1 + others.length * 2);
});

test("4. failures are never replayed and signalled requests are never shared", async () => {
  const { calls, fetchFn } = countingFetch();
  const memo = createReadMemo(fetchFn);
  const failing = `${BASE}/rest/v1/fail?select=id`;
  const first = await memo.fetch(failing, { headers: AUTH });
  assert.equal(first.status, 500);
  await memo.fetch(failing, { headers: AUTH });
  const url = `${BASE}/rest/v1/users?select=id`;
  const signal = new AbortController().signal;
  await memo.fetch(url, { headers: AUTH, signal });
  await memo.fetch(url, { headers: AUTH, signal });
  await memo.fetch(new Request(url, { headers: AUTH }));
  assert.equal(calls.length, 5);
});

test("5. only data-API reads and the own Auth user have a key", () => {
  const key = (path, init) => readKeyOf(`${BASE}${path}`, init);
  assert.notEqual(key("/rest/v1/users?select=id"), null);
  assert.notEqual(key("/auth/v1/user"), null);
  assert.equal(key("/rest/v1/rpc/f", { method: "POST", body: "{}" }), null);
  assert.equal(key("/rest/v1/users", { method: "POST", body: "{}" }), null);
  assert.equal(key("/rest/v1/users", { method: "DELETE" }), null);
  assert.equal(key("/auth/v1/admin/users"), null);
  assert.equal(key("/storage/v1/object/x"), null);
  assert.equal(key("/functions/v1/x"), null);
  // The header order never changes the key; a header value always does.
  assert.equal(
    key("/rest/v1/users", { headers: { a: "1", b: "2" } }),
    key("/rest/v1/users", { headers: { b: "2", a: "1" } }),
  );
  assert.notEqual(
    key("/rest/v1/users", { headers: { a: "1" } }),
    key("/rest/v1/users", { headers: { a: "2" } }),
  );
});

test("6. the server client shares one memo per request, strict in a Server Action, none outside a request; the proxy keeps plain fetch", () => {
  const source = readFileSync(
    new URL(
      "../src/infrastructure/identity/supabase-server.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    source,
    /const requestReadMemo = cache\(\(mode: ReadMemoMode\) =>\n {2}createReadMemo\(undefined, mode\),\n\);/,
  );
  assert.match(
    source,
    /\(await requestHeaders\(\)\)\.has\("next-action"\)\n\s*\? "action"\n\s*: "render";/,
  );
  assert.match(
    source,
    /return memo === requestReadMemo\(mode\) \? memo\.fetch : undefined;/,
  );
  assert.match(
    source,
    /global: fetch === undefined \? \{ headers \} : \{ headers, fetch \},/,
  );
  const proxy = source.slice(
    source.indexOf("export async function refreshSupabaseSession"),
  );
  assert.doesNotMatch(proxy, /requestReadMemo|requestFetch|global:/);
});

test("6b. in a render a function call keeps the stored answers; a row write, Auth change or other request forgets them", async () => {
  const { calls, fetchFn } = countingFetch();
  const memo = createReadMemo(fetchFn, "render");
  const url = `${BASE}/rest/v1/users?select=id`;
  const read = () => memo.fetch(url, { headers: AUTH });
  await read();
  await memo.fetch(`${BASE}/rest/v1/rpc/staff_queue_counts`, {
    method: "POST",
    headers: new Headers({ ...AUTH, "Content-Type": "application/json" }),
    body: "{}",
  });
  await read();
  assert.equal(calls.length, 2);
  const forgetting = [
    [`${BASE}/rest/v1/users`, { method: "POST", headers: new Headers({ ...AUTH, Prefer: "return=minimal" }), body: "{}" }],
    [`${BASE}/rest/v1/users?id=eq.1`, { method: "PATCH", headers: AUTH, body: "{}" }],
    [`${BASE}/rest/v1/users?id=eq.1`, { method: "DELETE", headers: AUTH }],
    [`${BASE}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: AUTH }],
    [`${BASE}/auth/v1/logout`, { method: "POST", headers: AUTH }],
    [`${BASE}/storage/v1/object/x`, { method: "POST", headers: AUTH }],
  ];
  for (const [other, init] of forgetting) {
    const before = calls.length;
    await memo.fetch(other, init);
    await read();
    assert.equal(calls.length, before + 2, `${init.method} ${other}`);
  }
  // The default (a Server Action) forgets on a function call too.
  const strict = countingFetch();
  const action = createReadMemo(strict.fetchFn);
  await action.fetch(url, { headers: AUTH });
  await action.fetch(`${BASE}/rest/v1/rpc/f`, { method: "POST", headers: AUTH, body: "{}" });
  await action.fetch(url, { headers: AUTH });
  assert.equal(strict.calls.length, 3);
});

test("7. the attorney's following pages refresh when the incoming Requests or the workspace stamp change, with a slow safety net", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const presence = read("app/attorney/presence.tsx");
  // The owner's cadence of the incoming poll is unchanged.
  assert.match(presence, /const POLL_MS = 10000;/);
  assert.match(
    presence,
    /const FOLLOWING_PAGES: readonly string\[\] = \[\n {2}"\/attorney\/dashboard",\n {2}"\/attorney\/requests",\n {2}"\/attorney\/consultations",\n\];/,
  );
  assert.match(
    presence,
    /\(key !== null &&\n\s*lastIncoming\.current !== null &&\n\s*lastIncoming\.current !== key\) \|\|\n\s*\(stamp !== null &&\n\s*lastStamp\.current !== null &&\n\s*lastStamp\.current !== stamp\);/,
  );
  assert.match(
    presence,
    /if \(changed && followsWorkspace\(shownOn\.current\)\) \{\n\s*router\.refresh\(\);/,
  );
  for (const page of ["app/attorney/dashboard/page.tsx", "app/attorney/requests/page.tsx"]) {
    assert.match(read(page), /<LiveRefresh seconds=\{60\} \/>/, page);
  }
  // The detail pages and every client page keep their own timers.
  assert.match(read("app/attorney/requests/[request]/page.tsx"), /<LiveRefresh\n\s*seconds=\{10\}/);
  assert.match(read("app/attorney/consultations/[consultation]/page.tsx"), /<LiveRefresh seconds=\{15\} active=\{!ended\} \/>/);
  assert.match(read("app/client/requests/[request]/page.tsx"), /<LiveRefresh seconds=\{10\} active=\{live\} \/>/);
  assert.match(read("app/client/consultations/[consultation]/page.tsx"), /<LiveRefresh seconds=\{10\} active=\{!ended\} \/>/);
  assert.match(read("app/client/page.tsx"), /<LiveRefresh seconds=\{30\} \/>/);
  // The poll carries the stamp.
  assert.match(read("app/attorney/requests/actions.ts"), /resolveWorkspaceStamp\(ATTORNEY_REQUEST_SOURCES\),/);
});

// --- Batched staff capability answers ----------------------------------------

const { createCapabilityBatch, createConfigurationReads, createRenderMemoizedReads } =
  await import("../src/infrastructure/staff/staff-configuration-adapter.ts");
const { resolveWorkspaceStamp } = await import("../src/application/attorney-requests.ts");

const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const GRANTED = { kind: "answer", granted: true };
const DENIED = { kind: "answer", granted: false };
const UNREADABLE = { kind: "unreadable" };

function rpcClient(answer) {
  const log = [];
  const client = {
    rpc(name, args) {
      log.push([name, args]);
      return { then: (resolve, reject) => Promise.resolve(answer(name, args)).then(resolve, reject) };
    },
    from() {
      throw new Error("no table read expected");
    },
  };
  return { client, log };
}

// A port whose single question grants exactly the capabilities in `held`.
function fakeReads({ held = [], batched, single } = {}) {
  const calls = { single: 0, batched: 0 };
  const reads = {
    holdsCapability: async (capability) => {
      calls.single += 1;
      return single ? single(capability) : held.includes(capability) ? GRANTED : DENIED;
    },
  };
  if (batched !== undefined) {
    reads.holdsCapabilities = async (questions) => {
      calls.batched += 1;
      return batched(questions);
    };
  }
  return { reads, calls };
}

const Q = (capability, jurisdictionId = null, anyJurisdiction = false) => ({
  capability,
  jurisdictionId,
  anyJurisdiction,
});

test("8. the questions of one tick go out as one batched call and each gets its own answer, in order", async () => {
  const { reads, calls } = fakeReads({
    batched: (questions) =>
      questions.map((q) => (q.capability === "manage_attorney_verification" ? GRANTED : DENIED)),
  });
  const ask = createCapabilityBatch(async () => reads);
  const answers = await Promise.all([
    ask(Q("manage_policy_configuration")),
    ask(Q("manage_attorney_verification", UUID(1))),
    ask(Q("manage_staff_capabilities", null, true)),
  ]);
  assert.deepEqual(answers, [DENIED, GRANTED, DENIED]);
  assert.deepEqual(calls, { single: 0, batched: 1 });
  // A later tick is a new call.
  assert.deepEqual(await ask(Q("manage_attorney_verification")), GRANTED);
  assert.equal(calls.batched, 2);
});

test("9. a batch of the wrong length, one that throws, or no port leaves every question unreadable; nothing is ever granted by default", async () => {
  for (const batched of [
    (questions) => questions.slice(1).map(() => GRANTED),
    () => {
      throw new Error("synthetic");
    },
    () => "granted",
  ]) {
    // The single question also fails, so no fallback can grant anything.
    const { reads } = fakeReads({ batched, single: () => UNREADABLE });
    const ask = createCapabilityBatch(async () => reads);
    assert.deepEqual(
      await Promise.all([ask(Q("manage_attorney_verification")), ask(Q("manage_financial_operations"))]),
      [UNREADABLE, UNREADABLE],
    );
  }
  const ask = createCapabilityBatch(async () => null);
  assert.deepEqual(await ask(Q("manage_attorney_verification")), UNREADABLE);
  const throwing = createCapabilityBatch(async () => {
    throw new Error("synthetic");
  });
  assert.deepEqual(await throwing(Q("manage_attorney_verification")), UNREADABLE);
});

test("10. without a batched read, or when the batched call answers nothing readable (its migration not yet applied), each question is asked on its own", async () => {
  const plain = fakeReads({ held: ["manage_attorney_verification"] });
  const ask = createCapabilityBatch(async () => plain.reads);
  assert.deepEqual(
    await Promise.all([ask(Q("manage_attorney_verification")), ask(Q("manage_financial_operations"))]),
    [GRANTED, DENIED],
  );
  assert.equal(plain.calls.single, 2);
  const missing = fakeReads({
    held: ["manage_financial_operations"],
    batched: (questions) => questions.map(() => UNREADABLE),
  });
  const askMissing = createCapabilityBatch(async () => missing.reads);
  assert.deepEqual(
    await Promise.all([askMissing(Q("manage_attorney_verification")), askMissing(Q("manage_financial_operations"))]),
    [DENIED, GRANTED],
  );
  assert.deepEqual(missing.calls, { single: 2, batched: 1 });
});

test("11. more than 64 questions in one tick go out in chunks of at most 64", async () => {
  const sizes = [];
  const { reads } = fakeReads({
    batched: (questions) => {
      sizes.push(questions.length);
      return questions.map(() => DENIED);
    },
  });
  const ask = createCapabilityBatch(async () => reads);
  const answers = await Promise.all(
    Array.from({ length: 130 }, (_, i) => ask(Q("manage_attorney_verification", UUID(i + 1)))),
  );
  assert.equal(answers.length, 130);
  assert.ok(answers.every((a) => a.kind === "answer" && a.granted === false));
  assert.deepEqual(sizes, [64, 64, 2]);
});

test("12. outside a render each question is still asked on its own (no request cache, no batch)", async () => {
  const { reads, calls } = fakeReads({
    held: ["manage_attorney_verification"],
    batched: (questions) => questions.map(() => GRANTED),
  });
  const port = await createRenderMemoizedReads(async () => reads)();
  assert.deepEqual(await port.holdsCapability("manage_financial_operations", null, false), DENIED);
  assert.deepEqual(await port.holdsCapability("manage_attorney_verification", null, false), GRANTED);
  assert.deepEqual(calls, { single: 2, batched: 0 });
});

test("13. the adapter sends only well-formed questions, with exact arrays, and accepts only one boolean per question sent", async () => {
  let reply = { data: [true, false], error: null };
  const { client, log } = rpcClient(() => reply);
  const reads = await createConfigurationReads(async () => client, 50)();
  const questions = [
    Q("manage_policy_configuration", UUID(5), false),
    Q("not_a_capability"),
    Q("manage_attorney_verification", "not-a-uuid"),
    Q("manage_staff_capabilities", null, true),
  ];
  assert.deepEqual(await reads.holdsCapabilities(questions), [
    GRANTED,
    UNREADABLE,
    UNREADABLE,
    DENIED,
  ]);
  assert.deepEqual(log, [
    [
      "staff_capability_answers",
      {
        p_capabilities: ["manage_policy_configuration", "manage_staff_capabilities"],
        p_jurisdictions: [UUID(5), null],
        p_any_jurisdiction: [false, true],
      },
    ],
  ]);
  for (const bad of [
    { data: [true], error: null },
    { data: [true, "false"], error: null },
    { data: null, error: null },
    { data: [true, true], error: { message: "synthetic" } },
  ]) {
    reply = bad;
    assert.deepEqual(
      await reads.holdsCapabilities([Q("manage_attorney_verification"), Q("manage_financial_operations")]),
      [UNREADABLE, UNREADABLE],
    );
  }
  // Nothing well formed, or more than 64, is never sent.
  log.length = 0;
  assert.deepEqual(await reads.holdsCapabilities([Q("nope")]), [UNREADABLE]);
  assert.equal(
    (await reads.holdsCapabilities(Array.from({ length: 65 }, () => Q("manage_attorney_verification"))))
      .length,
    65,
  );
  assert.equal(log.length, 0);
});

test("14. the workspace stamp is accepted only as a 32-hex digest; anything else is no stamp", async () => {
  const sources = (answer) => ({ reads: async () => ({ stamp: async () => answer }) });
  const digest = "0123456789abcdef0123456789abcdef";
  assert.equal(await resolveWorkspaceStamp(sources({ kind: "answer", stamp: digest })), digest);
  for (const answer of [
    { kind: "answer", stamp: null },
    { kind: "answer", stamp: digest.toUpperCase() },
    { kind: "answer", stamp: `${digest}0` },
    { kind: "answer", stamp: 42 },
    { kind: "unreadable" },
    null,
  ]) {
    assert.equal(await resolveWorkspaceStamp(sources(answer)), null, JSON.stringify(answer));
  }
  assert.equal(await resolveWorkspaceStamp({ reads: async () => null }), null);
  assert.equal(await resolveWorkspaceStamp({ reads: async () => ({}) }), null);
  assert.equal(
    await resolveWorkspaceStamp({
      reads: async () => ({
        stamp: async () => {
          throw new Error("synthetic");
        },
      }),
    }),
    null,
  );
});
