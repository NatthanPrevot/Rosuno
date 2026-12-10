// DEV-001: the attorney application's identity step (configuration-driven,
// private documents, staff package and decisions).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  readIdentityState,
  resolveIdentityStep,
  resubmitIdentityItem,
  saveIdentityItem,
  uploadIdentityDocument,
} from "../src/application/attorney-identity.ts";
import {
  decideIdentityItem,
  identityTypesText,
  parseIdentityTypes,
  readStaffIdentityItems,
  saveIdentityConfig,
} from "../src/application/staff-identity.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ID = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const RES = "33333333-3333-4333-8333-333333333333";

const SUBJECT = "44444444-4444-4444-8444-444444444444";
const base = (port, extra = {}) => ({
  session: { currentSubject: async () => SUBJECT },
  account: {
    currentAccount: async () => ({
      kind: "user",
      id: SUBJECT,
      emailConfirmedAt: "2026-01-01T00:00:00Z",
    }),
  },
  port: async () => port,
  ...extra,
});
const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.append(key, value);
  }
  return data;
};
const answer = (outcome, value = null) => ({ kind: "answer", outcome, value });

test("IDV-1. the types text parses one type per line, '(front and back)' asks for both sides, and a bad list is refused whole", () => {
  assert.deepEqual(
    parseIdentityTypes("Passport\nDriving licence (front and back)\n\n"),
    [
      { code: "passport", label: "Passport", back_required: false },
      {
        code: "driving_licence",
        label: "Driving licence",
        back_required: true,
      },
    ],
  );
  assert.deepEqual(parseIdentityTypes(""), []);
  for (const bad of [
    "Passport\nPassport",
    "12345",
    "x".repeat(61),
    Array.from({ length: 13 }, (_, i) => `Type ${"abcdefghijklm"[i]}`).join(
      "\n",
    ),
  ]) {
    assert.equal(parseIdentityTypes(bad), "invalid", bad);
  }
  assert.equal(
    identityTypesText({
      required: true,
      dateOfBirthRequired: false,
      idTypes: [
        { code: "passport", label: "Passport", backRequired: false },
        { code: "licence", label: "Licence", backRequired: true },
      ],
    }),
    "Passport\nLicence (front and back)",
  );
});

test("IDV-2. the applicant's state is read strictly: a malformed entry reads as nothing", () => {
  const good = [
    {
      jurisdiction_id: ID,
      jurisdiction_name: "Synthetic State",
      date_of_birth_required: true,
      id_types: [{ code: "passport", label: "Passport", back_required: false }],
      item: {
        id: ITEM,
        id_type: "passport",
        date_of_birth: "1990-01-02",
        state: "information_requested",
        staff_note: "The photo is cut off.",
        documents: [{ resource_id: RES, side: "front" }],
      },
    },
  ];
  const read1 = readIdentityState(good);
  assert.equal(read1.length, 1);
  assert.equal(read1[0].item.state, "information_requested");
  assert.equal(read1[0].item.documents[0].side, "front");
  assert.deepEqual(readIdentityState([]), []);
  for (const bad of [
    null,
    {},
    [{ ...good[0], jurisdiction_id: "x" }],
    [{ ...good[0], id_types: "passport" }],
    [{ ...good[0], item: { ...good[0].item, state: "weird" } }],
    [
      {
        ...good[0],
        item: {
          ...good[0].item,
          documents: [{ resource_id: RES, side: "top" }],
        },
      },
    ],
  ]) {
    assert.equal(readIdentityState(bad), null);
  }
});

test("IDV-3. the step resolves from the database's own answer and refuses a signed-out caller", async () => {
  const ok = await resolveIdentityStep(base({ state: async () => [] }));
  assert.deepEqual(ok.entries, []);
  const out = await resolveIdentityStep({
    ...base({ state: async () => [] }),
    session: { currentSubject: async () => null },
  });
  assert.equal(out.status, "sign-in-required");
  const broken = await resolveIdentityStep(
    base({
      state: async () => {
        throw new Error("x");
      },
    }),
  );
  assert.equal(broken.status, "unavailable");
});

test("IDV-4. saving maps each database outcome to a fixed state, and a missing type or malformed date never reaches the database", async () => {
  const calls = [];
  const port = {
    save: async (...args) => {
      calls.push(args);
      return answer("applied", ITEM);
    },
  };
  const sources = base(port);
  assert.deepEqual(
    await saveIdentityItem(
      sources,
      form({ jurisdiction: ID, id_type: "passport", date_of_birth: "" }),
    ),
    { status: "outcome", result: "saved" },
  );
  assert.deepEqual(calls, [[ID, "passport", null]]);
  for (const data of [
    form({ jurisdiction: ID, id_type: "" }),
    form({ jurisdiction: ID, id_type: "passport", date_of_birth: "1/2/90" }),
  ]) {
    const state = await saveIdentityItem(sources, data);
    assert.equal(state.status, "invalid");
  }
  assert.equal(calls.length, 1);
  for (const [outcome, expected] of [
    ["locked", { status: "outcome", result: "locked" }],
    ["denied", { status: "denied" }],
  ]) {
    assert.deepEqual(
      await saveIdentityItem(
        base({ save: async () => answer(outcome) }),
        form({ jurisdiction: ID, id_type: "passport" }),
      ),
      expected,
    );
  }
});

test("IDV-5. an upload checks the file's own bytes (PDF, PNG, JPEG, at most 1 MB) before anything is stored, and stores through the private path only", async () => {
  const stored = [];
  const port = {
    begin: async () => answer("created", RES),
  };
  const sources = base(port, {
    resources: async () => ({
      finalizeUpload: async () => answer("available"),
      abandonUpload: async () => answer("abandoned"),
      authorizeAccess: async () => answer("refused"),
    }),
    storage: async () => ({
      store: async (id, bytes, type) => {
        stored.push([id, bytes.length, type]);
        return true;
      },
      sign: async () => null,
    }),
    digest: async () => `sha256:${"a".repeat(64)}`,
  });
  const pdf = new File(
    [new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1])],
    "a.pdf",
  );
  const text = new File(["hello"], "a.txt");
  const big = new File([new Uint8Array(1_100_000)], "b.pdf");
  const bad = await uploadIdentityDocument(
    sources,
    form({ item: ITEM, side: "front", document: text }),
  );
  assert.equal(bad.status, "invalid");
  assert.equal(
    (
      await uploadIdentityDocument(
        sources,
        form({ item: ITEM, side: "front", document: big }),
      )
    ).status,
    "invalid",
  );
  assert.equal(
    (
      await uploadIdentityDocument(
        sources,
        form({ item: ITEM, side: "top", document: pdf }),
      )
    ).status,
    "unavailable",
  );
  assert.equal(stored.length, 0);
  const done = await uploadIdentityDocument(
    sources,
    form({ item: ITEM, side: "front", document: pdf }),
  );
  assert.equal(done.status, "outcome", JSON.stringify(done));
  assert.equal(stored.length, 1);
  assert.equal(stored[0][2], "application/pdf");
});

test("IDV-6. a correction is sent only for a well-formed item and its outcome is fixed", async () => {
  assert.deepEqual(
    await resubmitIdentityItem(
      base({ resubmit: async () => answer("applied") }),
      form({ item: ITEM }),
    ),
    { status: "outcome", result: "sent" },
  );
  assert.equal(
    (await resubmitIdentityItem(base({}), form({ item: "x" }))).status,
    "unavailable",
  );
});

test("IDV-7. staff cannot turn the check on without a type, and the setting's lines become the database's argument", async () => {
  const calls = [];
  const sources = base({
    setConfig: async (...args) => {
      calls.push(args);
      return answer("applied");
    },
  });
  const empty = await saveIdentityConfig(
    sources,
    form({ jurisdiction: ID, required: "on", types: "" }),
  );
  assert.equal(empty.status, "invalid");
  assert.equal(calls.length, 0);
  const saved = await saveIdentityConfig(
    sources,
    form({
      jurisdiction: ID,
      required: "on",
      date_of_birth_required: "on",
      types: "Passport\nNational ID (front and back)",
    }),
  );
  assert.deepEqual(saved, { status: "done", result: "saved" });
  assert.deepEqual(calls[0], [
    ID,
    true,
    true,
    [
      { code: "passport", label: "Passport", back_required: false },
      { code: "national_id", label: "National ID", back_required: true },
    ],
  ]);
  const off = await saveIdentityConfig(
    sources,
    form({ jurisdiction: ID, types: "" }),
  );
  assert.deepEqual(off, { status: "done", result: "saved" });
  assert.deepEqual(calls[1], [ID, false, false, []]);
});

test("IDV-8. a correction request needs a note, accepting sends none, and the staff package is read strictly", async () => {
  const calls = [];
  const sources = base({
    decide: async (...args) => {
      calls.push(args);
      return answer("applied");
    },
  });
  assert.equal(
    (
      await decideIdentityItem(
        sources,
        form({ item: ITEM, decision: "information_requested", note: " " }),
      )
    ).status,
    "invalid",
  );
  assert.equal(calls.length, 0);
  await decideIdentityItem(
    sources,
    form({ item: ITEM, decision: "accepted", note: "ignored" }),
  );
  assert.deepEqual(calls[0], [ITEM, "accepted", null]);
  await decideIdentityItem(
    sources,
    form({ item: ITEM, decision: "information_requested", note: " Cut off " }),
  );
  assert.deepEqual(calls[1], [ITEM, "information_requested", "Cut off"]);
  assert.equal(
    (await decideIdentityItem(sources, form({ item: ITEM, decision: "x" })))
      .status,
    "unavailable",
  );
  assert.equal(readStaffIdentityItems([{ id: "x" }]), null);
  assert.equal(readStaffIdentityItems([]).length, 0);
});

test("IDV-9. the migration keeps the check off until configured, seeds nothing, and every function is revoked from every API role and granted to authenticated only where it is a caller's own", () => {
  const sql = read(
    "../../supabase/migrations/20261231010000_dev_001_application_identity.sql",
  );
  // The one insert into the configuration is the staff function's own
  // upsert of the named jurisdiction's setting; nothing is seeded.
  assert.equal(
    sql.match(/insert into public\.identity_requirements/gi)?.length,
    1,
  );
  assert.match(sql, /values \(p_jurisdiction, p_required, /);
  assert.match(
    sql,
    /alter table public\.identity_requirements enable row level security/i,
  );
  assert.match(
    sql,
    /alter table public\.attorney_identity_items enable row level security/i,
  );
  assert.match(
    sql,
    /alter table public\.attorney_identity_item_documents enable row level security/i,
  );
  for (const name of [
    "staff_identity_requirements",
    "staff_set_identity_requirements",
    "attorney_identity_state",
    "attorney_save_identity_item",
    "resource_begin_identity_document",
    "attorney_resubmit_identity_item",
    "staff_identity_package",
    "staff_decide_identity_item",
  ]) {
    assert.match(
      sql,
      new RegExp(`revoke all on function public\\.${name}\\(`),
      name,
    );
    assert.match(
      sql,
      new RegExp(
        `grant execute on function public\\.${name}\\([^)]*\\) to authenticated`,
      ),
      name,
    );
  }
  assert.doesNotMatch(sql, /grant [^;]* to (anon|public)\b/i);
});
