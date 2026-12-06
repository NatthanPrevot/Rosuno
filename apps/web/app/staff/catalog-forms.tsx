"use client";

// Forms of the reference catalogs' management and the authenticator reset
// (DEV-001 release 6, pass 18c).
//
// Each form posts to its server action (catalog-actions.ts), which checks
// the caller's step-up, staff identity and capability again before anything
// is sent; the database decides each change at aal2. Hidden fields only name
// the record and carry back the version the page showed. A deletion and a
// reset each need an explicit confirmation; a deletion is offered only when
// the dependency summary shows nothing refers to the record, and the
// database checks that again.

import {
  Choice,
  Cluster,
  SelectField,
  Stack,
  SubmitButton,
  TextAreaField,
  TextField,
} from "../../src/presentation/design-system.tsx";
import { AppLink } from "../../src/presentation/app-link.tsx";
import {
  NAME_MAX,
  RESET_NOTES_MAX,
  RESET_POLICY_MAX,
  RESET_REASON_MAX,
} from "../../src/application/staff-catalogs.ts";
import {
  deleteJurisdictionAction,
  deletePracticeAreaAction,
  renamePracticeAreaAction,
  renameSubcategoryAction,
  resetAttorneyAuthenticatorAction,
} from "./catalog-actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "./outcome.tsx";

export function RenamePracticeAreaForm({
  area,
  name,
}: {
  readonly area: string;
  readonly name: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    renamePracticeAreaAction,
  );
  return (
    <form action={formAction} className="st-inline-form">
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="practice_area" value={area} />
        <TextField
          id={`area-name-${area}`}
          name="name"
          label="Name clients read"
          defaultValue={name}
          maxLength={NAME_MAX}
          required
          errors={errorsOf(state, "name")}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Save the name
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function RenameSubcategoryForm({
  subcategory,
  updatedAt,
  name,
}: {
  readonly subcategory: string;
  readonly updatedAt: string;
  readonly name: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    renameSubcategoryAction,
  );
  return (
    <form action={formAction} className="st-inline-form">
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="subcategory" value={subcategory} />
        <input type="hidden" name="expected_updated_at" value={updatedAt} />
        <TextField
          id={`subcategory-name-${subcategory}`}
          name="name"
          label="Specialization name"
          defaultValue={name}
          maxLength={NAME_MAX}
          required
          errors={errorsOf(state, "name")}
        />
        <Cluster>
          <SubmitButton variant="tertiary" disabled={pending}>
            Rename
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

function DeleteForm({
  id,
  field,
  name,
  noun,
  backHref,
  backLabel,
  action,
}: {
  readonly id: string;
  readonly field: "practice_area" | "jurisdiction";
  readonly name: string;
  readonly noun: string;
  readonly backHref: string;
  readonly backLabel: string;
  readonly action: typeof deletePracticeAreaAction;
}) {
  const [state, formAction, pending] = useConfigurationAction(action);
  if (state.status === "recorded") {
    return (
      <Stack gap="tight">
        <Outcome state={state} />
        <Cluster>
          <AppLink className="btn btn-line btn-sm" href={backHref}>
            {backLabel}
          </AppLink>
        </Cluster>
      </Stack>
    );
  }
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name={field} value={id} />
        <Choice
          type="checkbox"
          name="confirm"
          value="delete"
          required
          label={`Delete ${name} for good`}
          hint={`Nothing refers to this ${noun}. Deleting it cannot be undone; add it again if it is needed later.`}
        />
        {errorsOf(state, "confirm") === undefined ? null : (
          <p className="err">Confirm the deletion.</p>
        )}
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {`Delete this ${noun}`}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DeletePracticeAreaForm({
  area,
  name,
}: {
  readonly area: string;
  readonly name: string;
}) {
  return (
    <DeleteForm
      id={area}
      field="practice_area"
      name={name}
      noun="practice area"
      backHref="/staff/catalog"
      backLabel="Back to the practice-area library"
      action={deletePracticeAreaAction}
    />
  );
}

export function DeleteJurisdictionForm({
  jurisdiction,
  name,
}: {
  readonly jurisdiction: string;
  readonly name: string;
}) {
  return (
    <DeleteForm
      id={jurisdiction}
      field="jurisdiction"
      name={name}
      noun="jurisdiction"
      backHref="/staff/jurisdictions"
      backLabel="Back to jurisdictions"
      action={deleteJurisdictionAction}
    />
  );
}

// The staff-assisted reset (owner decision #40): the approved identity check
// staff used, what they checked, the policy reference followed and the
// reason, each required, and the confirmation. The attorney's existing
// authenticators and sessions are removed; the attorney must set up a new
// authenticator at their next sign-in before anything that needs it.
export function ResetAuthenticatorForm({
  attorney,
  methods,
}: {
  readonly attorney: string;
  readonly methods: readonly { readonly id: string; readonly label: string }[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    resetAttorneyAuthenticatorAction,
  );
  if (state.status === "recorded") {
    return <Outcome state={state} />;
  }
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <SelectField
          id="reset-method"
          name="method"
          label="How you verified the attorney's identity"
          hint="Only the identity checks your approved policy names are listed."
          defaultValue=""
          required
          errors={errorsOf(state, "method")}
        >
          <option value="" disabled>
            Choose the identity check used
          </option>
          {methods.map((method) => (
            <option key={method.id} value={method.id}>
              {method.label}
            </option>
          ))}
        </SelectField>
        <TextAreaField
          id="reset-notes"
          name="verification_notes"
          label="What you checked"
          hint="For example which document or call confirmed the identity. Do not paste document numbers or images."
          rows={3}
          maxLength={RESET_NOTES_MAX}
          required
          errors={errorsOf(state, "verification_notes")}
        />
        <TextField
          id="reset-policy"
          name="policy_reference"
          label="Policy reference"
          hint="The approved policy and section this reset follows."
          placeholder="Policy name and section"
          maxLength={RESET_POLICY_MAX}
          required
          errors={errorsOf(state, "policy_reference")}
        />
        <TextAreaField
          id="reset-reason"
          name="reason"
          label="Reason"
          hint="Why the attorney cannot use their authenticator."
          rows={2}
          maxLength={RESET_REASON_MAX}
          required
          errors={errorsOf(state, "reason")}
        />
        <Choice
          type="checkbox"
          name="confirm"
          value="reset"
          required
          label="Remove this attorney's authenticators and sign them out everywhere"
          hint="They keep their account and must set up a new authenticator before they can use anything that needs two-step sign-in."
        />
        {errorsOf(state, "confirm") === undefined ? null : (
          <p className="err">
            Confirm that the attorney must set up a new authenticator.
          </p>
        )}
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Reset the authenticator
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
