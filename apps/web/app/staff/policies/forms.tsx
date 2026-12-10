"use client";

// Policy configuration forms (MVP-001 S1).
//
// A development configuration is offered only where the page says the
// database records a development or staging environment, and it is marked
// as such wherever it is offered.
//
// DEV-001: the development test configuration is one button and a
// confirmation listing every version it creates; the one posted value is the
// fixed confirmation, and the server decides everything else again.
//
// DEV-001 release 4 (pass 15b; UX plan package 4; HOSTED-UX-AUDIT S3): the
// settings are entered in the structured editor for the chosen type and
// scope (parameter-editor.tsx), which writes the canonical settings object
// to the same "parameters" field the form always posted, so the server
// action reads and checks it exactly as before; the settings as JSON stay
// only under Technical details › Advanced. Times are chosen in the viewer's
// own zone and posted in UTC (LocalDateTimeField), as the server reads them.
// Every field the user typed stays after a submission (the reset React runs
// after an action is cancelled: every control is the page's own state).

import { useActionState, useState, type FormEvent } from "react";

import {
  DEVELOPMENT_TEST_CONFIRMATION,
  DEVELOPMENT_TEST_DEFINITIONS,
} from "../../../src/application/development-test-configuration.ts";
import {
  GLOBAL_SCOPE,
  PLATFORM_ONLY_POLICY_TYPE,
  INITIAL_CONFIGURATION_STATE,
  type DevelopmentTestResult,
  type DevelopmentTestState,
  type Option,
  type PolicyCatalogArea,
  type PolicyStatus,
} from "../../../src/application/staff-configuration.ts";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  Dialog,
  DialogActions,
  DialogBody,
  DialogDismissal,
  FieldGroup,
  SelectField,
  Stack,
  SubmitButton,
  Text,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import { LocalDateTimeField } from "../../../src/presentation/local-datetime-field.tsx";
import {
  outcomeMessage,
  POLICY_STATUS_LABELS,
} from "../../../src/presentation/staff-configuration-labels.ts";
import {
  addAuthorityReferenceAction,
  createDevelopmentTestConfigurationAction,
  createPolicyVersionAction,
  decideAuthorityReferenceAction,
  endPolicyVersionAction,
  revisePolicyDraftAction,
  transitionPolicyVersionAction,
} from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";
import { ParameterEditor } from "./parameter-editor.tsx";

// React resets a form after its action; every control here is the page's
// own state, so nothing is reset.
function keepEverything(event: FormEvent<HTMLFormElement>): void {
  event.preventDefault();
}

function messagesOf(state: Parameters<typeof errorsOf>[0], field: string) {
  const messages = errorsOf(state, field);
  return messages === undefined ? undefined : [...messages];
}

type CreateProps =
  | {
      readonly mode: "new";
      readonly policyTypes: readonly Option[];
      readonly scopes: readonly Option[];
      readonly developmentAllowed: boolean;
      // MVP-001 S11 D2: the Regulatory Modes of the offered jurisdictions.
      readonly regulatoryModes: readonly Option[];
      readonly areas: readonly PolicyCatalogArea[] | null;
      // The type and scope to start from (a link that says what to add).
      readonly initialType?: string;
      readonly initialScope?: string;
    }
  | {
      readonly mode: "successor";
      readonly supersedes: string;
      readonly typeCode: string;
      readonly jurisdictionScoped: boolean;
      // The superseded version's own settings, as the successor's start.
      readonly parameters: Readonly<Record<string, unknown>>;
      readonly areas: readonly PolicyCatalogArea[] | null;
    };

export function CreatePolicyForm(props: CreateProps) {
  const [state, formAction, pending] = useConfigurationAction(
    createPolicyVersionAction,
  );
  const [type, setType] = useState(
    props.mode === "new" ? (props.initialType ?? "") : "",
  );
  const [scope, setScope] = useState(
    props.mode === "new" ? (props.initialScope ?? "") : "",
  );
  const [development, setDevelopment] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const prefix =
    props.mode === "new"
      ? "policy-new"
      : `policy-successor-${props.supersedes}`;
  const typeCode = props.mode === "new" ? type : props.typeCode;
  const scoped =
    props.mode === "new"
      ? scope === ""
        ? null
        : scope !== GLOBAL_SCOPE
      : props.jurisdictionScoped;
  const typeName =
    props.mode === "new"
      ? (props.policyTypes.find((t) => t.value === type)?.label ?? null)
      : null;
  // Only the editor on screen can block saving.
  const blocked = blocking && typeCode !== "" && scoped !== null;
  return (
    <form
      action={formAction}
      onReset={keepEverything}
      onSubmit={(event) => {
        if (blocked) {
          event.preventDefault();
        }
      }}
    >
      <Stack>
        <Outcome state={state} />
        {props.mode === "new" ? (
          <>
            <SelectField
              id={`${prefix}-type`}
              name="policy_type"
              label="Policy type"
              value={type}
              onChange={(event) => {
                const chosen = event.currentTarget.value;
                setType(chosen);
                // F7: Who can be booked is platform-wide only.
                if (chosen === PLATFORM_ONLY_POLICY_TYPE) {
                  setScope(GLOBAL_SCOPE);
                }
              }}
              required
              errors={errorsOf(state, "policy_type")}
            >
              <option value="">Choose a policy type</option>
              {props.policyTypes.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectField>
            <SelectField
              id={`${prefix}-scope`}
              name="scope"
              label="Scope"
              // DEV-001 release 6 staging fixes (F7): the marketplace reads
              // Who can be booked platform-wide only, so only the global
              // scope is offered for it.
              hint={
                type === PLATFORM_ONLY_POLICY_TYPE
                  ? "Who can be booked applies platform-wide, so it has only the global scope."
                  : undefined
              }
              value={scope}
              onChange={(event) => setScope(event.currentTarget.value)}
              required
              errors={errorsOf(state, "scope")}
            >
              <option value="">Choose a scope</option>
              {(type === PLATFORM_ONLY_POLICY_TYPE
                ? props.scopes.filter((option) => option.value === GLOBAL_SCOPE)
                : props.scopes
              ).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectField>
            <SelectField
              id={`${prefix}-mode`}
              name="regulatory_mode"
              label="Regulatory mode"
              hint="Only for a policy type selected per regulatory mode, and only with the scope of the mode's own jurisdiction."
              defaultValue=""
              errors={errorsOf(state, "regulatory_mode")}
            >
              <option value="">None (the whole scope)</option>
              {props.regulatoryModes.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </SelectField>
          </>
        ) : (
          <input type="hidden" name="supersedes" value={props.supersedes} />
        )}
        <TextField
          id={`${prefix}-label`}
          name="version_label"
          label="Version label"
          hint="Unique for this policy type and scope."
          maxLength={80}
          required
          errors={errorsOf(state, "version_label")}
        />
        <section className="st-pe-box" aria-labelledby={`${prefix}-settings`}>
          <p className="st-pe-boxtitle" id={`${prefix}-settings`}>
            Settings
          </p>
          {typeCode === "" || scoped === null ? (
            <>
              <input type="hidden" name="parameters" value="" />
              <p className="st-pe-note">
                {typeName === null
                  ? "Choose the policy type and the scope to see the settings this version holds."
                  : `Choose the scope to see the settings of ${typeName}.`}
              </p>
            </>
          ) : (
            <ParameterEditor
              key={`${typeCode}:${scoped ? "j" : "p"}`}
              idPrefix={`${prefix}-pe`}
              typeCode={typeCode}
              jurisdictionScoped={scoped}
              initial={props.mode === "successor" ? props.parameters : null}
              areas={props.areas}
              errors={messagesOf(state, "parameters")}
              onBlocking={setBlocking}
            />
          )}
        </section>
        <LocalDateTimeField
          id={`${prefix}-from`}
          name="effective_from"
          label="Effective from (optional for a draft)"
          errors={errorsOf(state, "effective_from")}
        />
        <LocalDateTimeField
          id={`${prefix}-until`}
          name="effective_until"
          label="Effective until (optional)"
          errors={errorsOf(state, "effective_until")}
        />
        {props.mode === "new" && props.developmentAllowed ? (
          <FieldGroup
            id={`${prefix}-development`}
            legend="Development test policy"
            hint="Only for development or staging databases. A development test policy is not a regulatory requirement: it is never approved, needs an effective start, and is fixed once created except for a single end, so its settings must be complete and valid."
          >
            <Choice
              type="checkbox"
              name="development_only"
              value="yes"
              label="Create as a development test policy, not a regulatory requirement (development or staging only)"
              checked={development}
              onChange={(event) => setDevelopment(event.currentTarget.checked)}
            />
          </FieldGroup>
        ) : null}
        <Cluster>
          <SubmitButton variant="primary" disabled={pending || blocked}>
            {props.mode === "new"
              ? "Create draft version"
              : "Create successor draft"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

type VersionProps = {
  readonly version: string;
  readonly expectedUpdatedAt: string;
};

export function RevisePolicyForm({
  version,
  expectedUpdatedAt,
  label,
  typeCode,
  jurisdictionScoped,
  parameters,
  effectiveFrom,
  effectiveUntil,
  areas,
}: VersionProps & {
  readonly label: string;
  readonly typeCode: string;
  readonly jurisdictionScoped: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly effectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly areas: readonly PolicyCatalogArea[] | null;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    revisePolicyDraftAction,
  );
  const [blocking, setBlocking] = useState(false);
  const prefix = `policy-revise-${version}`;
  return (
    <form
      action={formAction}
      onReset={keepEverything}
      onSubmit={(event) => {
        if (blocking) {
          event.preventDefault();
        }
      }}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="version" value={version} />
        <input
          type="hidden"
          name="expected_updated_at"
          value={expectedUpdatedAt}
        />
        <TextField
          id={`${prefix}-label`}
          name="version_label"
          label="Version label"
          maxLength={80}
          defaultValue={label}
          required
          errors={errorsOf(state, "version_label")}
        />
        <section className="st-pe-box" aria-labelledby={`${prefix}-settings`}>
          <p className="st-pe-boxtitle" id={`${prefix}-settings`}>
            Settings
          </p>
          <ParameterEditor
            idPrefix={`${prefix}-pe`}
            typeCode={typeCode}
            jurisdictionScoped={jurisdictionScoped}
            initial={parameters}
            areas={areas}
            errors={messagesOf(state, "parameters")}
            onBlocking={setBlocking}
          />
        </section>
        <LocalDateTimeField
          id={`${prefix}-from`}
          name="effective_from"
          label="Effective from (optional for a draft)"
          initial={effectiveFrom}
          withSeconds
          errors={errorsOf(state, "effective_from")}
        />
        <LocalDateTimeField
          id={`${prefix}-until`}
          name="effective_until"
          label="Effective until (optional)"
          initial={effectiveUntil}
          withSeconds
          errors={errorsOf(state, "effective_until")}
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending || blocking}>
            Save revision
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function TransitionPolicyForm({
  version,
  expectedUpdatedAt,
  target,
}: VersionProps & { readonly target: PolicyStatus }) {
  const [state, formAction, pending] = useConfigurationAction(
    transitionPolicyVersionAction,
  );
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="version" value={version} />
        <input
          type="hidden"
          name="expected_updated_at"
          value={expectedUpdatedAt}
        />
        <input type="hidden" name="target_status" value={target} />
        <Cluster>
          <SubmitButton
            variant={target === "approved" ? "primary" : "secondary"}
            disabled={pending}
          >
            {`Move to ${POLICY_STATUS_LABELS[target].label}`}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function EndPolicyForm({ version }: { readonly version: string }) {
  const [state, formAction, pending] = useConfigurationAction(
    endPolicyVersionAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["effective_until"])}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="version" value={version} />
        <LocalDateTimeField
          id={`policy-end-${version}`}
          name="effective_until"
          label="End at (in the future)"
          hint="An end is set only once and cannot be changed."
          required
          errors={errorsOf(state, "effective_until")}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Set the end of this version
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function AuthorityReferenceForm({
  version,
}: {
  readonly version: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    addAuthorityReferenceAction,
  );
  const prefix = `reference-${version}`;
  return (
    <form
      action={formAction}
      onReset={keepEntries([
        "authority_type",
        "citation_text",
        "source_uri",
        "source_title",
        "retrieved_at",
      ])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="version" value={version} />
        <TextField
          id={`${prefix}-type`}
          name="authority_type"
          label="Authority type"
          hint="For example, statute, regulation, or rule of professional conduct."
          maxLength={80}
          required
          errors={errorsOf(state, "authority_type")}
        />
        <TextAreaField
          id={`${prefix}-citation`}
          name="citation_text"
          label="Citation"
          maxLength={1000}
          rows={3}
          required
          errors={errorsOf(state, "citation_text")}
        />
        <TextField
          id={`${prefix}-title`}
          name="source_title"
          label="Source title"
          maxLength={300}
          required
          errors={errorsOf(state, "source_title")}
        />
        <TextField
          id={`${prefix}-uri`}
          name="source_uri"
          type="url"
          label="Source address (optional, https)"
          maxLength={2048}
          errors={errorsOf(state, "source_uri")}
        />
        <LocalDateTimeField
          id={`${prefix}-retrieved`}
          name="retrieved_at"
          label="Retrieved at"
          required
          errors={errorsOf(state, "retrieved_at")}
        />
        <Alert tone="information">
          A reference is added unverified. Only a staff member&apos;s recorded
          verification counts; AI output alone is never verification.
        </Alert>
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Add authority reference
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DecideReferenceForm({
  reference,
  decisions,
}: {
  readonly reference: string;
  readonly decisions: readonly ("verified" | "rejected")[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    decideAuthorityReferenceAction,
  );
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="reference" value={reference} />
        <Cluster>
          {decisions.map((decision) => (
            <SubmitButton
              key={decision}
              variant={decision === "verified" ? "primary" : "secondary"}
              name="decision"
              value={decision}
              disabled={pending}
            >
              {decision === "verified"
                ? "Record as verified by me"
                : "Record as rejected"}
            </SubmitButton>
          ))}
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001: what each development test version came to.
function resultText(result: DevelopmentTestResult): string {
  switch (result.outcome) {
    case "created":
      return "Created";
    case "exists":
      return "Already exists, skipped";
    default:
      return `Not created: ${
        (result.state === null ? null : outcomeMessage(result.state))?.title ??
        "Could not be confirmed"
      }`;
  }
}

function DevelopmentTestOutcome({
  state,
}: {
  readonly state: DevelopmentTestState;
}) {
  if (state.status === "completed") {
    const complete = state.results.every(
      (result) => result.outcome !== "not-created",
    );
    return (
      <Alert
        tone={complete ? "success" : "warning"}
        title="Development test configuration"
        role={complete ? "status" : "alert"}
      >
        <ul>
          {state.results.map((result) => (
            <li key={result.key}>
              {`${result.title} (${result.versionLabel}): ${resultText(result)}`}
            </li>
          ))}
        </ul>
      </Alert>
    );
  }
  if (state.status === "development-mode-missing") {
    return (
      <Alert tone="warning" title="No development regulatory mode" role="alert">
        Exactly one development regulatory mode must exist before the
        development test configuration can be created. Nothing was sent.
      </Alert>
    );
  }
  return <Outcome state={state} />;
}

export function DevelopmentTestConfigurationForm({
  jurisdiction,
  regulatoryMode,
}: {
  readonly jurisdiction: string;
  readonly regulatoryMode: string;
}) {
  const [state, formAction, pending] = useActionState<
    DevelopmentTestState,
    FormData
  >(createDevelopmentTestConfigurationAction, INITIAL_CONFIGURATION_STATE);
  const [confirming, setConfirming] = useState(false);
  const count = DEVELOPMENT_TEST_DEFINITIONS.length;
  return (
    <Stack>
      <DevelopmentTestOutcome state={state} />
      {confirming ? (
        <Dialog
          id="development-test-confirmation"
          title="Create the development test configuration?"
          titleAs="h3"
          presentation="inline"
          open
        >
          <DialogBody>
            <Stack gap="tight">
              <Text>
                {`These ${count} versions are development-only test values. They decide no production policy: each is created as development configuration in your name, effective from now, is never approved, and is never selected in production. A version whose type, scope and label already exist is skipped.`}
              </Text>
              <ol>
                {DEVELOPMENT_TEST_DEFINITIONS.map((definition) => (
                  <li key={definition.key}>
                    {`${definition.title}: ${
                      definition.scope === "global"
                        ? "all jurisdictions"
                        : jurisdiction
                    }${
                      definition.regulatoryMode
                        ? `, regulatory mode ${regulatoryMode}`
                        : ""
                    } (${definition.versionLabel})`}
                  </li>
                ))}
              </ol>
            </Stack>
          </DialogBody>
          <DialogActions>
            <form action={formAction}>
              <input
                type="hidden"
                name="confirmation"
                value={DEVELOPMENT_TEST_CONFIRMATION}
              />
              <SubmitButton variant="primary" disabled={pending}>
                {`Create the ${count} development versions`}
              </SubmitButton>
            </form>
          </DialogActions>
          <DialogDismissal>
            <Button variant="tertiary" onClick={() => setConfirming(false)}>
              Close
            </Button>
          </DialogDismissal>
        </Dialog>
      ) : (
        <Cluster>
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => setConfirming(true)}
          >
            Create the development test configuration
          </Button>
        </Cluster>
      )}
    </Stack>
  );
}
