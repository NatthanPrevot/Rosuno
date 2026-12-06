"use client";

// One intake question as the client answers it (P5-001; DEV-001 release 4,
// pass 15b: moved here unchanged from the client's Intake form so the staff
// intake builder previews a draft with the very same renderer).
//
// Presentation only: the question, its choices and the answer come from the
// view the page built from a published (or, in the builder's preview, a
// draft) question-set version; nothing here holds wording or decides an
// answer. The field names are the client form's own (q:<question id>).

import type { QuestionView } from "../application/client-intake.ts";
import { NOT_SURE } from "../application/intake-question-set.ts";
import { Alert, Choice, FieldGroup, SelectField } from "./design-system.tsx";

function FieldErrors({ messages }: { readonly messages?: readonly string[] }) {
  if (messages === undefined || messages.length === 0) {
    return null;
  }
  return (
    <Alert tone="error" role="alert">
      {messages.join(" ")}
    </Alert>
  );
}

export function IntakeQuestionField({
  question,
  errors,
}: {
  readonly question: QuestionView;
  readonly errors?: readonly string[];
}) {
  const label = question.required
    ? question.prompt
    : `${question.prompt} (optional)`;
  if (question.kind === "practice_area") {
    return (
      <SelectField
        id={question.field}
        name={question.field}
        label={label}
        hint={question.help ?? undefined}
        errors={errors}
        defaultValue={question.value}
      >
        <option value="">Choose an answer</option>
        {question.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value={NOT_SURE}>{question.notSureLabel}</option>
      </SelectField>
    );
  }
  if (question.kind === "jurisdictions") {
    // DEV-001 release 6 (pass 18d): only jurisdictions open for booking are
    // offered; with none open, the field says so (Not sure stays a choice).
    const none =
      question.options.length === 0
        ? "No jurisdiction is open for booking yet. You can choose “Not sure” for now."
        : null;
    return (
      <FieldGroup
        legend={label}
        hint={
          question.help === null && none === null
            ? undefined
            : [question.help, none].filter(Boolean).join(" ")
        }
      >
        {question.options.map((option) => (
          <Choice
            key={option.value}
            type="checkbox"
            name={question.field}
            value={option.value}
            label={option.label}
            defaultChecked={question.values.includes(option.value)}
          />
        ))}
        <Choice
          type="checkbox"
          name={question.field}
          value={NOT_SURE}
          label={question.notSureLabel}
          defaultChecked={question.values.includes(NOT_SURE)}
        />
        <FieldErrors messages={errors} />
      </FieldGroup>
    );
  }
  return (
    <FieldGroup legend={label} hint={question.help ?? undefined}>
      {question.choices.map((choice) => (
        <Choice
          key={choice.value}
          type="radio"
          name={question.field}
          value={choice.value}
          label={choice.label}
          defaultChecked={question.value === choice.value}
        />
      ))}
      <FieldErrors messages={errors} />
    </FieldGroup>
  );
}
