"use client";

// Intake configuration form (MVP-001 S1).
//
// A published question-set version is immutable. The definition is checked
// on the server against the format-1 rules before anything is sent, and the
// database checks it again.
//
// DEV-001 release 4 (pass 15b; UX plan package 9; HOSTED-UX-AUDIT 4.5 item
// 4): the question builder. It starts from a copy of the current published
// version and edits it as a list: each question with its type, its words,
// whether an answer is required and its choices, moved up or down; the
// description block; the limits in plain words within the format's
// ceilings. Beside it, the client's questions as they would read, drawn by
// the very renderer the client's own Intake form uses (IntakeQuestionField),
// inert. A new question may be added only of a supported kind, never with
// any wording filled in, and the panel says plainly that a new substantive
// question, or any question about other parties, needs the owner's
// authorization before it is published (P5-001 section 4). "Publish new
// version" first asks for confirmation that publication follows the intake
// rules (owner approval, capability, audit), then posts exactly the two
// fields the form always posted, the version key (made from the current one,
// editable under Technical details) and the canonical definition, to the
// existing publication action; the server checks the format again and the
// database decides. The JSON is only under Technical details.

import { useMemo, useState, type FormEvent, type ReactNode } from "react";

import type { QuestionView } from "../../../src/application/client-intake.ts";
import {
  addableKinds,
  addedQuestions,
  canonicalOf,
  changedFrom,
  draftOf,
  draftProblems,
  FORMAT_LIMITS,
  identifierOf,
  moveQuestion,
  nextVersionKey,
  type DraftDefinition,
  type DraftQuestion,
  type SupportedKind,
} from "../../../src/application/intake-builder.ts";
import {
  DURATION_SECONDS,
  DURATION_UNITS,
  durationOf,
  wholeFromText,
  type DurationUnit,
} from "../../../src/application/policy-parameter-schemas.ts";
import {
  Alert,
  Button,
  Cluster,
  Dialog,
  DialogActions,
  DialogBody,
  DialogDismissal,
  Stack,
  Text,
  TextAreaField,
} from "../../../src/presentation/design-system.tsx";
import { IntakeQuestionField } from "../../../src/presentation/intake-question-field.tsx";
import { publishQuestionSetAction } from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

const KIND_LABELS: Readonly<Record<SupportedKind, string>> = {
  practice_area: "Practice area",
  jurisdictions: "Jurisdictions",
  single_choice: "One choice",
};

const KIND_HINTS: Readonly<Record<SupportedKind, string>> = {
  practice_area:
    "The client picks one active practice area from the catalog, or the “not sure” answer.",
  jurisdictions:
    "The client picks one or more jurisdictions, or the “not sure” answer.",
  single_choice: "The client picks one of the choices you write.",
};

export const OWNER_AUTHORIZATION_NOTICE =
  "A new substantive question, or any question about other parties, needs the owner's authorization before it is published (intake rules).";

export const PUBLICATION_RULES =
  "Publication follows the intake rules: the owner approves the version, it is published only with the intake configuration permission, and the publication is recorded in the activity log.";

function kindLabel(kind: string): string {
  return (KIND_LABELS as Readonly<Record<string, string>>)[kind] ?? kind;
}

function KindIcon({ kind }: { readonly kind: string }) {
  const path =
    kind === "practice_area"
      ? "M4 6h16M4 12h10M4 18h7"
      : kind === "jurisdictions"
        ? "M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10zM12 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"
        : "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

// One plain text entry with its label (the design system's field classes).
function Entry({
  id,
  label,
  hint,
  value,
  max,
  onChange,
  multiline = false,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: string;
  readonly value: string;
  readonly max: number;
  readonly onChange: (value: string) => void;
  readonly multiline?: boolean;
}) {
  return (
    <div className="fld st-pe-field">
      <label htmlFor={id}>{label}</label>
      {hint === undefined ? null : <p className="hint">{hint}</p>}
      {multiline ? (
        <textarea
          id={id}
          className="ta"
          rows={2}
          maxLength={max * 2}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <input
          id={id}
          className="inp"
          type="text"
          autoComplete="off"
          maxLength={max * 2}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </div>
  );
}

function RequiredChoice({
  name,
  value,
  onChange,
}: {
  readonly name: string;
  readonly value: boolean | null;
  readonly onChange: (value: boolean) => void;
}) {
  return (
    <fieldset className="fld rz-fieldset st-pe-field">
      <legend className="fl">An answer is</legend>
      <div className="st-pe-radios">
        {(
          [
            [true, "Required"],
            [false, "Optional"],
          ] as const
        ).map(([choice, words]) => (
          <label key={words} className="check rz-choice">
            <input
              type="radio"
              name={name}
              checked={value === choice}
              onChange={() => onChange(choice)}
            />
            <span>{words}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// A whole number typed in plain words' units; null while empty or unreadable.
function NumberEntry({
  id,
  label,
  hint,
  value,
  unit,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly value: number | null;
  readonly unit?: string;
  readonly onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const parsed = text.trim() === "" ? null : wholeFromText(text);
  return (
    <div className="fld st-pe-field">
      <label htmlFor={id}>{label}</label>
      <p className="hint">{hint}</p>
      <span className="st-pe-input">
        <input
          id={id}
          className={parsed !== null && !parsed.ok ? "inp bad" : "inp"}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setText(next);
            const read = next.trim() === "" ? null : wholeFromText(next);
            onChange(read !== null && read.ok ? read.value : null);
          }}
        />
        {unit === undefined ? null : (
          <span className="st-pe-affix">{unit}</span>
        )}
      </span>
    </div>
  );
}

// "A client may … up to [n] times every [d] [unit]".
function RateEntry({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: { max: number | null; window_seconds: number | null };
  readonly onChange: (value: {
    max: number | null;
    window_seconds: number | null;
  }) => void;
}) {
  const start =
    value.window_seconds === null ? null : durationOf(value.window_seconds);
  const [maxText, setMaxText] = useState(
    value.max === null ? "" : String(value.max),
  );
  const [amount, setAmount] = useState(
    start === null ? "" : String(start.amount),
  );
  const [unit, setUnit] = useState<DurationUnit>(start?.unit ?? "hours");
  const commit = (
    nextMax: string,
    nextAmount: string,
    nextUnit: DurationUnit,
  ) => {
    const max = wholeFromText(nextMax);
    const windowAmount = wholeFromText(nextAmount);
    onChange({
      max: max.ok ? max.value : null,
      window_seconds: windowAmount.ok
        ? windowAmount.value * DURATION_SECONDS[nextUnit]
        : null,
    });
  };
  return (
    <fieldset className="fld rz-fieldset st-pe-field" id={id}>
      <legend className="fl">{label}</legend>
      <p className="hint">
        {`Up to ${FORMAT_LIMITS.rateMax.max.toLocaleString("en-US")} times, over a period from 1 minute to 7 days.`}
      </p>
      <span className="st-ib-rate">
        <span>Up to</span>
        <input
          className="inp"
          type="text"
          inputMode="numeric"
          aria-label={`${label}: how many times`}
          value={maxText}
          onChange={(event) => {
            setMaxText(event.currentTarget.value);
            commit(event.currentTarget.value, amount, unit);
          }}
        />
        <span>times every</span>
        <input
          className="inp"
          type="text"
          inputMode="numeric"
          aria-label={`${label}: the period`}
          value={amount}
          onChange={(event) => {
            setAmount(event.currentTarget.value);
            commit(maxText, event.currentTarget.value, unit);
          }}
        />
        <select
          className="selx"
          aria-label={`${label}: the period's unit`}
          value={unit}
          onChange={(event) => {
            const next = event.currentTarget.value as DurationUnit;
            setUnit(next);
            commit(maxText, amount, next);
          }}
        >
          {DURATION_UNITS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </span>
    </fieldset>
  );
}

const NO_WORDING = "[no wording yet]";

// The draft's questions as the client's own Intake form presents them; the
// catalog questions list the names the page could read.
function previewOf(
  draft: DraftDefinition,
  areas: readonly string[],
  jurisdictions: readonly string[],
): readonly QuestionView[] {
  return draft.questions.map((q, index) => {
    const base = {
      id: q.id === "" ? `new_${index}` : q.id,
      field: `preview:${index}`,
      prompt: q.prompt === "" ? NO_WORDING : q.prompt,
      help: q.help === undefined || q.help === "" ? null : q.help,
      required: q.required !== false,
    };
    if (q.kind === "practice_area" || q.kind === "jurisdictions") {
      const names = q.kind === "practice_area" ? areas : jurisdictions;
      const options = names.map((name, n) => ({
        value: `option-${n}`,
        label: name,
      }));
      const notSureLabel =
        q.not_sure_label === undefined || q.not_sure_label === ""
          ? NO_WORDING
          : q.not_sure_label;
      return q.kind === "practice_area"
        ? {
            ...base,
            kind: "practice_area",
            notSureLabel,
            options,
            value: "",
            answerLabel: null,
          }
        : {
            ...base,
            kind: "jurisdictions",
            notSureLabel,
            options,
            values: [],
            answerLabels: [],
          };
    }
    return {
      ...base,
      kind: "single_choice",
      choices: (q.choices ?? []).map((c, n) => ({
        value: `choice-${n}`,
        label: c.label === "" ? NO_WORDING : c.label,
      })),
      value: "",
      answerLabel: null,
    };
  });
}

function QuestionCard({
  question,
  index,
  count,
  taken,
  onChange,
  onMove,
  onRemove,
}: {
  readonly question: DraftQuestion;
  readonly index: number;
  readonly count: number;
  readonly taken: readonly string[];
  readonly onChange: (next: DraftQuestion) => void;
  readonly onMove: (delta: -1 | 1) => void;
  readonly onRemove: () => void;
}) {
  const id = `intake-q-${index}`;
  const kind = question.kind;
  const set = (patch: Partial<DraftQuestion>) =>
    onChange({ ...question, ...patch });
  const choices = question.choices ?? [];
  return (
    <li className="st-ib-q" aria-labelledby={`${id}-title`}>
      <div className="st-ib-qhead">
        <span className="st-ib-kind" id={`${id}-title`}>
          <KindIcon kind={kind} />
          {`${index + 1}. ${kindLabel(kind)}`}
        </span>
        <span className="grow"></span>
        <Button
          variant="tertiary"
          disabled={index === 0}
          onClick={() => onMove(-1)}
          aria-label={`Move question ${index + 1} up`}
        >
          ↑
        </Button>
        <Button
          variant="tertiary"
          disabled={index === count - 1}
          onClick={() => onMove(1)}
          aria-label={`Move question ${index + 1} down`}
        >
          ↓
        </Button>
        <Button variant="tertiary" onClick={onRemove}>
          Remove
        </Button>
      </div>
      <p className="st-pe-note">
        {(KIND_HINTS as Readonly<Record<string, string>>)[kind] ?? ""}
      </p>
      <Entry
        id={`${id}-prompt`}
        label="The question"
        hint={`1 to ${FORMAT_LIMITS.promptMax} characters.`}
        value={question.prompt}
        max={FORMAT_LIMITS.promptMax}
        onChange={(prompt) =>
          set(
            question.fresh === true
              ? { prompt, id: identifierOf(prompt, taken) }
              : { prompt },
          )
        }
      />
      <Entry
        id={`${id}-help`}
        label="Help under the question (optional)"
        value={question.help ?? ""}
        max={FORMAT_LIMITS.helpMax}
        onChange={(help) => set({ help })}
      />
      <RequiredChoice
        name={`${id}-required`}
        value={question.required}
        onChange={(required) => set({ required })}
      />
      {kind === "practice_area" || kind === "jurisdictions" ? (
        <Entry
          id={`${id}-notsure`}
          label="The “not sure” answer"
          hint={`What the client picks when unsure; 1 to ${FORMAT_LIMITS.labelMax} characters.`}
          value={question.not_sure_label ?? ""}
          max={FORMAT_LIMITS.labelMax}
          onChange={(not_sure_label) => set({ not_sure_label })}
        />
      ) : null}
      {kind === "single_choice" ? (
        <fieldset className="fld rz-fieldset st-pe-field">
          <legend className="fl">Choices</legend>
          <p className="hint">
            {`${FORMAT_LIMITS.choicesMin} to ${FORMAT_LIMITS.choicesMax} choices, each 1 to ${FORMAT_LIMITS.labelMax} characters.`}
          </p>
          <ol className="st-ib-choices">
            {choices.map((choice, n) => (
              <li key={n} className="st-ib-choice">
                <input
                  className="inp"
                  type="text"
                  autoComplete="off"
                  aria-label={`Choice ${n + 1}`}
                  maxLength={FORMAT_LIMITS.labelMax * 2}
                  value={choice.label}
                  onChange={(event) => {
                    const label = event.currentTarget.value;
                    set({
                      choices: choices.map((c, i) =>
                        i !== n
                          ? c
                          : c.fresh === true
                            ? {
                                ...c,
                                label,
                                id: identifierOf(
                                  label,
                                  choices
                                    .filter((_, j) => j !== n)
                                    .map((x) => x.id),
                                ),
                              }
                            : { ...c, label },
                      ),
                    });
                  }}
                />
                <button
                  type="button"
                  className="st-pe-x"
                  aria-label={`Remove choice ${n + 1}`}
                  onClick={() =>
                    set({ choices: choices.filter((_, i) => i !== n) })
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ol>
          {choices.length < FORMAT_LIMITS.choicesMax ? (
            <Button
              variant="secondary"
              onClick={() =>
                set({
                  choices: [...choices, { id: "", label: "", fresh: true }],
                })
              }
            >
              Add a choice
            </Button>
          ) : null}
        </fieldset>
      ) : null}
      <details className="st-tech">
        <summary>Technical details</summary>
        <div className="st-tech-body">
          <p className="st-pe-mono">{`Identifier: ${question.id === "" ? "made from the words once typed" : question.id}`}</p>
          <p className="st-pe-mono">{`Kind: ${kind}`}</p>
          {choices.length === 0 ? null : (
            <p className="st-pe-mono">{`Choice identifiers: ${choices
              .map((c) => (c.id === "" ? "(not yet)" : c.id))
              .join(", ")}`}</p>
          )}
        </div>
      </details>
    </li>
  );
}

function keepEverything(event: FormEvent<HTMLFormElement>): void {
  event.preventDefault();
}

export function IntakeBuilder({
  currentVersionKey,
  currentDefinition,
  publishedKinds,
  listedKeys,
  previewAreas,
  previewJurisdictions,
}: {
  readonly currentVersionKey: string | null;
  readonly currentDefinition: Readonly<Record<string, unknown>> | null;
  readonly publishedKinds: Readonly<Record<string, string>>;
  readonly listedKeys: readonly string[];
  readonly previewAreas: readonly string[];
  readonly previewJurisdictions: readonly string[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    publishQuestionSetAction,
  );
  const current = useMemo(
    () => (currentDefinition === null ? null : draftOf(currentDefinition)),
    [currentDefinition],
  );
  const [draft, setDraft] = useState<DraftDefinition>(() =>
    draftOf(currentDefinition),
  );
  const [key, setKey] = useState(() =>
    nextVersionKey(currentVersionKey, listedKeys),
  );
  const [adding, setAdding] = useState<SupportedKind | "">("");
  const [confirming, setConfirming] = useState(false);
  const problems = draftProblems(draft, publishedKinds);
  const keyOk = /^[a-z][a-z0-9-]{2,63}$/.test(key) && !listedKeys.includes(key);
  const changed = changedFrom(current, draft);
  const added = addedQuestions(current, draft);
  const canonical = canonicalOf(draft);
  const kinds = addableKinds(draft);
  const ids = draft.questions.map((q) => q.id);
  const preview = previewOf(draft, previewAreas, previewJurisdictions);
  const ready = problems.length === 0 && keyOk && changed;
  const setQuestion = (index: number, next: DraftQuestion) =>
    setDraft({
      ...draft,
      questions: draft.questions.map((q, i) => (i === index ? next : q)),
    });
  return (
    <div className="st-ib">
      <div className="st-ib-edit">
        <Outcome state={state} />
        <section
          className="st-ib-block"
          aria-labelledby="intake-questions-title"
        >
          <h3 className="st-ib-h" id="intake-questions-title">
            Questions
          </h3>
          {draft.questions.length === 0 ? (
            <p className="st-pe-empty">No question yet.</p>
          ) : (
            <ol className="st-ib-list">
              {draft.questions.map((question, index) => (
                <QuestionCard
                  key={index}
                  question={question}
                  index={index}
                  count={draft.questions.length}
                  taken={[
                    ...ids.filter((_, i) => i !== index),
                    ...Object.keys(publishedKinds),
                  ]}
                  onChange={(next) => setQuestion(index, next)}
                  onMove={(delta) =>
                    setDraft(moveQuestion(draft, index, delta))
                  }
                  onRemove={() =>
                    setDraft({
                      ...draft,
                      questions: draft.questions.filter((_, i) => i !== index),
                    })
                  }
                />
              ))}
            </ol>
          )}
          <div className="st-ib-add">
            <Alert tone="information" title="Before adding a question">
              {OWNER_AUTHORIZATION_NOTICE}
            </Alert>
            {kinds.length === 0 ? (
              <p className="st-pe-note">
                {`No more questions can be added (at most ${FORMAT_LIMITS.questions}).`}
              </p>
            ) : (
              <span className="st-pe-add">
                <select
                  className="selx"
                  aria-label="The kind of the new question"
                  value={adding}
                  onChange={(event) =>
                    setAdding(event.currentTarget.value as SupportedKind | "")
                  }
                >
                  <option value="">Choose a kind…</option>
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  disabled={adding === ""}
                  onClick={() => {
                    if (adding === "") {
                      return;
                    }
                    const question: DraftQuestion = {
                      id: "",
                      kind: adding,
                      prompt: "",
                      required: null,
                      fresh: true,
                      ...(adding === "single_choice"
                        ? { choices: [] }
                        : { not_sure_label: "" }),
                    };
                    setDraft({
                      ...draft,
                      questions: [...draft.questions, question],
                    });
                    setAdding("");
                  }}
                >
                  Add a question
                </Button>
              </span>
            )}
          </div>
        </section>
        <section
          className="st-ib-block"
          aria-labelledby="intake-description-title"
        >
          <h3 className="st-ib-h" id="intake-description-title">
            The client&apos;s own words
          </h3>
          <p className="st-pe-note">The free-text box after the questions.</p>
          <Entry
            id="intake-description-prompt"
            label="Its prompt"
            hint={`1 to ${FORMAT_LIMITS.promptMax} characters.`}
            value={draft.description.prompt}
            max={FORMAT_LIMITS.promptMax}
            onChange={(prompt) =>
              setDraft({
                ...draft,
                description: { ...draft.description, prompt },
              })
            }
          />
          <Entry
            id="intake-description-help"
            label="Help under it (optional)"
            value={draft.description.help ?? ""}
            max={FORMAT_LIMITS.helpMax}
            onChange={(help) =>
              setDraft({
                ...draft,
                description: { ...draft.description, help },
              })
            }
          />
          <RequiredChoice
            name="intake-description-required"
            value={draft.description.required}
            onChange={(required) =>
              setDraft({
                ...draft,
                description: { ...draft.description, required },
              })
            }
          />
        </section>
        <section className="st-ib-block" aria-labelledby="intake-limits-title">
          <h3 className="st-ib-h" id="intake-limits-title">
            Limits
          </h3>
          <div className="st-pe-pair">
            <NumberEntry
              id="intake-limit-description"
              label="Longest description"
              hint="1 to 20,000 characters."
              unit="characters"
              value={draft.limits.description_max_characters}
              onChange={(value) =>
                setDraft({
                  ...draft,
                  limits: {
                    ...draft.limits,
                    description_max_characters: value,
                  },
                })
              }
            />
            <NumberEntry
              id="intake-limit-answers"
              label="Room for the answers to the questions"
              hint="256 to 16,384 bytes."
              unit="bytes"
              value={draft.limits.structured_answers_max_bytes}
              onChange={(value) =>
                setDraft({
                  ...draft,
                  limits: {
                    ...draft.limits,
                    structured_answers_max_bytes: value,
                  },
                })
              }
            />
          </div>
          <RateEntry
            id="intake-limit-saves"
            label="Saves of a legal matter, per client"
            value={draft.limits.revision_saves_per_client}
            onChange={(value) =>
              setDraft({
                ...draft,
                limits: { ...draft.limits, revision_saves_per_client: value },
              })
            }
          />
          <RateEntry
            id="intake-limit-starts"
            label="New legal matters, per client"
            value={draft.limits.intake_starts_per_client}
            onChange={(value) =>
              setDraft({
                ...draft,
                limits: { ...draft.limits, intake_starts_per_client: value },
              })
            }
          />
        </section>
        <form action={formAction} onReset={keepEverything}>
          <input type="hidden" name="version_key" value={key} />
          <input
            type="hidden"
            name="definition"
            value={JSON.stringify(canonical)}
          />
          <Stack>
            {errorsOf(state, "version_key") === undefined &&
            errorsOf(state, "definition") === undefined ? null : (
              <Alert
                tone="error"
                title="This version wasn't accepted"
                role="alert"
              >
                <ul>
                  {[
                    ...(errorsOf(state, "version_key") ?? []),
                    ...(errorsOf(state, "definition") ?? []),
                  ].map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              </Alert>
            )}
            {problems.length === 0 ? null : (
              <details className="st-pe-notready" open={problems.length <= 6}>
                <summary>{`Before publishing: ${problems.length} ${
                  problems.length === 1 ? "thing" : "things"
                } to complete or fix`}</summary>
                <ul>
                  {problems.map((problem, index) => (
                    <li
                      key={index}
                    >{`${problem.where}: ${problem.message}`}</li>
                  ))}
                </ul>
              </details>
            )}
            {changed ? null : (
              <p className="st-pe-note">
                No change from the current version yet.
              </p>
            )}
            <details className="st-tech" open={!keyOk ? true : undefined}>
              <summary>Technical details</summary>
              <div className="st-tech-body">
                <div className="fld st-pe-field">
                  <label htmlFor="question-set-version-key">Version key</label>
                  <p className="hint">
                    Made from the current version&apos;s key. 3 to 64 lowercase
                    letters, digits, or hyphens, starting with a letter; it
                    cannot be reused.
                  </p>
                  <input
                    id="question-set-version-key"
                    className={keyOk ? "inp" : "inp bad"}
                    type="text"
                    autoComplete="off"
                    maxLength={64}
                    value={key}
                    onChange={(event) => setKey(event.currentTarget.value)}
                  />
                </div>
                <TextAreaField
                  id="question-set-definition-json"
                  label="The definition as JSON (format 1)"
                  rows={8}
                  readOnly
                  value={JSON.stringify(canonical, null, 2)}
                />
              </div>
            </details>
            {confirming ? (
              <Dialog
                id="intake-publish-confirmation"
                title={`Publish version ${key}?`}
                titleAs="h3"
                presentation="inline"
                open
              >
                <DialogBody>
                  <Stack gap="tight">
                    <Text>{PUBLICATION_RULES}</Text>
                    <Text>
                      A published version is never changed. Clients keep their
                      saved answers and review them under the new version.
                    </Text>
                    {added.length === 0 ? null : (
                      <Alert tone="warning" title="This version adds questions">
                        <p>{OWNER_AUTHORIZATION_NOTICE}</p>
                        <ul>
                          {added.map((q, index) => (
                            <li key={index}>
                              {q.prompt === "" ? NO_WORDING : q.prompt}
                            </li>
                          ))}
                        </ul>
                      </Alert>
                    )}
                  </Stack>
                </DialogBody>
                <DialogActions>
                  <Button
                    variant="primary"
                    type="submit"
                    disabled={pending || !ready}
                  >
                    {`Publish version ${key}`}
                  </Button>
                </DialogActions>
                <DialogDismissal>
                  <Button
                    variant="tertiary"
                    onClick={() => setConfirming(false)}
                  >
                    Back to editing
                  </Button>
                </DialogDismissal>
              </Dialog>
            ) : (
              <Cluster>
                <Button
                  variant="primary"
                  disabled={pending || !ready}
                  onClick={() => setConfirming(true)}
                >
                  Publish new version…
                </Button>
              </Cluster>
            )}
          </Stack>
        </form>
      </div>
      <aside className="st-ib-preview" aria-labelledby="intake-preview-title">
        <div className="st-ib-sticky">
          <h3 className="st-ib-h" id="intake-preview-title">
            What the client sees
          </h3>
          <p className="st-pe-note">
            A preview of these questions as the client&apos;s legal matter form
            shows them. Nothing here is saved.
          </p>
          <fieldset className="st-ib-frame" disabled>
            <legend className="st-ib-legend">Help me find an attorney</legend>
            <Stack>
              {preview.map((question, index) => (
                <IntakeQuestionField key={index} question={question} />
              ))}
              <TextAreaField
                id="intake-preview-description"
                label={
                  draft.description.prompt === ""
                    ? NO_WORDING
                    : draft.description.required === false
                      ? `${draft.description.prompt} (optional)`
                      : draft.description.prompt
                }
                hint={
                  draft.description.help === undefined ||
                  draft.description.help === ""
                    ? undefined
                    : draft.description.help
                }
                rows={4}
                defaultValue=""
              />
            </Stack>
          </fieldset>
          {previewAreas.length === 0 || previewJurisdictions.length === 0 ? (
            <p className="st-pe-note">
              The practice areas and jurisdictions a client can pick come from
              the catalog when the client answers; this preview lists only the
              ones your permission can read.
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
