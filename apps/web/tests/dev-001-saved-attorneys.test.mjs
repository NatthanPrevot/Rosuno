// DEV-001: Saved attorneys (the design's client "Saved attorneys" page and the
// bookmark on an attorney's card and profile).
//
// SA-1 the use case reads the saved list strictly and gates on the verified
// client; SA-2 the save command checks its input, re-verifies the client and
// maps the database's answers; SA-3 the keys read draws nothing on a guess;
// SA-4 the migration's table is private (RLS on, no API privilege) and each
// function is granted to authenticated alone; SA-5 the surfaces are wired as
// designed (navigation, card, profile, directory) and the proposed-feature
// marks are gone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  resolveSavedAttorneys,
  resolveSavedKeys,
  savedKeyOf,
  setSavedAttorney,
} from "../src/application/saved-attorneys.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261228010000_dev_001_saved_attorneys.sql",
    import.meta.url,
  ),
  "utf8",
);

const SUBJECT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const J1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const rows = (list) => ({ kind: "rows", rows: list });

function clientIntake(kind = "client") {
  return {
    session: { currentSubject: async () => (kind === "anon" ? null : SUBJECT) },
    contexts: {
      contextsOf: async () => (kind === "client" ? ["client"] : ["attorney"]),
    },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: SUBJECT,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async () =>
        rows([{ id: USER, auth_user_id: SUBJECT, account_state: "active" }]),
      clientProfilesOf: async () => rows([{ id: CLIENT, user_id: USER }]),
    }),
    writes: async () => ({}),
  };
}

function savedRow(attorney, extra = {}) {
  return {
    display_position: 1,
    attorney_id: attorney,
    display_name: "Mia Alvarez",
    headline: null,
    years_experience: 7,
    practice_areas: ["Family law"],
    available_now: false,
    has_scheduled_availability: true,
    more_after: false,
    jurisdiction_id: J1,
    jurisdiction_name: "Arizona",
    saved_at: "2026-12-01T10:00:00Z",
    ...extra,
  };
}

function sources({ kind = "client", cards = [], keys = [], answer } = {}) {
  const calls = [];
  return {
    calls,
    value: {
      clientIntake: clientIntake(kind),
      port: async () => ({
        cards: async () => rows(cards),
        keys: async () => rows(keys),
        set: async (...args) => {
          calls.push(args);
          return answer;
        },
      }),
    },
  };
}

const discovery = { reads: async () => null };
const form = (fields) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.append(k, v);
  return data;
};

test("SA-1. the saved list is read strictly, newest first as the database answers, and only for the verified client", async () => {
  const ready = await resolveSavedAttorneys(
    sources({ cards: [savedRow(A1), savedRow(A2, { display_position: 2 })] })
      .value,
    discovery,
  );
  assert.equal(ready.status, "ready");
  assert.deepEqual(
    ready.cards.map((c) => c.attorney.attorneyId),
    [A1, A2],
  );
  assert.equal(ready.cards[0].attorney.jurisdictionName, "Arizona");
  assert.equal(ready.cards[0].details, null);
  // A malformed or extra column, a duplicate pair or too many rows: unavailable.
  for (const cards of [
    [savedRow(A1, { extra: 1 })],
    [savedRow("not-a-uuid")],
    [savedRow(A1), savedRow(A1)],
    [savedRow(A1, { years_experience: -1 })],
    Array.from({ length: 51 }, (_, i) =>
      savedRow(`aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`),
    ),
  ]) {
    assert.equal(
      (await resolveSavedAttorneys(sources({ cards }).value, discovery)).status,
      "unavailable",
    );
  }
  assert.equal(
    (await resolveSavedAttorneys(sources({ kind: "anon" }).value, discovery))
      .status,
    "sign-in-required",
  );
  assert.equal(
    (await resolveSavedAttorneys(sources({ kind: "other" }).value, discovery))
      .status,
    "denied",
  );
  const none = await resolveSavedAttorneys(sources().value, discovery);
  assert.deepEqual(none, { status: "ready", cards: [] });
});

test("SA-2. saving and removing check the input, re-verify the client and map the database's answers", async () => {
  const on = form({ attorney: A1, jurisdiction: J1, save: "on" });
  for (const [answer, status] of [
    ["saved", "saved"],
    ["removed", "removed"],
    ["unchanged", "unchanged"],
    ["limit", "limit"],
    ["unavailable", "unlisted"],
    ["denied", "denied"],
    ["invalid", "invalid"],
    ["surprise", "unavailable"],
    [undefined, "unavailable"],
  ]) {
    const s = sources({ answer });
    assert.equal((await setSavedAttorney(s.value, on)).status, status, answer);
    assert.deepEqual(s.calls, [[A1, J1, true]]);
  }
  const off = sources({ answer: "removed" });
  await setSavedAttorney(
    off.value,
    form({ attorney: A1, jurisdiction: J1, save: "off" }),
  );
  assert.deepEqual(off.calls, [[A1, J1, false]]);
  // Bad input never reaches the database.
  for (const bad of [
    form({ attorney: "x", jurisdiction: J1, save: "on" }),
    form({ attorney: A1, jurisdiction: "", save: "on" }),
    form({ attorney: A1, jurisdiction: J1, save: "yes" }),
    form({ attorney: A1, jurisdiction: J1 }),
    "not a form",
  ]) {
    const s = sources({ answer: "saved" });
    assert.equal((await setSavedAttorney(s.value, bad)).status, "invalid");
    assert.deepEqual(s.calls, []);
  }
  // Another kind of account or a visitor never reaches it either.
  for (const kind of ["anon", "other"]) {
    const s = sources({ kind, answer: "saved" });
    assert.notEqual((await setSavedAttorney(s.value, on)).status, "saved");
    assert.deepEqual(s.calls, []);
  }
});

test("SA-3. the keys draw nothing as saved on a guess", async () => {
  const ready = await resolveSavedKeys(
    sources({ keys: [{ attorney_id: A1, jurisdiction_id: J1 }] }).value,
  );
  assert.equal(ready.status, "ready");
  assert.ok(ready.keys.has(savedKeyOf(A1, J1)));
  assert.ok(!ready.keys.has(savedKeyOf(A2, J1)));
  assert.equal(
    (await resolveSavedKeys(sources({ keys: [{ attorney_id: A1 }] }).value))
      .status,
    "unavailable",
  );
  assert.equal(
    (await resolveSavedKeys(sources({ kind: "other" }).value)).status,
    "denied",
  );
});

test("SA-4. the table is private and each function is granted to authenticated alone", () => {
  assert.match(
    migration,
    /alter table public\.client_saved_attorneys enable row level security;/,
  );
  assert.match(
    migration,
    /revoke all on table public\.client_saved_attorneys from public, anon, authenticated, service_role;/,
  );
  assert.doesNotMatch(migration, /grant (?:select|insert|update|delete|all)/i);
  for (const signature of [
    "client_set_saved_attorney\\(uuid, uuid, boolean\\)",
    "client_saved_attorneys\\(\\)",
    "client_saved_attorney_keys\\(\\)",
  ]) {
    assert.match(
      migration,
      new RegExp(
        `revoke all on function public\\.${signature}\\s+from public, anon, authenticated, service_role;`,
      ),
      signature,
    );
    assert.match(
      migration,
      new RegExp(
        `grant execute on function public\\.${signature} to authenticated;`,
      ),
      signature,
    );
  }
  // Every function is a security definer with a pinned search path and
  // derives the caller from the session (no identity argument).
  assert.equal(migration.match(/security definer/g).length, 3);
  assert.equal(
    migration.match(/set search_path = pg_catalog, pg_temp/g).length,
    3,
  );
  assert.match(
    migration,
    /discovery_attorney_listable\(p_attorney_id, p_jurisdiction_id\)/,
  );
  assert.match(migration, /v_held >= 50/);
  assert.match(migration, /auth\.uid\(\)/);
});

test("SA-5. the surfaces are wired as designed", () => {
  const nav = read("src/presentation/client-account.tsx");
  assert.match(
    nav,
    /\{ area: "saved", href: "\/client\/saved", label: "Saved attorneys" \}/,
  );
  assert.doesNotMatch(nav, /no saved-attorney record exists/);
  const card = read("src/presentation/attorney-card.tsx");
  assert.match(card, /interactive \? bookmark : null/);
  assert.match(
    read("app/(public)/find-an-attorney/page.tsx"),
    /bookmark=\{bookmarks\(/,
  );
  assert.match(
    read("app/(public)/attorneys/[attorney]/page.tsx"),
    /bookmarks\("profile"/,
  );
  assert.match(
    read("app/@modal/(.)attorneys/[attorney]/page.tsx"),
    /bookmarks\("profile"/,
  );
  const button = read("app/client/saved/save-button.tsx");
  assert.match(button, /aria-pressed=\{optimistic\}/);
  assert.doesNotMatch(button, /proposed/i);
  const page = read("app/client/saved/page.tsx");
  assert.match(page, /No saved attorneys yet/);
  assert.match(page, /Find an attorney/);
  assert.doesNotMatch(page, /Proposed feature|pending decision|demo session/i);
});

test("SA-6. every migration has its own version, and Saved attorneys keeps its own after the timing migrations", async () => {
  const { readdirSync } = await import("node:fs");
  const names = readdirSync(
    new URL("../../../supabase/migrations/", import.meta.url),
  ).filter((name) => name.endsWith(".sql"));
  const versions = names.map((name) => name.split("_")[0]);
  assert.ok(versions.every((version) => /^\d{14}$/.test(version)));
  assert.equal(new Set(versions).size, versions.length);
  // 20261227010000 to 20261227030000 belong to the consultation timing
  // migrations (PS-A7), which are pinned by name and never renamed; Saved
  // attorneys follows them.
  assert.ok(
    names.some((name) => name === "20261228010000_dev_001_saved_attorneys.sql"),
  );
  assert.ok(
    !names.some(
      (name) => name.startsWith("20261227") && name.includes("saved"),
    ),
  );
});
