"use client";

// Attorney practice-area forms (DEV-001 pass 5).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. Values shown come from the server-rendered
// page; the server decides afresh on every submission. A hidden request or
// membership field only names which of the attorney's own records a form
// concerns; the server checks that ownership itself.

import { useActionState, useState } from "react";

import {
  INITIAL_PRACTICE_AREA_STATE,
  type Option,
  type PracticeAreaActionState,
  type RequirementQuestion,
  startableAreas,
  type StartBlockedPair,
  type Subcategory,
} from "../../../src/application/practice-areas.ts";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  FieldGroup,
  SelectField,
  Stack,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { OUTCOME_MESSAGES } from "../../../src/presentation/practice-area-labels.ts";
import {
  announcingSubmission,
  SubmittedNotice,
} from "../../../src/presentation/submitted-notice.tsx";
import {
  detachDocument,
  openDocument,
  saveRequest,
  setSubcategory,
  startRequest,
  submitRequest,
  uploadDocument,
  withdrawRequest,
} from "./actions.ts";

type Action = (
  previous: PracticeAreaActionState,
  formData: FormData,
) => Promise<PracticeAreaActionState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_PRACTICE_AREA_STATE);
}

// Hosted E2E r116 R10: a submitted or resubmitted request leaves the
// refreshed page without its form, so an applied submission is announced to
// the page's notice (SubmittedNotice, at the top of the request page).
const applied = (state: PracticeAreaActionState) =>
  state.status === "outcome" && state.outcome === "applied";
const announcedSubmit = announcingSubmission(
  submitRequest,
  applied,
  "submitted",
);
const announcedResubmit = announcingSubmission(
  submitRequest,
  applied,
  "resubmitted",
);

export { SubmittedNotice };

function errorsOf(state: PracticeAreaActionState, field: string) {
  return state.status === "invalid" ? state.errors[field] : undefined;
}

export function Outcome({
  state,
}: {
  readonly state: PracticeAreaActionState;
}) {
  switch (state.status) {
    case "outcome": {
      const message = OUTCOME_MESSAGES[state.outcome];
      return (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "success" ? "status" : "alert"}
        >
          {message.body}
        </Alert>
      );
    }
    case "invalid":
      return (
        <Alert tone="error" title="Check the form" role="alert">
          Some details need attention before this can be sent.
        </Alert>
      );
    case "sign-in-required":
      return (
        <Alert tone="warning" title="Sign in again" role="alert">
          Your session has ended. Sign in again to continue.
        </Alert>
      );
    case "denied":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This change is not available for this account.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          This could not be completed right now. Please try again later.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Nothing was sent. This change needs a sign-in confirmed with a code
          from your authenticator app. Reload this page to confirm it, then try
          again.
        </Alert>
      );
    // DEV-001 pass 6: supporting documents.
    case "document":
      return state.result === "uploaded" ? (
        <Alert tone="success" title="Document added" role="status">
          The document is stored with this request.
        </Alert>
      ) : state.result === "upload_failed" ? (
        <Alert tone="error" title="Upload not completed" role="alert">
          The document could not be stored, so it was not added. Please try
          again.
        </Alert>
      ) : (
        <Alert tone="warning" title="Not available" role="alert">
          This document cannot be opened right now.
        </Alert>
      );
    default:
      return null;
  }
}

export function StartRequestForm({
  jurisdictions,
  practiceAreas,
  blocked,
}: {
  readonly jurisdictions: readonly Option[];
  readonly practiceAreas: readonly Option[];
  readonly blocked: readonly StartBlockedPair[];
}) {
  const [state, formAction, pending] = useForm(startRequest);
  const [jurisdiction, setJurisdiction] = useState("");
  const offered = startableAreas(
    practiceAreas,
    jurisdictions,
    blocked,
    jurisdiction,
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="kind" value="area" />
        <SelectField
          id="pa-start-jurisdiction"
          name="jurisdiction"
          label="Jurisdiction"
          hint="Only jurisdictions where you hold a licence on file."
          errors={errorsOf(state, "jurisdiction")}
          required
          defaultValue=""
          onChange={(event) => setJurisdiction(event.currentTarget.value)}
        >
          <option value="" disabled>
            Choose a jurisdiction
          </option>
          {jurisdictions.map((j) => (
            <option key={j.value} value={j.value}>
              {j.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          key={jurisdiction}
          id="pa-start-area"
          name="practice_area"
          label="Practice area"
          hint={
            offered.length === 0
              ? "Every practice area here is already approved or requested."
              : undefined
          }
          errors={errorsOf(state, "practice_area")}
          required
          defaultValue=""
        >
          <option value="" disabled>
            Choose a practice area
          </option>
          {offered.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </SelectField>
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Start the request
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// Requests review of one specialization that needs approval, on an approved
// membership.
export function RequestSpecializationForm({
  jurisdictionId,
  practiceAreaId,
  subcategory,
}: {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly subcategory: Subcategory;
}) {
  const [state, formAction, pending] = useForm(startRequest);
  return (
    <form action={formAction}>
      <input type="hidden" name="kind" value="subcategories" />
      <input type="hidden" name="jurisdiction" value={jurisdictionId} />
      <input type="hidden" name="practice_area" value={practiceAreaId} />
      <input type="hidden" name="subcategory" value={subcategory.id} />
      <Cluster>
        <Button variant="secondary" type="submit" disabled={pending}>
          Request
        </Button>
      </Cluster>
      <Outcome state={state} />
    </form>
  );
}

export function SpecializationToggle({
  membership,
  subcategory,
  selected,
}: {
  readonly membership: string;
  readonly subcategory: Subcategory;
  readonly selected: boolean;
}) {
  const [state, formAction, pending] = useForm(setSubcategory);
  return (
    <form action={formAction}>
      <input type="hidden" name="membership" value={membership} />
      <input type="hidden" name="subcategory" value={subcategory.id} />
      <input type="hidden" name="selected" value={selected ? "no" : "yes"} />
      <Cluster>
        <span className="sm">{subcategory.name}</span>
        <Button variant="secondary" type="submit" disabled={pending}>
          {selected ? "Remove" : "Add"}
        </Button>
      </Cluster>
      <Outcome state={state} />
    </form>
  );
}

export function RequestDetailsForm({
  request,
  statement,
  answers,
  questions,
  acknowledgments,
  acknowledged,
  subcategories,
  chosen,
  statementRequired,
}: {
  readonly request: string;
  readonly statement: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly questions: readonly RequirementQuestion[];
  readonly acknowledgments: readonly {
    readonly key: string;
    readonly text: string;
  }[];
  readonly acknowledged: readonly string[];
  readonly subcategories: readonly Subcategory[];
  readonly chosen: readonly string[];
  readonly statementRequired: boolean;
}) {
  const [state, formAction, pending] = useForm(saveRequest);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <TextAreaField
          id="pa-statement"
          name="statement"
          label={
            statementRequired ? "Your statement" : "Your statement (optional)"
          }
          hint="Describe your practice in this area for Rosuno's review."
          rows={6}
          maxLength={8000}
          defaultValue={statement}
          errors={errorsOf(state, "statement")}
        />
        {questions.map((question) => (
          <TextAreaField
            key={question.key}
            id={`pa-answer-${question.key}`}
            name={`answer.${question.key}`}
            label={
              question.required
                ? question.label
                : `${question.label} (optional)`
            }
            hint={question.help ?? undefined}
            rows={3}
            maxLength={question.maxLength}
            defaultValue={answers[question.key] ?? ""}
            errors={errorsOf(state, `answer.${question.key}`)}
          />
        ))}
        {subcategories.length === 0 ? null : (
          <FieldGroup
            id="pa-subcategories"
            legend="Specializations"
            hint="Those marked “Needs review” are shown only after Rosuno approves them."
          >
            {subcategories.map((sub) => (
              <Choice
                key={sub.id}
                type="checkbox"
                name="subcategory"
                value={sub.id}
                defaultChecked={chosen.includes(sub.id)}
                label={
                  sub.approvalRequired ? `${sub.name} (Needs review)` : sub.name
                }
              />
            ))}
          </FieldGroup>
        )}
        {acknowledgments.length === 0 ? null : (
          <FieldGroup id="pa-acknowledgments" legend="Acknowledgments">
            {acknowledgments.map((a) => (
              <Choice
                key={a.key}
                type="checkbox"
                name={`ack.${a.key}`}
                value="yes"
                defaultChecked={acknowledged.includes(a.key)}
                label={a.text}
              />
            ))}
          </FieldGroup>
        )}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Save
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function SubmitRequestForm({
  request,
  resubmit,
}: {
  readonly request: string;
  readonly resubmit: boolean;
}) {
  const [state, formAction, pending] = useForm(
    resubmit ? announcedResubmit : announcedSubmit,
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {resubmit ? "Update and resubmit" : "Submit for review"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function WithdrawRequestForm({ request }: { readonly request: string }) {
  const [state, formAction, pending] = useForm(withdrawRequest);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            Withdraw this request
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 pass 6: one supporting document upload (PDF, PNG or JPEG, at most
// 1 MB; the server checks the file's own bytes and the database checks the
// request and its maximum again).
export function DocumentUploadForm({ request }: { readonly request: string }) {
  const [state, formAction, pending] = useForm(uploadDocument);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <TextField
          id={`practice-area-document-${request}`}
          name="document"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          label="Supporting document"
          hint="A PDF, PNG or JPEG file of at most 1 MB."
          required
          errors={errorsOf(state, "document")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Upload document
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentDetachForm({
  request,
  resource,
}: {
  readonly request: string;
  readonly resource: string;
}) {
  const [state, formAction, pending] = useForm(detachDocument);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <input type="hidden" name="resource" value={resource} />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            Remove from request
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentOpenForm({ resource }: { readonly resource: string }) {
  const [state, formAction, pending] = useForm(openDocument);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="resource" value={resource} />
        {state.status === "download" ? (
          <Cluster>
            <a
              className="btn btn-quiet"
              data-variant="tertiary"
              href={state.url}
            >
              Download now
            </a>
          </Cluster>
        ) : (
          <Cluster>
            <Button variant="tertiary" type="submit" disabled={pending}>
              Open
            </Button>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}
