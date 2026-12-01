// The intake question builder's model (DEV-001 release 4, pass 15b; UX plan
// package 9; HOSTED-UX-AUDIT 4.5 item 4; P5-001 sections 3.6, 4 and 5).
//
// Pure and dependency-free apart from the format-1 reader. The builder edits
// a copy of the current published definition as the database stores it
// (format 1: questions, description, limits) and publishes the canonical
// definition through the existing staff publication (its server action, its
// format-1 check and the database's own validation are unchanged). This
// module holds no question wording, choice or limit: identifiers are made
// from the words staff type, a new version key follows the current one, and
// the problems below repeat the format's own rules in words. The "not
// sure" answer and every other label is staff's own entry.
//
// P5-001 section 4: a new substantive question, or any question about other
// parties, needs the owner's authorization before it is published; routine
// updates within the supported kinds and ceilings still need owner approval,
// capability control and audit (section 5). addedQuestions names what a
// draft adds so the page can say so before publishing; it decides nothing.

import { parseDefinition } from "./intake-question-set.ts";

export type SupportedKind = "practice_area" | "jurisdictions" | "single_choice";

export const SUPPORTED_KINDS: readonly SupportedKind[] = Object.freeze([
  "practice_area",
  "jurisdictions",
  "single_choice",
]);

// The format-1 ceilings (P5-001 section 3.6; fixed technical bounds).
export const FORMAT_LIMITS = Object.freeze({
  questions: 20,
  choicesMin: 2,
  choicesMax: 20,
  promptMax: 200,
  helpMax: 500,
  labelMax: 80,
  descriptionCharacters: { min: 1, max: 20000 },
  answersBytes: { min: 256, max: 16384 },
  rateMax: { min: 1, max: 10000 },
  rateWindowSeconds: { min: 60, max: 604800 },
});

const ID = /^[a-z][a-z0-9_]{1,39}$/;
const VERSION_KEY = /^[a-z][a-z0-9-]{2,63}$/;

// "fresh": added in this draft, so its identifier follows its words (a
// published identifier never changes). "required" is null until chosen.
export type DraftChoice = { id: string; label: string; fresh?: boolean };
export type DraftQuestion = {
  id: string;
  kind: string;
  prompt: string;
  help?: string;
  required: boolean | null;
  not_sure_label?: string;
  choices?: DraftChoice[];
  fresh?: boolean;
};
export type DraftDefinition = {
  format: number;
  questions: DraftQuestion[];
  description: { prompt: string; help?: string; required: boolean | null };
  limits: {
    description_max_characters: number | null;
    structured_answers_max_bytes: number | null;
    revision_saves_per_client: {
      max: number | null;
      window_seconds: number | null;
    };
    intake_starts_per_client: {
      max: number | null;
      window_seconds: number | null;
    };
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A copy of a published definition to edit, or an empty one (no question,
// no wording, no limit) when nothing is published.
export function draftOf(definition: unknown): DraftDefinition {
  if (isRecord(definition) && parseDefinition(definition) !== null) {
    return JSON.parse(JSON.stringify(definition)) as DraftDefinition;
  }
  return {
    format: 1,
    questions: [],
    description: { prompt: "", required: null },
    limits: {
      description_max_characters: null,
      structured_answers_max_bytes: null,
      revision_saves_per_client: { max: null, window_seconds: null },
      intake_starts_per_client: { max: null, window_seconds: null },
    },
  };
}

// The canonical definition the publication posts: keys in the format's
// order, an empty optional help left out, choices only for single choice
// and the "not sure" label only for the catalog kinds. An unset limit is
// left as null, which the format refuses (so it is never published unset).
export function canonicalOf(draft: DraftDefinition): Record<string, unknown> {
  return {
    format: 1,
    questions: draft.questions.map((q) => {
      const out: Record<string, unknown> = {
        id: q.id,
        kind: q.kind,
        prompt: q.prompt,
      };
      if (q.help !== undefined && q.help !== "") {
        out.help = q.help;
      }
      out.required = q.required;
      if (q.kind === "practice_area" || q.kind === "jurisdictions") {
        out.not_sure_label = q.not_sure_label ?? "";
      }
      if (q.kind === "single_choice") {
        out.choices = (q.choices ?? []).map((c) => ({
          id: c.id,
          label: c.label,
        }));
      }
      return out;
    }),
    description: {
      prompt: draft.description.prompt,
      ...(draft.description.help !== undefined && draft.description.help !== ""
        ? { help: draft.description.help }
        : {}),
      required: draft.description.required,
    },
    limits: {
      description_max_characters: draft.limits.description_max_characters,
      structured_answers_max_bytes: draft.limits.structured_answers_max_bytes,
      revision_saves_per_client: { ...draft.limits.revision_saves_per_client },
      intake_starts_per_client: { ...draft.limits.intake_starts_per_client },
    },
  };
}

// An identifier made from words, in the format's shape, not among the taken
// ones ("" when the words make none yet).
export function identifierOf(words: string, taken: readonly string[]): string {
  let base = words
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase()
    .slice(0, 36)
    .replace(/_+$/g, "");
  if (base === "") {
    return "";
  }
  if (!/^[a-z]/.test(base)) {
    base = `q_${base}`.slice(0, 36);
  }
  if (base.length < 2) {
    base = `${base}_1`;
  }
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) {
    id = `${base}_${n}`;
  }
  return ID.test(id) ? id : "";
}

// The next version key: the current key with its trailing "-v<n>" counted
// up (or "-v2" added), never one already listed.
export function nextVersionKey(
  current: string | null,
  taken: readonly string[],
): string {
  const base =
    current === null
      ? "intake-questions"
      : (/^(.*)-v(\d+)$/.exec(current)?.[1] ?? current);
  let n =
    current === null ? 1 : Number(/-v(\d+)$/.exec(current)?.[1] ?? "1") + 1;
  const stem = base.slice(0, 56);
  let key = `${stem}-v${n}`;
  while (taken.includes(key) || key === current) {
    n += 1;
    key = `${stem}-v${n}`;
  }
  return VERSION_KEY.test(key) ? key : "intake-questions-v1";
}

export function moveQuestion(
  draft: DraftDefinition,
  index: number,
  delta: -1 | 1,
): DraftDefinition {
  const to = index + delta;
  if (
    index < 0 ||
    to < 0 ||
    index >= draft.questions.length ||
    to >= draft.questions.length
  ) {
    return draft;
  }
  const questions = [...draft.questions];
  [questions[index], questions[to]] = [questions[to], questions[index]];
  return { ...draft, questions };
}

// The kinds a new question may have: one practice-area and one
// jurisdictions question at most, single choice otherwise, up to 20.
export function addableKinds(draft: DraftDefinition): readonly SupportedKind[] {
  if (draft.questions.length >= FORMAT_LIMITS.questions) {
    return [];
  }
  return SUPPORTED_KINDS.filter(
    (kind) =>
      kind === "single_choice" || !draft.questions.some((q) => q.kind === kind),
  );
}

export type BuilderProblem = {
  readonly where: string;
  readonly message: string;
};

function codePoints(text: string): number {
  return [...text].length;
}

function textProblem(
  value: string | undefined,
  max: number,
  optional: boolean,
): string | null {
  if (value === undefined || value === "") {
    return optional ? null : "enter the words";
  }
  if (codePoints(value) > max) {
    return `at most ${max} characters`;
  }
  if (/^\s|\s$/.test(value)) {
    return "no space at either end";
  }
  if (/[\u0001-\u001f\u007f]/.test(value)) {
    return "no control characters";
  }
  return null;
}

function wholeProblem(
  value: number | null,
  min: number,
  max: number,
): string | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? null
    : `a whole number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}`;
}

// What keeps a draft from being published, in the format's own rules (the
// server's format-1 check and the database decide again), and the
// identifiers already published with another kind.
export function draftProblems(
  draft: DraftDefinition,
  publishedKinds: Readonly<Record<string, string>>,
): readonly BuilderProblem[] {
  const problems: BuilderProblem[] = [];
  const add = (where: string, message: string | null) => {
    if (message !== null) {
      problems.push({ where, message });
    }
  };
  if (draft.questions.length === 0) {
    add("Questions", "add at least one question");
  }
  if (draft.questions.length > FORMAT_LIMITS.questions) {
    add("Questions", `at most ${FORMAT_LIMITS.questions}`);
  }
  const seen = new Set<string>();
  draft.questions.forEach((q, index) => {
    const where = `Question ${index + 1}`;
    if (typeof q.required !== "boolean") {
      add(where, "choose whether an answer is required");
    }
    if (!ID.test(q.id)) {
      add(where, "needs its identifier (made from the question's words)");
    } else if (seen.has(q.id)) {
      add(where, "its identifier is used twice");
    } else {
      seen.add(q.id);
    }
    if (!(SUPPORTED_KINDS as readonly string[]).includes(q.kind)) {
      add(where, "not a supported kind");
    }
    if (publishedKinds[q.id] !== undefined && publishedKinds[q.id] !== q.kind) {
      add(
        where,
        "its identifier was published before with another kind; type different words",
      );
    }
    const prompt = textProblem(q.prompt, FORMAT_LIMITS.promptMax, false);
    add(where, prompt === null ? null : `the question: ${prompt}`);
    const help = textProblem(q.help, FORMAT_LIMITS.helpMax, true);
    add(where, help === null ? null : `the help: ${help}`);
    if (q.kind === "practice_area" || q.kind === "jurisdictions") {
      const label = textProblem(
        q.not_sure_label,
        FORMAT_LIMITS.labelMax,
        false,
      );
      add(where, label === null ? null : `the "not sure" answer: ${label}`);
    }
    if (q.kind === "single_choice") {
      const choices = q.choices ?? [];
      if (
        choices.length < FORMAT_LIMITS.choicesMin ||
        choices.length > FORMAT_LIMITS.choicesMax
      ) {
        add(
          where,
          `needs ${FORMAT_LIMITS.choicesMin} to ${FORMAT_LIMITS.choicesMax} choices`,
        );
      }
      const ids = new Set<string>();
      choices.forEach((c, n) => {
        const label = textProblem(c.label, FORMAT_LIMITS.labelMax, false);
        add(where, label === null ? null : `choice ${n + 1}: ${label}`);
        if (!ID.test(c.id)) {
          add(
            where,
            `choice ${n + 1} needs its identifier (made from its words)`,
          );
        } else if (ids.has(c.id)) {
          add(where, `choice ${n + 1}: its identifier is used twice`);
        } else {
          ids.add(c.id);
        }
      });
    }
  });
  for (const kind of ["practice_area", "jurisdictions"]) {
    if (draft.questions.filter((q) => q.kind === kind).length > 1) {
      add(
        "Questions",
        `only one ${kind === "practice_area" ? "practice-area" : "jurisdictions"} question`,
      );
    }
  }
  const prompt = textProblem(
    draft.description.prompt,
    FORMAT_LIMITS.promptMax,
    false,
  );
  add("Description", prompt === null ? null : `the prompt: ${prompt}`);
  if (typeof draft.description.required !== "boolean") {
    add("Description", "choose whether an answer is required");
  }
  const help = textProblem(draft.description.help, FORMAT_LIMITS.helpMax, true);
  add("Description", help === null ? null : `the help: ${help}`);
  const l = draft.limits;
  add(
    "Limits",
    wholeProblem(l.description_max_characters, 1, 20000) === null
      ? null
      : `description length: ${wholeProblem(l.description_max_characters, 1, 20000)} characters`,
  );
  add(
    "Limits",
    wholeProblem(l.structured_answers_max_bytes, 256, 16384) === null
      ? null
      : `room for answers: ${wholeProblem(l.structured_answers_max_bytes, 256, 16384)} bytes`,
  );
  for (const [key, words] of [
    ["revision_saves_per_client", "saves"],
    ["intake_starts_per_client", "new legal matters"],
  ] as const) {
    const rate = l[key];
    const max = wholeProblem(rate.max, 1, 10000);
    const window = wholeProblem(rate.window_seconds, 60, 604800);
    add("Limits", max === null ? null : `${words}: ${max}`);
    add(
      "Limits",
      window === null ? null : `${words} period: from 1 minute to 7 days`,
    );
  }
  // The format reader is the last word on the shape.
  if (problems.length === 0 && parseDefinition(canonicalOf(draft)) === null) {
    add(
      "Definition",
      "does not follow the intake question-set format (format 1)",
    );
  }
  return problems;
}

// The questions a draft adds (identifiers not in the current version), and
// whether any kept question changed its kind.
export function addedQuestions(
  current: DraftDefinition | null,
  draft: DraftDefinition,
): readonly DraftQuestion[] {
  const before = new Set((current?.questions ?? []).map((q) => q.id));
  return draft.questions.filter((q) => !before.has(q.id));
}

// Whether the draft differs from the current version at all.
export function changedFrom(
  current: DraftDefinition | null,
  draft: DraftDefinition,
): boolean {
  return (
    current === null ||
    JSON.stringify(canonicalOf(current)) !== JSON.stringify(canonicalOf(draft))
  );
}
