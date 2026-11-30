"use client";

// Launch gate and launch authorization forms (MVP-001 S1).
//
// Gate evaluations are append-only history; a launch authorization is a
// human decision that changes only by recording its revocation once. A
// passed gate never makes a jurisdiction live by itself.
//
// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S5): a gate is named in words
// (its code is made from the name, under Technical details) and an
// evaluation's evidence is written as rows instead of JSON.

import { useState } from "react";

import { NameWithCode } from "../../../src/presentation/code-name-fields.tsx";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  FieldGroup,
  Stack,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  EVIDENCE_BYTE_LIMIT,
  evidenceBytes,
  evidenceJsonOf,
  type EvidenceRow,
} from "../../../src/presentation/evidence-rows.ts";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import {
  defineLaunchGateAction,
  grantLaunchAuthorizationAction,
  recordLaunchGateEvaluationAction,
  revokeLaunchAuthorizationAction,
} from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

export function DefineGateForm({
  jurisdiction,
}: {
  readonly jurisdiction: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    defineLaunchGateAction,
  );
  const prefix = `gate-${jurisdiction}`;
  return (
    <form
      action={formAction}
      onReset={keepEntries(["required", "description"])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="jurisdiction" value={jurisdiction} />
        <NameWithCode
          idPrefix={prefix}
          nameLabel="Gate name"
          nameHint="What has to be true before launch, in a few words. Only its code is kept, and it is shown by that name."
          codeHint="3 to 64 lowercase letters, digits, or underscores, starting with a letter. Made from the name."
          codeCase="lower"
          min={3}
          max={64}
          nameField={null}
          codeField="gate_code"
          codeErrors={errorsOf(state, "gate_code")}
        />
        <FieldGroup id={`${prefix}-required`} legend="Required for launch?">
          <Choice
            type="radio"
            name="required"
            value="yes"
            label="Required"
            required
          />
          <Choice
            type="radio"
            name="required"
            value="no"
            label="Not required"
          />
        </FieldGroup>
        {errorsOf(state, "required") === undefined ? null : (
          <Alert tone="error">{errorsOf(state, "required")?.[0]}</Alert>
        )}
        <TextAreaField
          id={`${prefix}-description`}
          name="description"
          label="Description (optional)"
          maxLength={500}
          rows={3}
          errors={errorsOf(state, "description")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Define launch gate
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function EvaluationForm({ gate }: { readonly gate: string }) {
  const [state, formAction, pending] = useConfigurationAction(
    recordLaunchGateEvaluationAction,
  );
  const prefix = `evaluation-${gate}`;
  return (
    <form
      action={formAction}
      onReset={keepEntries(["evaluation_status", "reason"])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="gate" value={gate} />
        <FieldGroup id={`${prefix}-status`} legend="Evaluation">
          <Choice
            type="radio"
            name="evaluation_status"
            value="passed"
            label="Passed"
            required
          />
          <Choice
            type="radio"
            name="evaluation_status"
            value="failed"
            label="Failed"
          />
        </FieldGroup>
        {errorsOf(state, "evaluation_status") === undefined ? null : (
          <Alert tone="error">
            {errorsOf(state, "evaluation_status")?.[0]}
          </Alert>
        )}
        <TextAreaField
          id={`${prefix}-reason`}
          name="reason"
          label="Reason"
          maxLength={500}
          rows={3}
          required
          errors={errorsOf(state, "reason")}
        />
        <EvidenceRowsField
          prefix={prefix}
          errors={errorsOf(state, "evidence_reference")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Record evaluation
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 release 4 (pass 15a; UX plan package 5): the evaluation's
// evidence as rows (a label and a value each), posted as the same optional
// JSON object the field always took; the JSON itself only under Technical
// details.
function EvidenceRowsField({
  prefix,
  errors,
}: {
  readonly prefix: string;
  readonly errors?: readonly string[];
}) {
  const [rows, setRows] = useState<readonly EvidenceRow[]>([
    { label: "", value: "" },
  ]);
  const json = evidenceJsonOf(rows);
  const over = evidenceBytes(json) > EVIDENCE_BYTE_LIMIT;
  return (
    <fieldset className="fld rz-fieldset st-evrows">
      <legend className="fl">Evidence (optional)</legend>
      <p className="hint">
        What the evaluation rests on, one row each: for example “Document” and
        where it is kept.
      </p>
      {rows.map((row, index) => (
        <div key={index} className="st-evrow">
          <TextField
            id={`${prefix}-evidence-label-${index}`}
            label="Label"
            maxLength={80}
            value={row.label}
            onChange={(event) => {
              const label = event.currentTarget.value;
              setRows(rows.map((r, i) => (i === index ? { ...r, label } : r)));
            }}
          />
          <TextField
            id={`${prefix}-evidence-value-${index}`}
            label="Value"
            maxLength={500}
            value={row.value}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setRows(rows.map((r, i) => (i === index ? { ...r, value } : r)));
            }}
          />
          {rows.length === 1 ? null : (
            <button
              type="button"
              className="st-link"
              onClick={() => setRows(rows.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn btn-line btn-sm"
        onClick={() => setRows([...rows, { label: "", value: "" }])}
      >
        Add a row
      </button>
      <input type="hidden" name="evidence_reference" value={json} />
      {over ? (
        <Alert tone="warning">
          The evidence is longer than the 8,192 bytes the record keeps.
        </Alert>
      ) : null}
      {errors === undefined ? null : <Alert tone="error">{errors[0]}</Alert>}
      <details className="st-tech">
        <summary>Technical details</summary>
        <div className="st-tech-body">
          <pre className="st-pre">{json === "" ? "No evidence" : json}</pre>
        </div>
      </details>
    </fieldset>
  );
}

export function GrantLaunchForm({
  jurisdiction,
}: {
  readonly jurisdiction: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    grantLaunchAuthorizationAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["reason"])}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="jurisdiction" value={jurisdiction} />
        <TextAreaField
          id={`launch-grant-${jurisdiction}`}
          name="reason"
          label="Reason for this launch authorization"
          hint="Recorded with your name in the audit history. It does not make the jurisdiction live by itself."
          maxLength={500}
          rows={3}
          required
          errors={errorsOf(state, "reason")}
        />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Grant launch authorization
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function RevokeLaunchForm({
  authorization,
}: {
  readonly authorization: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    revokeLaunchAuthorizationAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["reason"])}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="authorization" value={authorization} />
        <TextAreaField
          id={`launch-revoke-${authorization}`}
          name="reason"
          label="Reason for revoking"
          maxLength={500}
          rows={3}
          required
          errors={errorsOf(state, "reason")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Revoke launch authorization
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}
