"use client";

// Attorney professional setup forms (P3-003).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. Values shown in a form come from the
// server-rendered page; the server decides afresh on every submission.
// Hidden record fields only name which of the attorney's own records a form
// concerns; the server checks that ownership itself.
//
// DEV-001 pass 5 (Feature 4): the profile photo's upload (a PNG, JPEG or
// WebP image, checked here for its type and size before anything is sent,
// then inspected again on the server; the configured acknowledgment, when
// there is one, confirmed with its own checkbox) and its removal.
//
// DEV-001 release 4 (guided application): plain labels; years of experience
// is chosen from a list (0 to 60, keeping a value already on record); the
// optional licence and insurance details sit under "More details
// (optional)"; and the insurance limits are typed as ordinary amounts with
// the currency chosen by name, which the server converts to minor units
// with the same bounds. The same fields are posted under the same rules
// otherwise.
//
// DEV-001 release 4 (Attorney.dc.html, the Public profile editor): the
// profile details are an interactive editor holding the form's own values:
// as the attorney types, a preview of the real public directory card (the
// same AttorneyCard the directory uses) and of the public profile page
// updates beside the form. The preview takes every other value from the
// page (the public reads' own answers and the published photo only), so it
// never shows what the public card would not; saving still posts the same
// fields to the existing save action.
//
// DEV-001 release 4 (pass 15c; the owner's directive on onboarding): in the
// guided application the editor starts "Name shown to clients" from the
// account's own name when none is saved yet (still the applicant's to
// change, and saved only with the form), marks its form data-unsaved while
// it holds unsaved changes (the step's guarded Continue reads it), and
// offers "Save and continue": the same save, then the next step once the
// action answers "Saved" (or straight on when nothing changed).
//
// DEV-001 release 5 (the owner's directive of 2026-11-30): while the
// application is under review the editor keeps the name as submitted (shown,
// not editable) and saves the headline and biography; a new insurance
// policy may be added for several of the attorney's licensed jurisdictions
// at once (one checkbox each; one claim per jurisdiction); and a claim
// review staff flagged can be corrected (a corrected claim replaces it) or
// withdrawn, each confirmed, while the flagged claim stays on record.
//
// DEV-001 release 5, pass 16b (the five-section application): the
// application's Personal information form (the name shown to clients, from
// the account's first and last name until saved, and years in practice);
// the revision of an existing, unchecked licence or policy and the personal
// details register with the section's autosave (section-autosave.tsx),
// saved through their own actions when the applicant leaves the section; a
// form that would add a claim (a new licence or policy, a correction) never
// autosaves and names what it holds (data-pending) so leaving warns
// instead; the profile editor's "prepare" mode for the applicant's
// workspace (headline and biography; the name and years are the
// application's, shown, never sent); and the profile photo panel, shared by
// the workspace and the Public profile.
//
// DEV-001 release 6 (pass 18a): the profile editor and the photo panel gave
// way to the profile studio (profile-studio.tsx: one editor with the live
// preview and the instant private photo preview, for About you and the
// Public profile); and a sent application lands in the applicant workspace.

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";

import {
  INITIAL_PROFESSIONAL_STATE,
  INSURANCE_JURISDICTIONS_AT_ONCE,
  SUBMIT_APPLICATION_INTENT,
  type InsuranceView,
  type LicenseView,
  type Option,
  type ProfessionalActionState,
} from "../../../src/application/attorney-professional.ts";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  Disclosure,
  FieldGroup,
  SelectField,
  Stack,
  SubmitButton,
  Text,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { ConfirmDialog } from "../../../src/presentation/confirm-dialog.tsx";
import type { PreviewFacts } from "../../../src/presentation/preview-facts.ts";
import {
  markSaved,
  useSectionSaver,
} from "../../../src/presentation/section-autosave.tsx";
import { formHasUnsavedChanges } from "../../../src/presentation/step-continue.tsx";
import {
  JurisdictionPicker,
  MoneyField,
  TypeChoiceField,
  type JurisdictionNote,
} from "./credential-fields.tsx";
import {
  correctClaim,
  saveDetails,
  saveInsurance,
  saveLicense,
  submitForReview,
} from "./actions.ts";

type Action = (
  previous: ProfessionalActionState,
  formData: FormData,
) => Promise<ProfessionalActionState>;

function errorsOf(state: ProfessionalActionState, field: string) {
  return state.status === "invalid" ? state.fieldErrors[field] : undefined;
}

function Outcome({ state }: { readonly state: ProfessionalActionState }) {
  switch (state.status) {
    case "saved":
      return (
        <Alert tone="success" title="Saved" role="status">
          Your change is saved. Rosuno checks it when it reviews your
          application; saving it doesn&apos;t verify anything.
        </Alert>
      );
    case "invalid":
      return (
        <Alert tone="error" title="Check the form" role="alert">
          {state.fieldErrors.submit?.[0] ??
            "Some details need attention before this can be saved."}
        </Alert>
      );
    case "locked":
      return (
        <Alert
          tone="warning"
          title="This can no longer be changed here"
          role="alert"
        >
          Details can be changed only before you submit your application, and
          only until Rosuno has checked them.
        </Alert>
      );
    case "not-saved":
      return (
        <Alert tone="warning" title="Nothing was changed" role="alert">
          The change could not be saved. It may duplicate a record already on
          file, or the record changed meanwhile. Refresh the page and try again.
        </Alert>
      );
    // DEV-001 release 5: the database's fixed bounds on new claims, worded
    // as the offers' own rate limit.
    case "rate-limited":
      return (
        <Alert tone="warning" title="Too many changes" role="alert">
          You have reached the number of licences or insurance policies that can
          be added for now. Nothing was saved. Try again later.
        </Alert>
      );
    case "unconfirmed":
      return (
        <Alert
          tone="error"
          title="The change could not be confirmed"
          role="alert"
        >
          Your change may or may not have been saved. Refresh the page to see
          the current record before trying again.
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
    default:
      return null;
  }
}

function useForm(action: Action) {
  return useActionState(action, INITIAL_PROFESSIONAL_STATE);
}

// DEV-001 release 4: years of experience from a list, 0 to 60; a value
// already on record outside that range stays chosen.
const YEARS = Object.freeze(Array.from({ length: 61 }, (_, n) => String(n)));

// DEV-001 release 4: what the preview shows besides the form's own values
// (DEV-001 pass 16b: built in src/presentation/preview-facts.ts).
export type { PreviewFacts };

// DEV-001 pass 16b: the application's Personal information: the name shown
// to clients (from the account's first and last name until one is saved,
// still the applicant's to change) and years in practice (a reviewed claim,
// fixed once the application is sent). It saves with its own button, and
// when the applicant leaves the section (the section's autosave): the
// headline and biography are not on this form, and the server keeps them
// as recorded.
export function PersonalDetailsForm({
  displayName,
  yearsExperience,
  suggestedName,
}: {
  readonly displayName: string;
  readonly yearsExperience: string;
  readonly suggestedName: string | null;
}) {
  const [state, formAction, pending] = useForm(saveDetails);
  const [direct, setDirect] = useState<ProfessionalActionState | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const suggested =
    displayName.trim() === "" &&
    suggestedName !== null &&
    suggestedName.trim() !== ""
      ? suggestedName.trim().slice(0, 120)
      : null;
  const [name, setName] = useState(suggested ?? displayName);
  const [years, setYears] = useState(yearsExperience);
  const choices =
    yearsExperience !== "" && !YEARS.includes(yearsExperience)
      ? [...YEARS, yearsExperience]
      : YEARS;
  const dirty = name !== displayName || years !== yearsExperience;
  // DEV-001 release 5 (pass 16e; hosted E2E O3): the account's name filled
  // in above is saved with the section when the applicant leaves it, but it
  // is not their change: "Unsaved changes" shows only once they change the
  // name or the years from what the page showed on arrival.
  const changed =
    name !== (suggested ?? displayName) || years !== yearsExperience;
  useEffect(() => {
    if (state.status === "saved") {
      markSaved();
    }
  }, [state]);
  useSectionSaver({
    dirty,
    changed,
    valid: () => form.current?.checkValidity() ?? false,
    save: async () => {
      if (form.current === null) {
        return false;
      }
      const result = await saveDetails(
        INITIAL_PROFESSIONAL_STATE,
        new FormData(form.current),
      );
      setDirect(result);
      return result.status === "saved";
    },
  });
  const shown = direct ?? state;
  return (
    <form
      action={formAction}
      ref={form}
      data-autosave="on"
      onSubmit={() => setDirect(null)}
    >
      <Stack>
        <Outcome state={shown} />
        <TextField
          id="personal-display-name"
          name="display_name"
          label="Name shown to clients"
          hint={
            suggested !== null && name === suggested
              ? "From your account. Change it if clients know you by another name."
              : "Usually your full professional name."
          }
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          maxLength={120}
          autoComplete="name"
          required
          errors={errorsOf(shown, "display_name")}
        />
        <SelectField
          id="personal-years"
          name="years_experience"
          label="Years in practice"
          hint="Shown on your profile. It can't be changed once you send your application."
          value={years}
          onChange={(event) => setYears(event.currentTarget.value)}
          errors={errorsOf(shown, "years_experience")}
        >
          <option value="">Choose</option>
          {choices.map((n) => (
            <option key={n} value={n}>
              {n === "1" ? "1 year" : `${n} years`}
            </option>
          ))}
        </SelectField>
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Save
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 pass 16b: an existing claim's revision registers with the
// section's autosave: changes it holds are saved through its own action
// when the applicant leaves the section, if its fields are valid.
function useClaimAutosave(
  form: { readonly current: HTMLFormElement | null },
  enabled: boolean,
  action: Action,
) {
  const [dirty, setDirty] = useState(false);
  const [direct, setDirect] = useState<ProfessionalActionState | null>(null);
  useSectionSaver({
    dirty: enabled && dirty,
    valid: () => form.current?.checkValidity() ?? false,
    save: async () => {
      if (form.current === null) {
        return false;
      }
      const result = await action(
        INITIAL_PROFESSIONAL_STATE,
        new FormData(form.current),
      );
      setDirect(result);
      return result.status === "saved";
    },
  });
  return {
    direct,
    onInput: () => {
      setDirect(null);
      if (enabled && form.current !== null) {
        setDirty(formHasUnsavedChanges(form.current));
      }
    },
  };
}

type LicenseFormProps = {
  readonly jurisdictions: readonly Option[];
  readonly license?: LicenseView;
  // DEV-001 release 5: the correction of a flagged licence (a corrected
  // licence replaces it) instead of the claim write.
  readonly replacing?: LicenseView;
  // DEV-001 release 6 (pass 17c1): the licence types staff configured (the
  // free text "Other" always available), and the note per jurisdiction
  // where Rosuno's state there matters.
  readonly licenseTypes?: readonly string[];
  readonly notes?: Readonly<Record<string, JurisdictionNote>>;
};

export function LicenseForm({
  jurisdictions,
  license: revised,
  replacing,
  licenseTypes = [],
  notes = {},
}: LicenseFormProps) {
  const [state, formAction, pending] = useForm(
    replacing === undefined ? saveLicense : correctClaim,
  );
  // A correction starts from the flagged licence's own values.
  const license = replacing ?? revised;
  const prefix =
    replacing !== undefined
      ? `license-fix-${replacing.id}`
      : license === undefined
        ? "license-new"
        : `license-${license.id}`;
  // DEV-001 pass 16b: a revision autosaves; a new or corrected licence
  // never does (it would add a claim), and says what it holds.
  const form = useRef<HTMLFormElement>(null);
  const revision = replacing === undefined && revised !== undefined;
  const autosave = useClaimAutosave(form, revision, saveLicense);
  useEffect(() => {
    if (state.status === "saved") {
      markSaved();
    }
  }, [state]);
  return (
    <form
      action={formAction}
      ref={form}
      onInput={autosave.onInput}
      onChange={autosave.onInput}
      data-autosave={revision ? "on" : undefined}
      data-pending={
        revision
          ? undefined
          : replacing === undefined
            ? "a licence you haven't added yet"
            : "a corrected licence you haven't saved yet"
      }
    >
      <Stack>
        <Outcome state={autosave.direct ?? state} />
        <input type="hidden" name="record" value={license?.id ?? ""} />
        {replacing === undefined ? null : (
          <>
            <input type="hidden" name="kind" value="license" />
            <input type="hidden" name="intent" value="replace" />
            {/* DEV-001 release 5, pass 16d (the owner's decision of
                2026-12-01): a corrected licence may keep its number; it is
                checked again, and the one it replaces stays on record. */}
            <Text size="small" tone="muted">
              Change what was wrong. If the licence number itself was right,
              keep it: Rosuno will check the corrected licence again before it
              counts. The licence it replaces stays on your application as
              withdrawn.
            </Text>
          </>
        )}
        {/* DEV-001 release 6 (pass 17c1): the admission in one row
            (jurisdiction, number, date admitted), then its type and expiry. */}
        <div className="rz-cred-g3">
          <JurisdictionPicker
            id={`${prefix}-jurisdiction`}
            options={jurisdictions}
            defaultValue={license?.jurisdictionId ?? ""}
            notes={notes}
            errors={errorsOf(state, "jurisdiction_id")}
          />
          <TextField
            id={`${prefix}-number`}
            name="license_number"
            label="Bar or licence number"
            hint={
              replacing === undefined
                ? undefined
                : "You can keep the same number."
            }
            defaultValue={license?.licenseNumber ?? ""}
            maxLength={64}
            required
            errors={errorsOf(state, "license_number")}
          />
          <TextField
            id={`${prefix}-from`}
            name="effective_from"
            type="date"
            label="Date admitted"
            defaultValue={license?.effectiveFrom ?? ""}
            errors={errorsOf(state, "effective_from")}
          />
        </div>
        <div className="rz-cred-g3">
          <TypeChoiceField
            id={`${prefix}-type`}
            name="license_type"
            label="Licence type"
            options={licenseTypes}
            defaultValue={license?.licenseType ?? ""}
            errors={errorsOf(state, "license_type")}
            otherLabel="Describe the licence type"
          />
          <TextField
            id={`${prefix}-until`}
            name="effective_until"
            type="date"
            label="Expiry date (if any)"
            defaultValue={license?.effectiveUntil ?? ""}
            errors={errorsOf(state, "effective_until")}
          />
        </div>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {replacing !== undefined
              ? "Save corrected licence"
              : license === undefined
                ? "Add licence"
                : "Save licence"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

type InsuranceFormProps = {
  readonly jurisdictions: readonly Option[];
  // DEV-001 release 4: the currencies to choose from, each by its name.
  readonly currencies: readonly Option[];
  readonly record?: InsuranceView;
  // DEV-001 release 5: a new policy names one or more of these
  // jurisdictions (one checkbox each, one claim each); without it, or for a
  // record being revised or corrected, one jurisdiction is chosen.
  readonly several?: readonly Option[];
  // DEV-001 release 5: the correction of a flagged policy (a corrected
  // policy replaces it) instead of the claim write.
  readonly replacing?: InsuranceView;
  // DEV-001 release 6 (pass 17c1): the types of cover staff configured (the
  // free text "Other" always available).
  readonly coverageTypes?: readonly string[];
};

const INSURANCE_OPTIONAL_FIELDS = Object.freeze([
  "policy_reference",
  "coverage_type",
  "per_occurrence_limit",
  "aggregate_limit",
  "currency_code",
  "coverage_from",
  "coverage_until",
]);

export function InsuranceForm({
  jurisdictions,
  currencies,
  record: revised,
  several,
  replacing,
  coverageTypes = [],
}: InsuranceFormProps) {
  const [state, formAction, pending] = useForm(
    replacing === undefined ? saveInsurance : correctClaim,
  );
  // A correction starts from the flagged policy's own values.
  const record = replacing ?? revised;
  const prefix =
    replacing !== undefined
      ? `insurance-fix-${replacing.id}`
      : record === undefined
        ? "insurance-new"
        : `insurance-${record.id}`;
  const many =
    record === undefined && several !== undefined && several.length > 0;
  const optionalErrors = INSURANCE_OPTIONAL_FIELDS.map((field) =>
    errorsOf(state, field),
  ).some((errors) => errors !== undefined && errors.length > 0);
  const recordCurrency = record?.currencyCode ?? "";
  // DEV-001 release 6 (pass 17c1): the limits name the chosen currency.
  const [currency, setCurrency] = useState(recordCurrency);
  const currencyOptions =
    recordCurrency !== "" &&
    !currencies.some((option) => option.value === recordCurrency)
      ? [...currencies, { value: recordCurrency, label: recordCurrency }]
      : currencies;
  // DEV-001 pass 16b: a revision autosaves; a new or corrected policy never
  // does (it would add claims), and says what it holds.
  const form = useRef<HTMLFormElement>(null);
  const revision = replacing === undefined && revised !== undefined;
  const autosave = useClaimAutosave(form, revision, saveInsurance);
  useEffect(() => {
    if (state.status === "saved") {
      markSaved();
    }
  }, [state]);
  return (
    <form
      action={formAction}
      ref={form}
      onInput={autosave.onInput}
      onChange={autosave.onInput}
      data-autosave={revision ? "on" : undefined}
      data-pending={
        revision
          ? undefined
          : replacing === undefined
            ? "a policy you haven't added yet"
            : "a corrected policy you haven't saved yet"
      }
    >
      <Stack>
        <Outcome state={autosave.direct ?? state} />
        <input type="hidden" name="record" value={record?.id ?? ""} />
        {replacing === undefined ? null : (
          <>
            <input type="hidden" name="kind" value="insurance" />
            <input type="hidden" name="intent" value="replace" />
          </>
        )}
        {/* DEV-001 release 6 (pass 17c1): the policy in two short rows
            (insurer and number; the type of cover), the states it covers as
            one row of choices, and the limits and dates under More details. */}
        <div className="rz-cred-g2">
          <TextField
            id={`${prefix}-carrier`}
            name="carrier_name"
            label="Insurer"
            defaultValue={record?.carrierName ?? ""}
            maxLength={120}
            required
            errors={errorsOf(state, "carrier_name")}
          />
          <TextField
            id={`${prefix}-reference`}
            name="policy_reference"
            label="Policy number (optional)"
            defaultValue={record?.policyReference ?? ""}
            maxLength={80}
            errors={errorsOf(state, "policy_reference")}
          />
        </div>
        {/* The type of cover on its own row: its option names are long. */}
        <div className="rz-cred-g1">
          <TypeChoiceField
            id={`${prefix}-type`}
            name="coverage_type"
            label="Type of cover"
            options={coverageTypes}
            defaultValue={record?.coverageType ?? ""}
            errors={errorsOf(state, "coverage_type")}
            otherLabel="Describe the type of cover"
          />
        </div>
        {many ? (
          <FieldGroup
            id={`${prefix}-jurisdictions`}
            legend="States this policy covers"
            hint={`Choose each one (up to ${INSURANCE_JURISDICTIONS_AT_ONCE}); the policy is added once for each.`}
          >
            <div className="rz-cred-chips">
              {several.map((option) => (
                <Choice
                  key={option.value}
                  type="checkbox"
                  name="jurisdiction_id"
                  value={option.value}
                  label={option.label}
                  defaultChecked={several.length === 1}
                />
              ))}
            </div>
            {errorsOf(state, "jurisdiction_id") === undefined ? null : (
              <ul className="rz-errors">
                {errorsOf(state, "jurisdiction_id")?.map((message) => (
                  <li className="err" key={message}>
                    {message}
                  </li>
                ))}
              </ul>
            )}
          </FieldGroup>
        ) : (
          <JurisdictionPicker
            id={`${prefix}-jurisdiction`}
            label="State this policy covers"
            options={jurisdictions}
            defaultValue={record?.jurisdictionId ?? ""}
            errors={errorsOf(state, "jurisdiction_id")}
          />
        )}
        <Disclosure
          summary="More details: limits and dates (optional)"
          open={
            optionalErrors ||
            (record !== undefined &&
              (record.perOccurrenceLimit !== "" ||
                record.aggregateLimit !== "" ||
                record.coverageFrom !== "" ||
                record.coverageUntil !== ""))
          }
        >
          <Stack>
            <div className="rz-cred-g3">
              <SelectField
                id={`${prefix}-currency`}
                name="currency_code"
                label="Currency"
                value={currency}
                onChange={(event) => setCurrency(event.currentTarget.value)}
                errors={errorsOf(state, "currency_code")}
              >
                <option value="">Choose a currency</option>
                {currencyOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </SelectField>
              <MoneyField
                id={`${prefix}-per-claim`}
                name="per_occurrence_limit"
                label="Per-claim limit"
                currency={currency}
                defaultValue={record?.perOccurrenceLimit ?? ""}
                errors={errorsOf(state, "per_occurrence_limit")}
              />
              <MoneyField
                id={`${prefix}-aggregate`}
                name="aggregate_limit"
                label="Total limit"
                currency={currency}
                defaultValue={record?.aggregateLimit ?? ""}
                errors={errorsOf(state, "aggregate_limit")}
              />
            </div>
            <div className="rz-cred-g2">
              <TextField
                id={`${prefix}-from`}
                name="coverage_from"
                type="date"
                label="Cover starts"
                defaultValue={record?.coverageFrom ?? ""}
                errors={errorsOf(state, "coverage_from")}
              />
              <TextField
                id={`${prefix}-until`}
                name="coverage_until"
                type="date"
                label="Cover ends"
                defaultValue={record?.coverageUntil ?? ""}
                errors={errorsOf(state, "coverage_until")}
              />
            </div>
          </Stack>
        </Disclosure>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {replacing !== undefined
              ? "Save corrected policy"
              : record === undefined
                ? "Add policy"
                : "Save policy"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 release 5: withdraw a claim review staff flagged, confirmed in the
// design's dialog. The claim stays on record as withdrawn, with its
// evidence; the server decides again.
export function WithdrawClaimForm({
  kind,
  record,
  title,
}: {
  readonly kind: "license" | "insurance";
  readonly record: string;
  readonly title: string;
}) {
  const [state, formAction, pending] = useForm(correctClaim);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.status !== "idle") {
      setOpen(false);
    }
  }, [state]);
  const noun = kind === "license" ? "licence" : "policy";
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="record" value={record} />
        <input type="hidden" name="intent" value="withdraw" />
        <Cluster>
          <Button
            variant="secondary"
            type="button"
            disabled={pending}
            onClick={() => setOpen(true)}
          >
            {`Withdraw this ${noun}`}
          </Button>
        </Cluster>
        {open ? (
          <ConfirmDialog
            id={`withdraw-${record}-title`}
            title={`Withdraw ${title}?`}
            keepLabel="Keep it"
            confirmLabel={`Withdraw this ${noun}`}
            onKeep={() => setOpen(false)}
            pending={pending}
            destructive
          >
            <p>
              {`It stays on your application as withdrawn, together with Rosuno's check, and it no longer counts towards your application. You can add another ${noun} at any time before you send your application again.`}
            </p>
          </ConfirmDialog>
        ) : null}
      </Stack>
    </form>
  );
}

export function SubmitApplicationForm({
  returned = false,
}: {
  readonly returned?: boolean;
}) {
  const [state, formAction, pending] = useForm(submitForReview);
  // DEV-001 release 6 (pass 18a): a sent application lands in the applicant
  // workspace (its checklist and status), with the App Router.
  const router = useRouter();
  useEffect(() => {
    if (state.status === "saved") {
      router.push("/attorney/application");
    }
  }, [state, router]);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input
          type="hidden"
          name={SUBMIT_APPLICATION_INTENT.field}
          value={SUBMIT_APPLICATION_INTENT.value}
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {returned
              ? "Send your updated application"
              : "Submit application for review"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
