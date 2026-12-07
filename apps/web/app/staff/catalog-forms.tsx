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

import { useEffect, useState } from "react";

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
  CHECK_NOTES_MAX,
  CHECK_SOURCE_MAX,
  EMAIL_ADDRESS_MAX,
  EMAIL_CODE_LENGTH,
  NAME_MAX,
  PHONE_MAX,
  RESET_POLICY_MAX,
  RESET_REASON_MAX,
} from "../../src/application/staff-catalogs.ts";
import { LocalDateTimeField } from "../../src/presentation/local-datetime-field.tsx";
import {
  utcFallbackText,
  zonedText,
} from "../../src/presentation/local-time.tsx";
import {
  beginAuthenticatorEmailCheckAction,
  deleteJurisdictionAction,
  deletePracticeAreaAction,
  recordAuthenticatorPhoneCheckAction,
  renamePracticeAreaAction,
  renameSubcategoryAction,
  resetAttorneyAuthenticatorAction,
  verifyAuthenticatorEmailCodeAction,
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

// DEV-001 release 6 (pass 18g; owner decision #54): the phone call-back,
// recorded once it was performed outside the platform, with where the
// number came from: the official bar record (its reference and the number
// called) or the phone number verified on the Rosuno account (nothing typed:
// the database reads it, and refuses when it is not verified and settled
// for 30 days); when, the outcome and notes. Recorded once, never changed.
export function PhoneCheckForm({
  attorney,
  accountPhone,
}: {
  readonly attorney: string;
  readonly accountPhone: string | null;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    recordAuthenticatorPhoneCheckAction,
  );
  const [source, setSource] = useState("");
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <SelectField
          id="phone-check-source"
          name="source_type"
          label="Where the number came from"
          value={source}
          onChange={(event) => setSource(event.currentTarget.value)}
          required
          errors={errorsOf(state, "source_type")}
        >
          <option value="" disabled>
            Choose the source
          </option>
          <option value="bar_record">The official state bar record</option>
          <option
            value="account_verified_phone"
            disabled={accountPhone === null}
          >
            {accountPhone === null
              ? "The verified phone on the account (none settled)"
              : `The verified phone on the account (${accountPhone})`}
          </option>
        </SelectField>
        {source === "bar_record" ? (
          <>
            <TextField
              id="phone-check-reference"
              name="bar_record_reference"
              label="Bar record reference"
              hint="The state bar's public record you read the number from: its name and page address or entry."
              placeholder="State bar record and page address"
              maxLength={CHECK_SOURCE_MAX}
              required
              errors={errorsOf(state, "bar_record_reference")}
            />
            <TextField
              id="phone-check-phone"
              name="phone"
              type="tel"
              label="Phone number called (as listed in the bar record)"
              maxLength={PHONE_MAX}
              required
              errors={errorsOf(state, "phone")}
            />
          </>
        ) : null}
        <LocalDateTimeField
          id="phone-check-performed"
          name="performed_at"
          label="When you called"
          hint="Within the last 24 hours: an older check can't support a reset."
          initial="now"
          required
          errors={errorsOf(state, "performed_at")}
        />
        <SelectField
          id="phone-check-outcome"
          name="outcome"
          label="Outcome"
          defaultValue=""
          required
          errors={errorsOf(state, "outcome")}
        >
          <option value="" disabled>
            Choose the outcome
          </option>
          <option value="succeeded">
            Succeeded: the attorney answered and confirmed the request
          </option>
          <option value="failed">Failed: not confirmed</option>
        </SelectField>
        <TextAreaField
          id="phone-check-notes"
          name="notes"
          label="Notes"
          hint="What was said or confirmed. Do not paste document numbers or images."
          rows={3}
          maxLength={CHECK_NOTES_MAX}
          required
          errors={errorsOf(state, "notes")}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Record the phone call-back
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 release 6 (pass 18g; owner decision #54): the automated
// single-use email code, sent by Rosuno to the account's email (confirmed
// and unchanged for 30 days; pass 18h) or to the email listed in the official bar record
// (the address and the record reference). Staff never see the code.
export function EmailCodeStartForm({
  attorney,
  accountEmail,
  restart,
}: {
  readonly attorney: string;
  readonly accountEmail: string | null;
  // Whether a code is already open (starting again ends it).
  readonly restart: boolean;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    beginAuthenticatorEmailCheckAction,
  );
  const [kind, setKind] = useState(
    accountEmail === null ? "bar_record_email" : "",
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <SelectField
          id="email-code-destination"
          name="destination_kind"
          label="Send the code to"
          value={kind}
          onChange={(event) => setKind(event.currentTarget.value)}
          required
          errors={errorsOf(state, "destination_kind")}
        >
          <option value="" disabled>
            Choose the address
          </option>
          <option value="account_email" disabled={accountEmail === null}>
            {accountEmail === null
              ? "The account email (not confirmed and unchanged for 30 days)"
              : `The account email (${accountEmail})`}
          </option>
          <option value="bar_record_email">
            The email listed in the official bar record
          </option>
        </SelectField>
        {kind === "bar_record_email" ? (
          <>
            <TextField
              id="email-code-address"
              name="bar_email"
              type="email"
              label="Email address (as listed in the bar record)"
              maxLength={EMAIL_ADDRESS_MAX}
              required
              errors={errorsOf(state, "bar_email")}
            />
            <TextField
              id="email-code-reference"
              name="bar_record_reference"
              label="Bar record reference"
              hint="The state bar's public record you read the address from: its name and page address or entry."
              placeholder="State bar record and page address"
              maxLength={CHECK_SOURCE_MAX}
              required
              errors={errorsOf(state, "bar_record_reference")}
            />
          </>
        ) : null}
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            {restart ? "Send a new code" : "Send the code"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// The code the attorney reads back from the email: 8 digits, at most 5
// tries, within 15 minutes; a correct code records the succeeded email
// check.
export function EmailCodeVerifyForm({
  challenge,
}: {
  readonly challenge: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    verifyAuthenticatorEmailCodeAction,
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="challenge" value={challenge} />
        <TextField
          id="email-code-code"
          name="code"
          label="Code the attorney reads to you"
          hint={`The ${EMAIL_CODE_LENGTH} digits in the newest email from Rosuno.`}
          inputMode="numeric"
          autoComplete="off"
          maxLength={EMAIL_CODE_LENGTH + 2}
          required
          errors={errorsOf(state, "code")}
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Check the code
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// The staff-assisted reset (owner decisions #40, #52, #54 and #55): the
// succeeded phone call-back and the succeeded email code it rests on (only
// unused, succeeded checks are offered; the database checks again), the
// policy reference followed and the reason, each required, and the
// confirmation. The attorney's existing authenticators and sessions are
// removed, and Rosuno emails a single-use replacement link (72 hours) to the
// address the email check proved; only an authenticator set up through it
// counts.
//
// DEV-001 release 6 staging fixes (F17): each check's choice names its time
// in the viewer's own time zone, as the rest of the page does ("times in
// MST"). The server and the browser's first render name it in UTC, labelled
// (as every LocalTime does first), so hydration always matches.
export type ResetCheckChoice = {
  readonly id: string;
  readonly contact: string;
  readonly performedAt: string;
  readonly byYou: boolean;
};

export function resetCheckLabel(
  check: ResetCheckChoice,
  local: boolean,
): string {
  let at = utcFallbackText(check.performedAt, "day-time");
  if (local) {
    try {
      at = zonedText(check.performedAt, "day-time");
    } catch {
      // The UTC text stays.
    }
  }
  return `${check.contact} · ${at}${check.byYou ? " · by you" : ""}`;
}

export function ResetAuthenticatorForm({
  attorney,
  phoneChecks,
  emailChecks,
}: {
  readonly attorney: string;
  readonly phoneChecks: readonly ResetCheckChoice[];
  readonly emailChecks: readonly ResetCheckChoice[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    resetAttorneyAuthenticatorAction,
  );
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  if (state.status === "recorded") {
    return <Outcome state={state} />;
  }
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <SelectField
          id="reset-phone-check"
          name="phone_check"
          label="Phone call-back"
          defaultValue={phoneChecks.length === 1 ? phoneChecks[0].id : ""}
          required
          errors={errorsOf(state, "phone_check")}
        >
          <option value="" disabled>
            Choose the succeeded call-back
          </option>
          {phoneChecks.map((check) => (
            <option key={check.id} value={check.id}>
              {resetCheckLabel(check, local)}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reset-email-check"
          name="email_check"
          label="Email code check"
          defaultValue={emailChecks.length === 1 ? emailChecks[0].id : ""}
          required
          errors={errorsOf(state, "email_check")}
        >
          <option value="" disabled>
            Choose the succeeded email code check
          </option>
          {emailChecks.map((check) => (
            <option key={check.id} value={check.id}>
              {resetCheckLabel(check, local)}
            </option>
          ))}
        </SelectField>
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
          label="Remove this attorney's authenticators, sign them out everywhere and email a replacement link"
          hint="They keep their account. Only an authenticator set up through the emailed link (single use, 72 hours) counts for two-step sign-in."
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
