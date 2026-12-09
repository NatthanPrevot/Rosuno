// DEV-001: the voice memo is recorded in the booking review itself (Talk Now
// and scheduled share the one review), kept with the legal matter, and the
// review refreshes when one is saved.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("VM-1. the review records, plays and refreshes the memo of the chosen legal matter", () => {
  const page = read("app/client/requests/new/page.tsx");
  assert.match(
    page,
    /<RequestVoiceMemo\s+intakeId=\{matter === null \? null : matter\.intakeId\}/,
  );
  assert.match(page, /resolveVoiceMemo\(VOICE_MEMO_SOURCES, intakeId\)/);
  assert.match(page, /surface="request"/);
  assert.doesNotMatch(page, /where you\s+can record one/);
  const recorder = read("app/client/intakes/[intake]/forms.tsx");
  assert.match(recorder, /formData\.set\("surface", surface\)/);
  const action = read("app/client/actions.ts");
  assert.match(
    action,
    /formData\.get\("surface"\) === "request"[\s\S]*revalidatePath\("\/client\/requests\/new"\)/,
  );
});
