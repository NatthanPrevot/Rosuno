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

import { useActionState, useState, type FormEvent } from "react";

import type { AttorneyPhotoActionState } from "../../../src/application/attorney-photo.ts";

import {
  INITIAL_PROFESSIONAL_STATE,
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
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  removePhoto,
  saveDetails,
  saveInsurance,
  saveLicense,
  submitForReview,
  uploadPhoto,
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

type DetailsProps = {
  readonly displayName: string;
  readonly headline: string;
  readonly bio: string;
  readonly yearsExperience: string;
  // Years of experience is a reviewed claim: editable only before
  // submission, and shown read-only afterwards.
  readonly yearsEditable: boolean;
};

// DEV-001 release 4: years of experience from a list, 0 to 60; a value
// already on record outside that range stays chosen.
const YEARS = Object.freeze(Array.from({ length: 61 }, (_, n) => String(n)));

export function DetailsForm(props: DetailsProps) {
  const [state, formAction, pending] = useForm(saveDetails);
  const years =
    props.yearsExperience !== "" && !YEARS.includes(props.yearsExperience)
      ? [...YEARS, props.yearsExperience]
      : YEARS;
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <TextField
          id="details-display-name"
          name="display_name"
          label="Name shown to clients"
          hint="Usually your full professional name."
          defaultValue={props.displayName}
          maxLength={120}
          autoComplete="name"
          errors={errorsOf(state, "display_name")}
        />
        <TextField
          id="details-headline"
          name="headline"
          label="Professional headline"
          hint="One line that sums up how you help clients."
          defaultValue={props.headline}
          maxLength={160}
          errors={errorsOf(state, "headline")}
        />
        <TextAreaField
          id="details-bio"
          name="bio"
          label="About you"
          hint="A few sentences about your experience and how you work with clients."
          defaultValue={props.bio}
          maxLength={2000}
          rows={5}
          errors={errorsOf(state, "bio")}
        />
        {props.yearsEditable ? (
          <SelectField
            id="details-years"
            name="years_experience"
            label="Years in practice"
            defaultValue={props.yearsExperience}
            errors={errorsOf(state, "years_experience")}
          >
            <option value="">Choose</option>
            {years.map((n) => (
              <option key={n} value={n}>
                {n === "1" ? "1 year" : `${n} years`}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Save
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

function JurisdictionOptions({
  options,
}: {
  readonly options: readonly Option[];
}) {
  return (
    <>
      <option value="">Choose a jurisdiction</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </>
  );
}

type LicenseFormProps = {
  readonly jurisdictions: readonly Option[];
  readonly license?: LicenseView;
};

export function LicenseForm({ jurisdictions, license }: LicenseFormProps) {
  const [state, formAction, pending] = useForm(saveLicense);
  const prefix =
    license === undefined ? "license-new" : `license-${license.id}`;
  const optionalErrors = ["license_type", "effective_from", "effective_until"]
    .map((field) => errorsOf(state, field))
    .some((errors) => errors !== undefined && errors.length > 0);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="record" value={license?.id ?? ""} />
        <SelectField
          id={`${prefix}-jurisdiction`}
          name="jurisdiction_id"
          label="Where you're licensed"
          defaultValue={license?.jurisdictionId ?? ""}
          required
          errors={errorsOf(state, "jurisdiction_id")}
        >
          <JurisdictionOptions options={jurisdictions} />
        </SelectField>
        <TextField
          id={`${prefix}-number`}
          name="license_number"
          label="Bar or licence number"
          hint="As it appears on the licensing authority's records."
          defaultValue={license?.licenseNumber ?? ""}
          maxLength={64}
          required
          errors={errorsOf(state, "license_number")}
        />
        <Disclosure
          summary="More details (optional)"
          open={
            optionalErrors ||
            (license !== undefined &&
              (license.licenseType !== "" ||
                license.effectiveFrom !== "" ||
                license.effectiveUntil !== ""))
          }
        >
          <Stack>
            <TextField
              id={`${prefix}-type`}
              name="license_type"
              label="Licence type"
              defaultValue={license?.licenseType ?? ""}
              maxLength={80}
              errors={errorsOf(state, "license_type")}
            />
            <TextField
              id={`${prefix}-from`}
              name="effective_from"
              type="date"
              label="Date admitted"
              defaultValue={license?.effectiveFrom ?? ""}
              errors={errorsOf(state, "effective_from")}
            />
            <TextField
              id={`${prefix}-until`}
              name="effective_until"
              type="date"
              label="Expiry date"
              hint="Only if your licence has one."
              defaultValue={license?.effectiveUntil ?? ""}
              errors={errorsOf(state, "effective_until")}
            />
          </Stack>
        </Disclosure>
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {license === undefined ? "Add this licence" : "Save changes"}
          </Button>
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
  record,
}: InsuranceFormProps) {
  const [state, formAction, pending] = useForm(saveInsurance);
  const prefix =
    record === undefined ? "insurance-new" : `insurance-${record.id}`;
  const optionalErrors = INSURANCE_OPTIONAL_FIELDS.map((field) =>
    errorsOf(state, field),
  ).some((errors) => errors !== undefined && errors.length > 0);
  const recordCurrency = record?.currencyCode ?? "";
  const currencyOptions =
    recordCurrency !== "" &&
    !currencies.some((option) => option.value === recordCurrency)
      ? [...currencies, { value: recordCurrency, label: recordCurrency }]
      : currencies;
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="record" value={record?.id ?? ""} />
        <SelectField
          id={`${prefix}-jurisdiction`}
          name="jurisdiction_id"
          label="Where the cover applies"
          defaultValue={record?.jurisdictionId ?? ""}
          required
          errors={errorsOf(state, "jurisdiction_id")}
        >
          <JurisdictionOptions options={jurisdictions} />
        </SelectField>
        <TextField
          id={`${prefix}-carrier`}
          name="carrier_name"
          label="Insurer"
          hint="The company that provides your professional liability insurance."
          defaultValue={record?.carrierName ?? ""}
          maxLength={120}
          required
          errors={errorsOf(state, "carrier_name")}
        />
        <Disclosure
          summary="More details (optional)"
          open={
            optionalErrors ||
            (record !== undefined &&
              (record.policyReference !== "" ||
                record.coverageType !== "" ||
                record.perOccurrenceLimit !== "" ||
                record.aggregateLimit !== "" ||
                record.coverageFrom !== "" ||
                record.coverageUntil !== ""))
          }
        >
          <Stack>
            <TextField
              id={`${prefix}-reference`}
              name="policy_reference"
              label="Policy number"
              defaultValue={record?.policyReference ?? ""}
              maxLength={80}
              errors={errorsOf(state, "policy_reference")}
            />
            <TextField
              id={`${prefix}-type`}
              name="coverage_type"
              label="Type of cover"
              defaultValue={record?.coverageType ?? ""}
              maxLength={80}
              errors={errorsOf(state, "coverage_type")}
            />
            <FieldGroup
              id={`${prefix}-limits`}
              legend="Limits"
              hint="As stated on the policy, for example 1,000,000."
            >
              <SelectField
                id={`${prefix}-currency`}
                name="currency_code"
                label="Currency"
                defaultValue={recordCurrency}
                errors={errorsOf(state, "currency_code")}
              >
                <option value="">Choose a currency</option>
                {currencyOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </SelectField>
              <TextField
                id={`${prefix}-per-claim`}
                name="per_occurrence_limit"
                label="Per-claim limit"
                inputMode="decimal"
                defaultValue={record?.perOccurrenceLimit ?? ""}
                errors={errorsOf(state, "per_occurrence_limit")}
              />
              <TextField
                id={`${prefix}-aggregate`}
                name="aggregate_limit"
                label="Total limit for the policy period"
                inputMode="decimal"
                defaultValue={record?.aggregateLimit ?? ""}
                errors={errorsOf(state, "aggregate_limit")}
              />
            </FieldGroup>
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
          </Stack>
        </Disclosure>
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {record === undefined ? "Add this policy" : "Save changes"}
          </Button>
        </Cluster>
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
          <Button variant="primary" type="submit" disabled={pending}>
            {returned
              ? "Send your updated application"
              : "Submit application for review"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// ---------------------------------------------------------------------------
// DEV-001 pass 5 (Feature 4): the profile photo
// ---------------------------------------------------------------------------

const INITIAL_PHOTO: AttorneyPhotoActionState = { status: "idle" };
const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const PHOTO_MAX_BYTES = 900_000;

const IMAGE_MESSAGES: Readonly<Record<string, string>> = {
  unsupported: "Use a PNG, JPEG or WebP image. SVG and GIF are not accepted.",
  invalid: "This image could not be read. Try another PNG, JPEG or WebP file.",
  too_large: "Use an image of at most 900 KB.",
  dimensions: "Use an image at least 128 pixels wide and tall.",
  animated: "Use a still image; animated images are not accepted.",
};

function PhotoOutcome({ state }: { readonly state: AttorneyPhotoActionState }) {
  switch (state.status) {
    case "saved":
      return (
        <Alert tone="success" title="Saved" role="status">
          {state.change === "removed"
            ? "Your profile photo is removed."
            : "Your profile photo is saved."}
        </Alert>
      );
    case "image":
      return (
        <Alert tone="error" title="Check the image" role="alert">
          {IMAGE_MESSAGES[state.problem] ?? IMAGE_MESSAGES.invalid}
        </Alert>
      );
    case "acknowledgment-required":
      return (
        <Alert tone="error" title="Confirm the statement" role="alert">
          Confirm the statement above the upload before sending a photo.
        </Alert>
      );
    case "not-offered":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          Profile photos are not available on Rosuno yet. Nothing was sent.
        </Alert>
      );
    case "rate-limited":
      return (
        <Alert tone="warning" title="Try again later" role="alert">
          Too many photos were sent today. Please try again tomorrow.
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
          your current photo before trying again.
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

export function PhotoUploadForm({
  acknowledgment,
  replacing,
}: {
  // The configured statement to confirm, or null when none is configured.
  readonly acknowledgment: string | null;
  readonly replacing: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    uploadPhoto,
    INITIAL_PHOTO,
  );
  const [problem, setProblem] = useState<string | null>(null);
  // The type and size are checked before anything is sent; the server
  // inspects the image again.
  const check = (event: FormEvent<HTMLFormElement>) => {
    const input = event.currentTarget.elements.namedItem("photo");
    const file =
      input instanceof HTMLInputElement ? (input.files?.[0] ?? null) : null;
    const found =
      file === null
        ? "Choose an image first."
        : !PHOTO_TYPES.includes(file.type)
          ? IMAGE_MESSAGES.unsupported
          : file.size < 1 || file.size > PHOTO_MAX_BYTES
            ? IMAGE_MESSAGES.too_large
            : null;
    setProblem(found);
    if (found !== null) {
      event.preventDefault();
    }
  };
  return (
    <form action={formAction} onSubmit={check}>
      <Stack>
        <PhotoOutcome state={state} />
        {problem === null ? null : (
          <Alert tone="error" title="Check the image" role="alert">
            {problem}
          </Alert>
        )}
        <TextField
          id="profile-photo-file"
          name="photo"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          label={replacing ? "Replace your photo" : "Upload a photo"}
          hint="A PNG, JPEG or WebP image of at most 900 KB, at least 128 pixels wide and tall. Details stored in the file (such as location) are removed."
          required
        />
        {acknowledgment === null ? null : (
          <Choice
            type="checkbox"
            name="acknowledged"
            value="yes"
            required
            label={acknowledgment}
          />
        )}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {replacing ? "Replace photo" : "Upload photo"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function PhotoRemoveForm() {
  const [state, formAction, pending] = useActionState(
    removePhoto,
    INITIAL_PHOTO,
  );
  return (
    <form action={formAction}>
      <Stack>
        <PhotoOutcome state={state} />
        <input type="hidden" name="intent" value="remove" />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Remove photo
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}
