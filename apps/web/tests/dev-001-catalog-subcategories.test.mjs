// DEV-001 pass 6: the practice-area catalog manages each area's subcategories
// through pass 5's audited functions (staff_create_practice_area_subcategory,
// staff_change_practice_area_subcategory), behind the same global
// jurisdiction-configuration grant as the catalog. Every staff member, area
// and subcategory is synthetic test data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  changePracticeAreaSubcategory,
  CHANGE_SUBCATEGORY_OUTCOMES,
  createPracticeAreaSubcategory,
  CREATE_SUBCATEGORY_OUTCOMES,
  resolveCatalog,
} from "../src/application/staff-configuration.ts";
import { outcomeMessage } from "../src/presentation/staff-configuration-labels.ts";
import {
  addJurisdiction,
  addPracticeArea,
  addStaff,
  addSubcategory,
  answer,
  configurationSources,
  createWorld,
  form,
  grant,
  stamp,
} from "./configuration-fixtures.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function setup() {
  const world = createWorld();
  const a = addJurisdiction(world, 1, "SYN_A");
  const admin = addStaff(world, 10, { name: "Synthetic Admin" });
  grant(world, admin.userId, "manage_jurisdiction_configuration");
  const scoped = addStaff(world, 11, { name: "Synthetic Scoped" });
  grant(world, scoped.userId, "manage_jurisdiction_configuration", {
    jurisdiction_id: a,
  });
  const area = addPracticeArea(world, 1);
  const other = addPracticeArea(world, 2);
  return { world, a, admin, scoped, area, other };
}

const sourcesOf = (s, who) => configurationSources(s.world, who.authId);

test("CS-1. the catalog lists each area's subcategories, on or off, by code; an unreadable list leaves the catalog readable", async () => {
  const s = setup();
  const off = addSubcategory(s.world, s.area, 2, {
    code: "b_sub",
    active: false,
    approval_required: true,
  });
  const on = addSubcategory(s.world, s.area, 1, { code: "a_sub" });
  const view = await resolveCatalog(sourcesOf(s, s.admin));
  assert.equal(view.status, "ready");
  assert.deepEqual(
    view.subcategories[s.area].map((c) => [
      c.code,
      c.active,
      c.approvalRequired,
    ]),
    [
      ["a_sub", true, false],
      ["b_sub", false, true],
    ],
  );
  assert.equal(view.subcategories[s.area][0].id, on.id);
  assert.equal(view.subcategories[s.area][1].updatedAt, off.updated_at);
  assert.deepEqual(view.subcategories[s.other], []);
  assert.ok(
    s.world.calls.includes("reads.practiceAreaSubcategories:2"),
    s.world.calls.join(" "),
  );
  s.world.failures.add("reads.practiceAreaSubcategories");
  const degraded = await resolveCatalog(sourcesOf(s, s.admin));
  assert.equal(degraded.status, "ready");
  assert.equal(degraded.areas.length, 2);
  assert.equal(degraded.subcategories, null);
});

test("CS-2. a row of another area or an unexpected column makes the subcategories unavailable, never partly shown", async () => {
  const s = setup();
  addSubcategory(s.world, s.area, 1);
  const base = sourcesOf(s, s.admin);
  const withRows = (rows) => ({
    ...base,
    reads: async () => ({
      ...(await base.reads()),
      practiceAreaSubcategories: async () => ({ kind: "rows", rows }),
    }),
  });
  const good = {
    id: "00000000-0000-4000-8000-000000000999",
    practice_area_id: s.area,
    code: "synthetic_sub",
    name: "Synthetic",
    active: true,
    approval_required: false,
    updated_at: stamp(s.world.now),
  };
  assert.equal(
    (await resolveCatalog(withRows([good]))).subcategories[s.area].length,
    1,
  );
  for (const rows of [
    [{ ...good, practice_area_id: "00000000-0000-4000-8000-000000000998" }],
    [{ ...good, extra: 1 }],
    [{ ...good, active: "yes" }],
    [good, good],
  ]) {
    const view = await resolveCatalog(withRows(rows));
    assert.equal(view.status, "ready");
    assert.equal(view.subcategories, null, JSON.stringify(rows));
  }
});

test("CS-3. creating a subcategory checks its fields, needs the global grant, and sends exactly the checked values", async () => {
  const s = setup();
  const state = await createPracticeAreaSubcategory(
    sourcesOf(s, s.admin),
    form({
      practice_area: s.area,
      code: "synthetic_sub",
      name: "Synthetic subcategory",
      approval_required: "true",
    }),
  );
  assert.equal(state.status, "recorded");
  assert.deepEqual(s.world.writes.at(-1), {
    name: "createPracticeAreaSubcategory",
    args: [s.area, "synthetic_sub", "Synthetic subcategory", true],
  });
  await createPracticeAreaSubcategory(
    sourcesOf(s, s.admin),
    form({ practice_area: s.area, code: "plain_sub", name: "Plain" }),
  );
  assert.deepEqual(s.world.writes.at(-1).args, [
    s.area,
    "plain_sub",
    "Plain",
    false,
  ]);
  const writes = s.world.writes.length;
  const invalid = await createPracticeAreaSubcategory(
    sourcesOf(s, s.admin),
    form({ practice_area: s.area, code: "Bad Code", name: "" }),
  );
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(Object.keys(invalid.fieldErrors).sort(), ["code", "name"]);
  for (const fields of [
    { practice_area: "not-an-id", code: "synthetic_sub", name: "S" },
    {
      practice_area: s.area,
      code: "synthetic_sub",
      name: "S",
      approval_required: "yes",
    },
    {
      practice_area: [s.area, s.area],
      code: "synthetic_sub",
      name: "S",
    },
  ]) {
    assert.equal(
      (await createPracticeAreaSubcategory(sourcesOf(s, s.admin), form(fields)))
        .status,
      "unavailable",
      JSON.stringify(fields),
    );
  }
  // A jurisdiction-scoped grant is not the catalog's global grant.
  const denied = await createPracticeAreaSubcategory(
    sourcesOf(s, s.scoped),
    form({ practice_area: s.area, code: "synthetic_sub", name: "S" }),
  );
  assert.equal(denied.status, "denied");
  assert.equal(s.world.writes.length, writes);
  // The database's conflict (a code already used in the area) is reported.
  s.world.answers.set("createPracticeAreaSubcategory", answer("conflict"));
  const conflict = await createPracticeAreaSubcategory(
    sourcesOf(s, s.admin),
    form({ practice_area: s.area, code: "synthetic_sub", name: "S" }),
  );
  assert.deepEqual(conflict, { status: "refused", reason: "conflict" });
  assert.notEqual(outcomeMessage(conflict), null);
});

test("CS-4. a change sends the version the page showed with both values; outcomes are read strictly", async () => {
  const s = setup();
  const sub = addSubcategory(s.world, s.area, 1);
  const fields = {
    subcategory: sub.id,
    expected_updated_at: sub.updated_at,
    active: "false",
    approval_required: "true",
  };
  assert.equal(
    (await changePracticeAreaSubcategory(sourcesOf(s, s.admin), form(fields)))
      .status,
    "recorded",
  );
  assert.deepEqual(s.world.writes.at(-1), {
    name: "changePracticeAreaSubcategory",
    args: [sub.id, sub.updated_at, false, true],
  });
  const writes = s.world.writes.length;
  for (const broken of [
    { ...fields, subcategory: "x" },
    { ...fields, expected_updated_at: "yesterday" },
    { ...fields, active: "on" },
    { ...fields, approval_required: "" },
    { ...fields, active: ["true", "false"] },
  ]) {
    assert.equal(
      (await changePracticeAreaSubcategory(sourcesOf(s, s.admin), form(broken)))
        .status,
      "unavailable",
      JSON.stringify(broken),
    );
  }
  assert.equal(
    (await changePracticeAreaSubcategory(sourcesOf(s, s.scoped), form(fields)))
      .status,
    "denied",
  );
  assert.equal(s.world.writes.length, writes);
  for (const [outcome, status] of [
    ["unchanged", "unchanged"],
    ["conflict", "refused"],
    ["not_found", "refused"],
    ["denied", "denied"],
    ["created", "unconfirmed"],
  ]) {
    s.world.answers.set("changePracticeAreaSubcategory", answer(outcome));
    assert.equal(
      (await changePracticeAreaSubcategory(sourcesOf(s, s.admin), form(fields)))
        .status,
      status,
      outcome,
    );
  }
  assert.deepEqual(CREATE_SUBCATEGORY_OUTCOMES, [
    "created",
    "invalid",
    "denied",
    "conflict",
  ]);
  assert.deepEqual(CHANGE_SUBCATEGORY_OUTCOMES, [
    "applied",
    "unchanged",
    "invalid",
    "denied",
    "not_found",
    "conflict",
  ]);
});

test("CS-5. the catalog page and its forms post only the named fields to the two subcategory actions, with no inline style", () => {
  const forms = codeOf(read("app/staff/catalog/forms.tsx"));
  assert.match(forms, /^"use client";/);
  // DEV-001 release 4 (pass 15a): the new area's name and code come from
  // the shared name-and-code fields (posting "name" and "code" by default),
  // and each subcategory token is posted as its own existing creation with
  // exactly the area, its code, its name and, when ticked, approval_required.
  assert.deepEqual(
    [...forms.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]),
    [
      "practice_area",
      "active",
      "subcategory",
      "expected_updated_at",
      "active",
      "approval_required",
      // DEV-001 pass 7: the home page text form (PASS6-SPEC §1.3) posts the
      // area, the version the page showed and the summary, plus the four
      // example fields (checked in dev-001-practice-area-presentations).
      "practice_area",
      "expected_updated_at",
      "summary",
    ],
  );
  assert.deepEqual(
    [...forms.matchAll(/data\.set\("([^"]+)"/g)].map((m) => m[1]),
    ["practice_area", "code", "name", "approval_required"],
  );
  assert.match(
    forms,
    /const answer = await createPracticeAreaSubcategoryAction\(\n\s+INITIAL_CONFIGURATION_STATE,\n\s+data,\n\s+\);/,
  );
  const fields = codeOf(read("src/presentation/code-name-fields.tsx"));
  assert.match(fields, /nameField = "name",\n\s+codeField = "code",/);
  assert.match(forms, /createPracticeAreaSubcategoryAction/);
  assert.match(forms, /changePracticeAreaSubcategoryAction/);
  const page = codeOf(read("app/staff/catalog/page.tsx"));
  // DEV-001 release 6 (pass 18c) re-pin: the area's record moved from the
  // panel beside the catalog (marketplace.tsx) to the area's own page
  // (catalogs.tsx), with the same forms and states // DEV-001
  const marketplace = codeOf(read("app/staff/catalogs.tsx"));
  for (const source of [forms, page, marketplace]) {
    assert.doesNotMatch(
      source.replace(/style="(?:datetime|day-time|date)"/g, ""),
      /\bstyle=|dangerouslySetInnerHTML/,
    );
  }
  assert.match(marketplace, /<SubcategoryChangeForm[\s\S]*change="active"/);
  assert.match(marketplace, /<SubcategoryChangeForm[\s\S]*change="approval"/);
  assert.match(marketplace, /Specializations could not be shown right now\./);
});
