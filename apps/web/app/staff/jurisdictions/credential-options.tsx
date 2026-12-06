"use client";

// Credential option lists (DEV-001 release 6, pass 17c1; the owner's
// directive of 2026-12-01: "Configurable license types, insurance types").
//
// Staff keep the options an applicant chooses a licence claim's licence type
// and an insurance claim's type of cover from: add one at the end of its
// list, rename it, retire or restore it, and move it one place up or down.
// Nothing is seeded: the suggestions below are general, non-legal categories
// staff may add in one click (each click is the ordinary add), and nothing
// exists until they do. An option is never deleted (it is retired instead,
// and an applicant's claim keeps the text it was saved with). Every form
// posts to its server action, which checks the caller's staff identity and
// capability again before anything is sent, and the database decides each
// change at aal2. Hidden fields only name the option and carry back the
// version the page showed.

import type {
  CredentialOptionKind,
  CredentialOptionRow,
} from "../../../src/application/staff-configuration.ts";
import {
  Cluster,
  Stack,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  changeCredentialOptionAction,
  createCredentialOptionAction,
  moveCredentialOptionAction,
} from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

// General categories offered as one-click suggestions (each creates nothing
// until staff add it).
export const SUGGESTED_CREDENTIAL_OPTIONS: Readonly<
  Record<CredentialOptionKind, readonly string[]>
> = Object.freeze({
  license_type: Object.freeze([
    "Full admission (active)",
    "Pro hac vice",
    "Registered in-house counsel",
    "Foreign legal consultant",
    "Inactive/retired status",
  ]),
  coverage_type: Object.freeze([
    "Lawyers professional liability (claims-made)",
    "Occurrence-based",
    "Tail/extended reporting",
  ]),
  // DEV-001 pass 18c: no suggestion. How staff confirm an attorney's
  // identity before an authenticator reset is approved policy (owner
  // decision #40), so the list holds only what staff enter.
  identity_verification_method: Object.freeze([]),
});

const LIST_TITLES: Readonly<Record<CredentialOptionKind, string>> =
  Object.freeze({
    license_type: "Licence types",
    coverage_type: "Types of insurance cover",
    identity_verification_method: "Identity checks for an authenticator reset",
  });

const EMPTY_TEXT: Readonly<Record<CredentialOptionKind, string>> =
  Object.freeze({
    license_type: "No options yet: applicants describe it in their own words.",
    coverage_type: "No options yet: applicants describe it in their own words.",
    identity_verification_method:
      "No approved identity checks yet: an authenticator cannot be reset until one is added.",
  });

function OptionHidden({ option }: { readonly option: CredentialOptionRow }) {
  return (
    <>
      <input type="hidden" name="option" value={option.id} />
      <input type="hidden" name="expected_updated_at" value={option.version} />
    </>
  );
}

function OptionRow({
  option,
  position,
  first,
  last,
}: {
  readonly option: CredentialOptionRow;
  readonly position: number;
  readonly first: boolean;
  readonly last: boolean;
}) {
  const [renamed, rename, renaming] = useConfigurationAction(
    changeCredentialOptionAction,
  );
  const [toggled, toggle, toggling] = useConfigurationAction(
    changeCredentialOptionAction,
  );
  const [moved, move, moving] = useConfigurationAction(
    moveCredentialOptionAction,
  );
  return (
    <li className={option.retired ? "rz-credopt is-retired" : "rz-credopt"}>
      <form action={rename} className="rz-credopt__name">
        <OptionHidden option={option} />
        <input type="hidden" name="intent" value="rename" />
        <input
          type="hidden"
          name="retired"
          value={option.retired ? "true" : "false"}
        />
        <TextField
          id={`credential-option-${option.id}`}
          name="label"
          label={
            option.retired
              ? `Option ${position} · retired`
              : `Option ${position}`
          }
          defaultValue={option.label}
          maxLength={80}
          required
          errors={errorsOf(renamed, "label")}
        />
        <SubmitButton variant="tertiary" disabled={renaming}>
          Rename
        </SubmitButton>
      </form>
      <div className="rz-credopt__acts">
        <form action={move}>
          <OptionHidden option={option} />
          <input type="hidden" name="direction" value="up" />
          <SubmitButton
            variant="tertiary"
            disabled={moving || first}
            aria-label={`Move ${option.label} up`}
          >
            Up
          </SubmitButton>
        </form>
        <form action={move}>
          <OptionHidden option={option} />
          <input type="hidden" name="direction" value="down" />
          <SubmitButton
            variant="tertiary"
            disabled={moving || last}
            aria-label={`Move ${option.label} down`}
          >
            Down
          </SubmitButton>
        </form>
        <form action={toggle}>
          <OptionHidden option={option} />
          <input
            type="hidden"
            name="intent"
            value={option.retired ? "restore" : "retire"}
          />
          <input type="hidden" name="label" value={option.label} />
          <SubmitButton variant="secondary" disabled={toggling}>
            {option.retired ? "Restore" : "Retire"}
          </SubmitButton>
        </form>
      </div>
      <div className="rz-credopt__out">
        <Outcome state={renamed} />
        <Outcome state={toggled} />
        <Outcome state={moved} />
      </div>
    </li>
  );
}

function AddOption({
  kind,
  suggestions,
}: {
  readonly kind: CredentialOptionKind;
  readonly suggestions: readonly string[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    createCredentialOptionAction,
  );
  return (
    <Stack>
      <Outcome state={state} />
      <form action={formAction} className="rz-credopt__add">
        <input type="hidden" name="kind" value={kind} />
        <TextField
          id={`credential-option-new-${kind}`}
          name="label"
          label="Add an option"
          maxLength={80}
          required
          errors={errorsOf(state, "label")}
        />
        <SubmitButton variant="secondary" disabled={pending}>
          Add
        </SubmitButton>
      </form>
      {suggestions.length === 0 ? null : (
        <div className="rz-credopt__sugg">
          <p className="xs subtle">Suggestions (added only when you choose):</p>
          <Cluster>
            {suggestions.map((label) => (
              <form action={formAction} key={label}>
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="label" value={label} />
                <SubmitButton variant="tertiary" disabled={pending}>
                  {`+ ${label}`}
                </SubmitButton>
              </form>
            ))}
          </Cluster>
        </div>
      )}
    </Stack>
  );
}

function OptionList({
  kind,
  options,
}: {
  readonly kind: CredentialOptionKind;
  readonly options: readonly CredentialOptionRow[];
}) {
  const present = new Set(options.map((option) => option.label.toLowerCase()));
  const suggestions = SUGGESTED_CREDENTIAL_OPTIONS[kind].filter(
    (label) => !present.has(label.toLowerCase()),
  );
  return (
    <section className="rz-credopts__list" aria-labelledby={`opts-${kind}`}>
      <h3 className="st-h3" id={`opts-${kind}`}>
        {LIST_TITLES[kind]}
      </h3>
      {options.length === 0 ? (
        <p className="sm muted">{EMPTY_TEXT[kind]}</p>
      ) : (
        <ol className="rz-credopts__rows">
          {options.map((option, index) => (
            <OptionRow
              key={option.id}
              option={option}
              position={index + 1}
              first={index === 0}
              last={index === options.length - 1}
            />
          ))}
        </ol>
      )}
      <AddOption kind={kind} suggestions={suggestions} />
    </section>
  );
}

export function CredentialOptionsPanel({
  licenseTypes,
  coverageTypes,
  identityMethods,
}: {
  readonly licenseTypes: readonly CredentialOptionRow[];
  readonly coverageTypes: readonly CredentialOptionRow[];
  readonly identityMethods: readonly CredentialOptionRow[];
}) {
  return (
    <section
      className="panel rz-credopts"
      aria-labelledby="credential-options-title"
    >
      <h2 className="st-h2" id="credential-options-title">
        Licence, insurance and identity-check options
      </h2>
      <p className="sm muted">
        What applicants choose from for a licence&apos;s type and an insurance
        policy&apos;s type of cover, with &ldquo;Other&rdquo; always available.
        Retired options are no longer offered; claims keep what they were saved
        with.
      </p>
      <div className="rz-credopts__grid">
        <OptionList kind="license_type" options={licenseTypes} />
        <OptionList kind="coverage_type" options={coverageTypes} />
      </div>
      <p className="sm muted">
        The identity checks below are the approved ways staff confirm an
        attorney&apos;s identity before resetting a lost authenticator. Add only
        checks your approved policy names.
      </p>
      <div className="rz-credopts__grid">
        <OptionList
          kind="identity_verification_method"
          options={identityMethods}
        />
      </div>
    </section>
  );
}
