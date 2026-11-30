// DEV-001 release 4 (pass 15b): the intake question builder's model (pure;
// fixture-only). The builder edits a copy of the published format-1
// definition and publishes the canonical definition through the existing
// staff publication; every wording here is synthetic test data or the
// definition adopted with P5-001 (read from its Packet, never written into
// the application).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  addableKinds,
  addedQuestions,
  canonicalOf,
  changedFrom,
  draftOf,
  draftProblems,
  identifierOf,
  moveQuestion,
  nextVersionKey,
} from "../src/application/intake-builder.ts";
import { parseDefinition } from "../src/application/intake-question-set.ts";

const appRoot = new URL("../", import.meta.url);
const repoRoot = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");

// The exact definition adopted with P5-001 (section 4), read from the
// Packet so no wording is copied into a test or the application.
function adoptedDefinition() {
  const packet = readFileSync(
    new URL("docs/work-items/P5-001/PACKET.md", repoRoot),
    "utf8",
  );
  const block = /\*\*Exact definition:\*\*\n\n```json\n(.*)\n```/.exec(packet);
  return JSON.parse(block[1]);
}

test("IB-1. the builder's canonical output of a published definition is exactly that definition, and the format reader accepts it", () => {
  const adopted = adoptedDefinition();
  assert.ok(parseDefinition(adopted) !== null);
  const draft = draftOf(adopted);
  assert.deepEqual(canonicalOf(draft), adopted);
  assert.ok(parseDefinition(canonicalOf(draft)) !== null);
  assert.deepEqual(draftProblems(draft, {}), []);
  assert.equal(changedFrom(draftOf(adopted), draft), false);
  // A reorder is a change, and its output is still format 1.
  const moved = moveQuestion(draft, 3, -1);
  assert.deepEqual(
    moved.questions.map((q) => q.id),
    ["practice_area", "jurisdictions", "assistance_type", "court_case"],
  );
  assert.equal(changedFrom(draftOf(adopted), moved), true);
  assert.ok(parseDefinition(canonicalOf(moved)) !== null);
  assert.deepEqual(addedQuestions(draftOf(adopted), moved), []);
  // Moving past either end changes nothing.
  assert.equal(moveQuestion(draft, 0, -1), draft);
  assert.equal(moveQuestion(draft, 3, 1), draft);
  // An empty help is left out; a choice keeps its identifier.
  const edited = JSON.parse(JSON.stringify(draft));
  edited.questions[1].help = "";
  edited.questions[2].choices[0].label = "Synthetic yes";
  const out = canonicalOf(edited);
  assert.equal("help" in out.questions[1], false);
  assert.deepEqual(out.questions[2].choices[0], {
    id: "yes",
    label: "Synthetic yes",
  });
});

test("IB-2. a new question starts with nothing filled in and is not publishable until its words, its required choice and (for one choice) two choices are entered", () => {
  const draft = draftOf(adoptedDefinition());
  // One practice-area and one jurisdictions question at most.
  assert.deepEqual(addableKinds(draft), ["single_choice"]);
  draft.questions.push({
    id: "",
    kind: "single_choice",
    prompt: "",
    required: null,
    fresh: true,
    choices: [],
  });
  const problems = draftProblems(draft, {}).map(
    (p) => `${p.where}: ${p.message}`,
  );
  assert.deepEqual(problems, [
    "Question 5: choose whether an answer is required",
    "Question 5: needs its identifier (made from the question's words)",
    "Question 5: the question: enter the words",
    "Question 5: needs 2 to 20 choices",
  ]);
  draft.questions[4] = {
    ...draft.questions[4],
    prompt: "Synthetic question",
    id: identifierOf("Synthetic question", []),
    required: true,
    choices: [
      {
        id: identifierOf("Synthetic A", []),
        label: "Synthetic A",
        fresh: true,
      },
      {
        id: identifierOf("Synthetic B", []),
        label: "Synthetic B",
        fresh: true,
      },
    ],
  };
  assert.deepEqual(draftProblems(draft, {}), []);
  const out = canonicalOf(draft);
  assert.ok(parseDefinition(out) !== null);
  // Builder-only markers never reach the definition.
  assert.equal(JSON.stringify(out).includes("fresh"), false);
  assert.deepEqual(
    addedQuestions(draftOf(adoptedDefinition()), draft).map((q) => q.id),
    ["synthetic_question"],
  );
  // An identifier published before with another kind is refused here too.
  assert.deepEqual(
    draftProblems(draft, { synthetic_question: "jurisdictions" }).map(
      (p) => p.message,
    ),
    [
      "its identifier was published before with another kind; type different words",
    ],
  );
  // With nothing published, the builder starts empty: no question, no
  // wording, no limit.
  const empty = draftOf(null);
  assert.deepEqual(empty.questions, []);
  assert.equal(empty.description.prompt, "");
  assert.equal(empty.description.required, null);
  assert.equal(empty.limits.description_max_characters, null);
  assert.ok(draftProblems(empty, {}).length > 0);
});

test("IB-3. identifiers are made from words in the format's shape and never reuse a taken one; the version key follows the current one", () => {
  assert.equal(
    identifierOf("Is there a court case?", []),
    "is_there_a_court_case",
  );
  assert.equal(
    identifierOf("Is there a court case?", ["is_there_a_court_case"]),
    "is_there_a_court_case_2",
  );
  assert.equal(identifierOf("2nd opinion", []), "q_2nd_opinion");
  assert.equal(identifierOf("Débit & crédit", []), "debit_and_credit");
  assert.equal(identifierOf("", []), "");
  assert.equal(identifierOf("!!!", []), "");
  assert.match(identifierOf("x".repeat(80), []), /^[a-z][a-z0-9_]{1,39}$/);
  assert.equal(
    nextVersionKey("intake-questions-v1", []),
    "intake-questions-v2",
  );
  assert.equal(
    nextVersionKey("intake-questions-v1", ["intake-questions-v2"]),
    "intake-questions-v3",
  );
  assert.equal(nextVersionKey("synthetic", []), "synthetic-v2");
  assert.equal(nextVersionKey(null, []), "intake-questions-v1");
  assert.match(nextVersionKey("a".repeat(64), []), /^[a-z][a-z0-9-]{2,63}$/);
});

test("IB-4. the builder holds no question wording, choice or limit of its own, and its preview is drawn by the client's own question renderer", () => {
  const model = read("src/application/intake-builder.ts");
  const adopted = adoptedDefinition();
  for (const q of adopted.questions) {
    assert.equal(model.includes(q.prompt), false, q.prompt);
    for (const c of q.choices ?? []) {
      assert.equal(model.includes(`"${c.label}"`), false, c.label);
    }
  }
  const forms = read("app/staff/intake-configuration/forms.tsx");
  for (const q of adopted.questions) {
    assert.equal(forms.includes(q.prompt), false, q.prompt);
  }
  assert.equal(forms.includes('"Not sure"'), false);
  assert.match(
    forms,
    /import \{ IntakeQuestionField \} from "\.\.\/\.\.\/\.\.\/src\/presentation\/intake-question-field\.tsx";/,
  );
  const client = read("app/client/intakes/[intake]/forms.tsx");
  assert.match(
    client,
    /import \{ IntakeQuestionField \} from "\.\.\/\.\.\/\.\.\/\.\.\/src\/presentation\/intake-question-field\.tsx";/,
  );
  assert.ok(client.includes("<IntakeQuestionField"));
  assert.doesNotMatch(client, /function QuestionField\(/);
});
