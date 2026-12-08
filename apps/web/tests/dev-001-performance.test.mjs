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
