"use client";

// Staff verification forms (P3-003).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. Hidden fields only name the record or
// attorney a form concerns; the server re-checks the reviewer's identity,
// scope, and the record's current state before writing anything. MVP-001 S3:
// a finding may attach its source document, which the server checks and
// stores before the finding refers to it; opening an uploaded document asks
// the server for a short-lived download link each time.
//
// DEV-001 (hosted-test D5 on staff pages): a form whose change was recorded
// also tells the page's "Recorded" notice (RecordedNotice, at the top of the
// review), which stays in view after the page refreshes, although the
// decided form's own panel may then be gone (an approved stage, a decided
// request). The notice says only that a change and its audit record were
// saved; nothing is stored.
//
// DEV-001 pass 5 (Feature 4): the decision on an attorney's pending profile
// photo (publish or reject, with an optional staff note), naming the
// attorney and the digest the reviewer saw; the server decides again.
//
// DEV-001 pass 11 (PASS3 S-APP-4): a recorded stage decision also says what
// the attorney now sees, in the attorney status page's own words.
//
// DEV-001 release 4: a licence finding's reported status is chosen from the
// statuses the eligibility policy in force names (those that qualify for
// listing first, then the policy's other statuses, which do not), or none;
// the form warns that without a qualifying status the attorney stays
// unlisted there. The policy offers no free-text status, so none is offered;
// only when no policy applies is the status typed as the source states it.
//
// DEV-001 release 4 (pass 15a; the owner's design, the Applications &
// verification record): ONE "Record verification evidence" form for every
// claim, built from choices (which claim, the kind of source, the result,
// the source reference, when it was checked, the resulting status where the
// record has one, an optional summary), posting to recordEvidence, which
// maps it onto the existing finding or source-unavailable change field for
// field (the source-unavailable path is the "couldn't be consulted" result).
// The document digest and source address stay available under "Technical
// details". The record's decisions (approve, suspend) each confirm in the
// design's dialog with an optional staff note; "Prepare an information
// request" ticks the standard items the application's claims suggest, adds
// "Something else" and a message, and posts to requestInformation, which
// composes the one message the existing request for more information
// carries. Every choice starts empty: nothing is chosen for the reviewer.
//
// DEV-001 release 5 (the owner's directive: "Approve application. Request
// changes. Decline application."): "Decline application" confirms in the
// same dialog, with a required message to the applicant (what they will
// read) and an optional staff note, and posts the existing stage change
// with the decline intent; the server decides again (under review only,
// never the reviewer's own profile, at aal2). A declined application is
// removed, which is final.
//
// DEV-001 release 5, pass 16b (the owner's directive: staff identify the
// specific issue and request a correction): "Flag / ask for a correction"
// on a licence, insurance or practice-area item of the record names that
// item and lets the reviewer say what needs correcting; the line is added
// to "Prepare an information request" as one more item, ticked (the
// composer's own "Please:" list, so the one existing request carries it),
// where the reviewer can untick it before sending. Nothing is sent or
// stored by flagging; the line lives in the page until the request is sent.

import {
  useActionState,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  EVIDENCE_RESULTS,
  EVIDENCE_SOURCE_KINDS,
  EVIDENCE_SOURCE_VALUES,
  INFORMATION_ASK_LIMIT,
  INITIAL_ARTIFACT_ACCESS,
  INITIAL_STAFF_STATE,
  type ArtifactAccessState,
  type DisciplineStatusChoices,
  type EvidenceResult,
  type EvidenceSourceKind,
  type LicenceStatusChoices,
  type ReviewIntent,
  type StaffActionState,
} from "../../../src/application/staff-verification.ts";
import type { SubjectKind } from "../../../src/application/professional-records.ts";
import { ConfirmDialog } from "../../../src/presentation/confirm-dialog.tsx";
import {
  Alert,
  Choice,
  Cluster,
  FieldGroup,
  Icon,
  SelectField,
  Stack,
  SubmitButton,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { LocalDateTimeField } from "../../../src/presentation/local-datetime-field.tsx";
import {
  announcing,
  RecordedNotice,
} from "../../../src/presentation/recorded-notice.tsx";
import {
  EVIDENCE_RESULT_LABELS,
  EVIDENCE_SOURCE_LABELS,
  FLAG_EVENT,
  FLAG_LINE_MAX,
  flagLineOf,
} from "../../../src/presentation/staff-review-labels.ts";
import {
  changeStage,
  decidePhoto,
  openArtifact,
  recordDetermination,
  recordDiscipline,
  recordEvidence,
  requestInformation,
} from "./actions.ts";

type Action = (
  previous: StaffActionState,
  formData: FormData,
) => Promise<StaffActionState>;

type Option = { readonly value: string; readonly label: string };

function errorsOf(state: StaffActionState, ...fields: readonly string[]) {
  if (state.status !== "invalid") {
    return undefined;
  }
  const messages = fields.flatMap((field) => state.fieldErrors[field] ?? []);
  return messages.length === 0 ? undefined : messages;
}

function Outcome({ state }: { readonly state: StaffActionState }) {
  switch (state.status) {
    case "recorded":
      return (
        <Alert tone="success" title="Recorded" role="status">
          The change and its audit record were saved.
        </Alert>
      );
    case "invalid":
      return (
        <Alert tone="error" title="Check the form" role="alert">
          Some details need attention before this can be recorded.
        </Alert>
      );
    case "locked":
      return (
        <Alert tone="warning" title="Not possible at this stage" role="alert">
          The application stage or the record&apos;s current state does not
          allow this change now.
        </Alert>
      );
    case "not-saved":
      return (
        <Alert tone="warning" title="Nothing was changed" role="alert">
          The record changed meanwhile, so nothing was written. Refresh the page
          and review it again.
        </Alert>
      );
    case "unconfirmed":
      return (
        <Alert tone="error" title="Could not be confirmed" role="alert">
          This change may or may not have been saved; it is never saved in part.
          Refresh the page to see the current record before trying again.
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
        <Alert tone="warning" title="Not authorized" role="alert">
          Your current staff access does not cover this change.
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

// DEV-001 (hosted E2E D7): a recorded answer is announced to the page's
// notice when it arrives, before the refreshed page may remove the form
// (the effect-based announcement never ran for a form that was removed).
const isRecorded = (state: StaffActionState) => state.status === "recorded";

function useForm(action: Action) {
  const announced = useMemo(() => announcing(action, isRecorded), [action]);
  return useActionState(announced, INITIAL_STAFF_STATE);
}

export { RecordedNotice };

// DEV-001 release 5, pass 16c (the owner's directive: the record is too
// long to work with): a long form of the record kept behind a disclosure,
// closed until the reviewer opens it, and opened by itself whenever its
// change comes back with anything but success (a field to correct, a
// refusal), so the message is never hidden. Nothing is sent by opening it.
type FormDisclosure = {
  readonly summary: string;
  readonly hint?: string;
};

function useDisclosureFor(state: StaffActionState) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.status !== "idle" && state.status !== "recorded") {
      setOpen(true);
    }
  }, [state]);
  return [open, setOpen] as const;
}

function Disclosed({
  disclosure,
  open,
  onToggle,
  children,
}: {
  readonly disclosure: FormDisclosure | undefined;
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  if (disclosure === undefined) {
    return <>{children}</>;
  }
  return (
    <details
      className="rz-disclosure st-formdisc"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary className="rz-disclosure__summary">
        <span className="st-formdisc__t">
          <span>{disclosure.summary}</span>
          {disclosure.hint === undefined ? null : (
            <span className="st-formdisc__h">{disclosure.hint}</span>
          )}
        </span>
        <Icon name="chevron" />
      </summary>
      <div className="rz-disclosure__content">{children}</div>
    </details>
  );
}

const UNLISTED_WARNING =
  "Without a qualifying status, the attorney stays unlisted in this jurisdiction.";

// DEV-001 release 4: the licence's reported status, from the policy's lists.
function LicenceStatusField({
  prefix,
  state,
  statuses,
}: {
  readonly prefix: string;
  readonly state: StaffActionState;
  readonly statuses: LicenceStatusChoices | null;
}) {
  const [chosen, setChosen] = useState("");
  if (statuses === null) {
    return (
      <>
        <TextField
          id={`${prefix}-observed`}
          name="observed_status"
          label="Resulting status (as the source states it)"
          hint="No eligibility policy applies in this jurisdiction right now, so its statuses can't be listed. Type the status exactly as the source states it, or leave it empty if the source stated none."
          maxLength={40}
          errors={errorsOf(state, "observed_status")}
        />
        <p className="st-note">{UNLISTED_WARNING}</p>
      </>
    );
  }
  const qualifies = statuses.qualifying.includes(chosen);
  // DEV-001 release 6 (pass 18a; LIFECYCLE 1.4 item 3): nothing is chosen
  // at first, so staff choose a status (or "No status stated") themselves;
  // the form posts the chosen status, or empty for "No status stated".
  return (
    <>
      <input
        type="hidden"
        name="observed_status"
        value={chosen === NO_STATUS ? "" : chosen}
      />
      <SelectField
        id={`${prefix}-observed`}
        label="Resulting status"
        hint="The status the source states, from the eligibility policy's lists. Choose “No status stated” only if the source stated none."
        value={chosen}
        onChange={(event) => setChosen(event.currentTarget.value)}
        required
        errors={errorsOf(state, "observed_status")}
      >
        <option value="" disabled>
          Choose the resulting status
        </option>
        <option value={NO_STATUS}>No status stated by the source</option>
        <optgroup label="Qualifies for listing">
          {statuses.qualifying.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </optgroup>
        {statuses.other.length === 0 ? null : (
          <optgroup label="Other statuses in the policy (don’t qualify)">
            {statuses.other.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </optgroup>
        )}
      </SelectField>
      {chosen === "" ? null : qualifies ? (
        <p className="st-note">
          This status qualifies the licence for listing once the rest of the
          assessment is met.
        </p>
      ) : (
        <Alert tone="warning" title="The attorney stays unlisted">
          {UNLISTED_WARNING}
        </Alert>
      )}
    </>
  );
}

// DEV-001 release 6 (pass 18a): the select's own value for "No status
// stated" (never a policy status: those are lowercase codes).
const NO_STATUS = "No status stated";

// DEV-001 release 4 (pass 15a): a discipline record's resulting status,
// from the eligibility policy's own lists when one applies (as stated by
// the source otherwise), and its resolved date.
function DisciplineStatusField({
  prefix,
  state,
  statuses,
  name = "discipline_status",
  label = "Resulting status (optional)",
}: {
  readonly prefix: string;
  readonly state: StaffActionState;
  readonly statuses: DisciplineStatusChoices | null;
  readonly name?: string;
  readonly label?: string;
}) {
  return statuses === null ? (
    <TextField
      id={`${prefix}-discipline-status`}
      name={name}
      label={label}
      hint="No eligibility policy applies here right now, so its statuses can't be listed. Type the status exactly as the source states it."
      maxLength={40}
      errors={errorsOf(state, name)}
    />
  ) : (
    <SelectField
      id={`${prefix}-discipline-status`}
      name={name}
      label={label}
      hint="The status the source states, from the eligibility policy's lists."
      defaultValue=""
      errors={errorsOf(state, name)}
    >
      <option value="">No status stated by the source</option>
      {statuses.cleared.length === 0 ? null : (
        <optgroup label="Cleared under the policy">
          {statuses.cleared.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </optgroup>
      )}
      {statuses.disqualifying.length === 0 ? null : (
        <optgroup label="Disqualifying under the policy">
          {statuses.disqualifying.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </optgroup>
      )}
    </SelectField>
  );
}

// One claim the evidence form can record evidence for.
export type EvidenceClaim = {
  readonly kind: SubjectKind;
  readonly id: string;
  readonly label: string;
  readonly licenceStatuses: LicenceStatusChoices | null;
  readonly disciplineStatuses: DisciplineStatusChoices | null;
};

// DEV-001 release 4 (pass 15a): the design's one evidence form.
export function EvidenceForm({
  claims,
  disclosure,
  children,
  idPrefix = "evidence",
}: {
  readonly claims: readonly EvidenceClaim[];
  // DEV-001 release 6 pass 18f (RECONCILE 15-2): the form beside each
  // verification record, with its own element ids; given one claim, that
  // claim is chosen.
  readonly idPrefix?: string;
  // DEV-001 pass 16c: kept behind a disclosure (closed until opened, and
  // opened by itself after anything but success), with what follows the
  // form inside it.
  readonly disclosure?: FormDisclosure;
  readonly children?: ReactNode;
}) {
  const [state, formAction, pending] = useForm(recordEvidence);
  const [open, setOpen] = useDisclosureFor(state);
  const [claimValue, setClaimValue] = useState(
    claims.length === 1 ? `${claims[0].kind}:${claims[0].id}` : "",
  );
  const [source, setSource] = useState<EvidenceSourceKind | "">("");
  const [result, setResult] = useState<EvidenceResult | "">("");
  const claim =
    claims.find((c) => `${c.kind}:${c.id}` === claimValue) ?? undefined;
  const unavailable = result === "unavailable";
  const upload = source === "uploaded_document" && !unavailable;
  return (
    <Disclosed disclosure={disclosure} open={open} onToggle={setOpen}>
      <form action={formAction} className="st-evform" id={`${idPrefix}-form`}>
        <Stack>
          <Outcome state={state} />
          {/* DEV-001 release 6 pass 18f (RECONCILE 15-2): beside one record,
              the form names that record instead of offering a choice. */}
          {claims.length === 1 ? (
            <input type="hidden" name="claim" value={claimValue} />
          ) : (
            <SelectField
              id={`${idPrefix}-claim`}
              name="claim"
              label="Record"
              value={claimValue}
              onChange={(event) => setClaimValue(event.currentTarget.value)}
              required
              errors={errorsOf(state, "claim")}
            >
              <option value="">Choose a record</option>
              {claims.map((c) => (
                <option key={c.id} value={`${c.kind}:${c.id}`}>
                  {c.label}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField
            id={`${idPrefix}-source`}
            name="source_kind"
            label="Source type"
            value={source}
            onChange={(event) =>
              setSource(event.currentTarget.value as EvidenceSourceKind | "")
            }
            required
            errors={errorsOf(state, "source_kind", "source_type")}
          >
            <option value="">Choose a source type</option>
            {EVIDENCE_SOURCE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {EVIDENCE_SOURCE_LABELS[kind]}
              </option>
            ))}
          </SelectField>
          <SelectField
            id={`${idPrefix}-result`}
            name="result"
            label="Result"
            value={result}
            onChange={(event) =>
              setResult(event.currentTarget.value as EvidenceResult | "")
            }
            required
            errors={errorsOf(state, "result", "outcome")}
          >
            <option value="">Choose what the source showed</option>
            {EVIDENCE_RESULTS.map((value) => (
              <option key={value} value={value}>
                {EVIDENCE_RESULT_LABELS[value]}
              </option>
            ))}
          </SelectField>
          {unavailable ? (
            <p className="st-note">
              Kept in the audit history only. It is not evidence and verifies
              nothing.
            </p>
          ) : upload ? (
            <TextField
              id={`${idPrefix}-artifact`}
              name="artifact"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              label="Source document"
              hint="A PDF, PNG, or JPEG of at most 1 MB. The document is the source."
              errors={errorsOf(state, "artifact")}
            />
          ) : (
            <TextField
              id={`${idPrefix}-reference`}
              name="source_reference"
              label="Source reference"
              placeholder="Where it was checked — for example, the register entry"
              maxLength={200}
              errors={errorsOf(state, "source_reference")}
            />
          )}
          {unavailable ? null : (
            <LocalDateTimeField
              id={`${idPrefix}-checked`}
              name="checked_at"
              label="Checked"
              initial="now"
              required
              errors={errorsOf(state, "retrieved_at")}
            />
          )}
          {unavailable || claim === undefined ? null : claim.kind ===
            "license" ? (
            <LicenceStatusField
              key={claim.id}
              prefix="evidence"
              state={state}
              statuses={claim.licenceStatuses}
            />
          ) : claim.kind === "discipline" ? (
            <>
              <DisciplineStatusField
                key={claim.id}
                prefix="evidence"
                state={state}
                statuses={claim.disciplineStatuses}
              />
              <TextField
                id={`${idPrefix}-resolved`}
                name="resolved_at"
                type="date"
                label="Resolved date (optional)"
                errors={errorsOf(state, "resolved_at")}
              />
            </>
          ) : (
            <p className="st-emd">
              This record has no status of its own; the evidence is recorded
              with it.
            </p>
          )}
          <TextAreaField
            id={`${idPrefix}-summary`}
            name="summary"
            label={
              unavailable ? "What couldn’t be consulted" : "Summary (optional)"
            }
            hint={
              unavailable
                ? undefined
                : "Empty means the result in words, for example “Matches what the applicant provided.”"
            }
            maxLength={unavailable ? 500 : 2000}
            rows={3}
            required={unavailable}
            errors={errorsOf(state, "evidence_summary", "note")}
          />
          {unavailable ? null : (
            <details className="st-tech">
              <summary>Technical details</summary>
              <div className="st-tech-body">
                <TextField
                  id={`${idPrefix}-uri`}
                  name="source_uri"
                  type="url"
                  label="Source address (optional, https)"
                  maxLength={500}
                  errors={errorsOf(state, "source_uri")}
                />
                <TextField
                  id={`${idPrefix}-digest`}
                  name="evidence_digest"
                  label="Document digest (optional)"
                  maxLength={128}
                  errors={errorsOf(state, "evidence_digest")}
                />
                {source === "" || source === "uploaded_document" ? null : (
                  <p className="st-emd">{`Recorded as source type “${EVIDENCE_SOURCE_VALUES[source].sourceType}” and method “${EVIDENCE_SOURCE_VALUES[source].method}”.`}</p>
                )}
              </div>
            </details>
          )}
          <Cluster>
            <SubmitButton variant="primary" disabled={pending}>
              {unavailable ? "Record source unavailable" : "Record evidence"}
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
      {children}
    </Disclosed>
  );
}

type DisciplineFormProps = {
  readonly attorney: string;
  readonly jurisdictions: readonly Option[];
  readonly statuses: DisciplineStatusChoices | null;
  // DEV-001 pass 16c: kept behind a disclosure, as the evidence form.
  readonly disclosure?: FormDisclosure;
};

const DISCIPLINE_SOURCES = EVIDENCE_SOURCE_KINDS.filter(
  (kind) => kind !== "uploaded_document",
);

// A discipline record found at a source that the application does not
// claim: the record and the evidence it rests on, in one change.
export function DisciplineForm({
  attorney,
  jurisdictions,
  statuses,
  disclosure,
}: DisciplineFormProps) {
  const [state, formAction, pending] = useForm(recordDiscipline);
  const [open, setOpen] = useDisclosureFor(state);
  const [source, setSource] = useState<EvidenceSourceKind | "">("");
  const prefix = `discipline-${attorney}`;
  const values = source === "" ? null : EVIDENCE_SOURCE_VALUES[source];
  return (
    <Disclosed disclosure={disclosure} open={open} onToggle={setOpen}>
      <form action={formAction}>
        <Stack>
          <Outcome state={state} />
          <input type="hidden" name="attorney" value={attorney} />
          <SelectField
            id={`${prefix}-jurisdiction`}
            name="jurisdiction_id"
            label="Jurisdiction of the record"
            defaultValue=""
            required
            errors={errorsOf(state, "jurisdiction_id")}
          >
            <option value="">Choose a jurisdiction</option>
            {jurisdictions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SelectField>
          <DisciplineStatusField
            prefix={prefix}
            state={state}
            statuses={statuses}
            label="Status reported by the source"
          />
          <TextField
            id={`${prefix}-type`}
            name="finding_type"
            label="Finding type (optional)"
            maxLength={80}
            errors={errorsOf(state, "finding_type")}
          />
          <TextField
            id={`${prefix}-opened`}
            name="opened_at"
            type="date"
            label="Opened date (optional)"
            errors={errorsOf(state, "opened_at")}
          />
          <TextField
            id={`${prefix}-resolved`}
            name="resolved_at"
            type="date"
            label="Resolved date (optional)"
            errors={errorsOf(state, "resolved_at")}
          />
          <SelectField
            id={`${prefix}-source`}
            label="Source type"
            value={source}
            onChange={(event) =>
              setSource(event.currentTarget.value as EvidenceSourceKind | "")
            }
            required
            errors={errorsOf(state, "source_type", "verification_method")}
          >
            <option value="">Choose a source type</option>
            {DISCIPLINE_SOURCES.map((kind) => (
              <option key={kind} value={kind}>
                {EVIDENCE_SOURCE_LABELS[kind]}
              </option>
            ))}
          </SelectField>
          <input
            type="hidden"
            name="source_type"
            value={values?.sourceType ?? ""}
          />
          <input
            type="hidden"
            name="verification_method"
            value={values?.method ?? ""}
          />
          <TextField
            id={`${prefix}-reference`}
            name="source_reference"
            label="Source reference"
            placeholder="Where it was found — for example, the regulator's entry"
            maxLength={200}
            required
            errors={errorsOf(state, "source_reference")}
          />
          <TextField
            id={`${prefix}-external`}
            name="external_reference"
            label="Regulator reference (optional)"
            maxLength={120}
            errors={errorsOf(state, "external_reference")}
          />
          <LocalDateTimeField
            id={`${prefix}-checked`}
            name="retrieved_at"
            label="Checked"
            initial="now"
            required
            errors={errorsOf(state, "retrieved_at")}
          />
          <SelectField
            id={`${prefix}-outcome`}
            name="outcome"
            label="Result"
            defaultValue=""
            required
            errors={errorsOf(state, "outcome")}
          >
            <option value="">Choose what the source showed</option>
            <option value="consistent">{EVIDENCE_RESULT_LABELS.matches}</option>
            <option value="discrepancy">
              {EVIDENCE_RESULT_LABELS.discrepancy}
            </option>
          </SelectField>
          <TextAreaField
            id={`${prefix}-summary`}
            name="evidence_summary"
            label="What the source showed"
            maxLength={2000}
            rows={3}
            required
            errors={errorsOf(state, "evidence_summary")}
          />
          <details className="st-tech">
            <summary>Technical details</summary>
            <div className="st-tech-body">
              <TextField
                id={`${prefix}-uri`}
                name="source_uri"
                type="url"
                label="Source address (optional, https)"
                maxLength={500}
                errors={errorsOf(state, "source_uri")}
              />
              <TextField
                id={`${prefix}-digest`}
                name="evidence_digest"
                label="Document digest (optional)"
                maxLength={128}
                errors={errorsOf(state, "evidence_digest")}
              />
            </div>
          </details>
          <Cluster>
            <SubmitButton variant="secondary" disabled={pending}>
              Record discipline finding
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
    </Disclosed>
  );
}

const INTENT_LABELS: Readonly<Record<ReviewIntent, string>> = {
  approve: "Approve application",
  request_information: "Return to the applicant for more information",
  suspend: "Suspend the profile",
  decline: "Decline application",
};

const INTENT_BODIES: Readonly<Record<ReviewIntent, string>> = {
  approve:
    "Approval records the application's stage only. It is not verification, eligibility, or bookability.",
  request_information:
    "The application goes back to the applicant with your message.",
  suspend:
    "While it is suspended the attorney can't use the attorney workspace or take requests.",
  decline:
    "The application is declined and the attorney profile is removed. This is final: it can't be reopened here.",
};

// DEV-001 pass 11 (PASS3 S-APP-4): once a stage decision is recorded, what
// the attorney's own application status page now says (its own wording; the
// attorney is also notified, with no outcome in the email).
const ATTORNEY_NOW_SEES: Readonly<Record<ReviewIntent, string>> = {
  approve:
    "Approved: “Your application is approved. Next, complete your professional setup.” They appear to clients once they’re verified and eligible in a jurisdiction (the current assessment).",
  request_information:
    "More information requested, with your message: “Your application is back with you. Update what review staff asked for in your professional details, then submit it again.”",
  suspend:
    "Suspended: “While it is suspended you can’t use the attorney workspace or take requests.”",
  decline:
    "Declined, with your message: “Your application wasn’t approved.” They’re pointed to Rosuno support for questions about the decision.",
};

// DEV-001 release 4 (pass 15a): a decision of the record's decision bar
// (approve, suspend): the bar's button opens the design's confirmation
// dialog, whose confirming button submits the existing stage change with an
// optional staff note; the server decides again.
export function StageDecision({
  attorney,
  intent,
}: {
  readonly attorney: string;
  readonly intent: Exclude<ReviewIntent, "request_information" | "decline">;
}) {
  const [state, formAction, pending] = useForm(changeStage);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.status !== "idle" && state.status !== "invalid") {
      setOpen(false);
    }
  }, [state]);
  const prefix = `stage-${intent}`;
  return (
    <form action={formAction} className="st-decform">
      <input type="hidden" name="attorney" value={attorney} />
      <input type="hidden" name="intent" value={intent} />
      <button
        className={
          intent === "approve" ? "btn btn-ink btn-sm" : "btn btn-line btn-sm"
        }
        type="button"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        {intent === "approve" ? "Approve application" : "Suspend"}
      </button>
      {open ? (
        <ConfirmDialog
          id={`${prefix}-title`}
          title={INTENT_LABELS[intent]}
          keepLabel="Keep reviewing"
          confirmLabel={INTENT_LABELS[intent]}
          onKeep={() => setOpen(false)}
          pending={pending}
          destructive={intent === "suspend"}
        >
          <Stack>
            <p>{INTENT_BODIES[intent]}</p>
            <TextAreaField
              id={`${prefix}-note`}
              name="note"
              label="Staff note (optional, staff only)"
              maxLength={500}
              rows={3}
              errors={errorsOf(state, "note")}
            />
          </Stack>
        </ConfirmDialog>
      ) : null}
      <StageOutcome state={state} intent={intent} />
    </form>
  );
}

// DEV-001 release 5: "Decline application": the bar's button opens the
// confirmation dialog, which needs the message the applicant will read (at
// most 1000 characters, as a request for more information) and takes an
// optional staff note; its confirming button submits the existing stage
// change with the decline intent, and the server decides again.
export function DeclineDecision({ attorney }: { readonly attorney: string }) {
  const [state, formAction, pending] = useForm(changeStage);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (state.status !== "idle" && state.status !== "invalid") {
      setOpen(false);
    }
  }, [state]);
  return (
    <form action={formAction} className="st-decform">
      <input type="hidden" name="attorney" value={attorney} />
      <input type="hidden" name="intent" value="decline" />
      <button
        className="btn btn-line btn-sm"
        type="button"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        Decline application
      </button>
      {open ? (
        <ConfirmDialog
          id="stage-decline-title"
          title={INTENT_LABELS.decline}
          keepLabel="Keep reviewing"
          confirmLabel={INTENT_LABELS.decline}
          onKeep={() => setOpen(false)}
          pending={pending}
          destructive
        >
          <Stack>
            <p>{INTENT_BODIES.decline}</p>
            <TextAreaField
              id="stage-decline-message"
              name="message"
              label="Message to the applicant (required)"
              hint={`The applicant reads this on their application page · ${message.length} / 1000`}
              value={message}
              onChange={(event) => setMessage(event.currentTarget.value)}
              maxLength={1000}
              rows={4}
              required
              errors={errorsOf(state, "message")}
            />
            <TextAreaField
              id="stage-decline-note"
              name="note"
              label="Staff note (optional, staff only)"
              maxLength={500}
              rows={3}
              errors={errorsOf(state, "note")}
            />
          </Stack>
        </ConfirmDialog>
      ) : null}
      <StageOutcome state={state} intent="decline" />
    </form>
  );
}

function StageOutcome({
  state,
  intent,
}: {
  readonly state: StaffActionState;
  readonly intent: ReviewIntent;
}) {
  return (
    <>
      <Outcome state={state} />
      {state.status === "recorded" ? (
        <p className="st-note" role="status">
          {`The attorney now sees: ${ATTORNEY_NOW_SEES[intent]}`}
        </p>
      ) : null}
    </>
  );
}

// DEV-001 release 4 (pass 15a): the design's "Prepare an information
// request": the standard items (from the application's claims), "Something
// else" and a message, sent as the existing request for more information.
// DEV-001 pass 16b: and the lines the reviewer flagged on the record's
// items, each a ticked item of the same list.
export function InformationRequestForm({
  attorney,
  asks,
}: {
  readonly attorney: string;
  readonly asks: readonly string[];
}) {
  const [state, formAction, pending] = useForm(requestInformation);
  const [flagged, setFlagged] = useState<readonly string[]>([]);
  useEffect(() => {
    const onFlag = (event: Event) => {
      const line =
        event instanceof CustomEvent && typeof event.detail === "string"
          ? event.detail
          : null;
      if (line === null) {
        return;
      }
      setFlagged((list) =>
        list.includes(line) || list.length >= INFORMATION_ASK_LIMIT
          ? list
          : [...list, line],
      );
    };
    window.addEventListener(FLAG_EVENT, onFlag);
    return () => window.removeEventListener(FLAG_EVENT, onFlag);
  }, []);
  useEffect(() => {
    if (state.status === "recorded") {
      setFlagged([]);
    }
  }, [state]);
  return (
    <form action={formAction}>
      <Stack>
        <StageOutcome state={state} intent="request_information" />
        <input type="hidden" name="attorney" value={attorney} />
        {flagged.length === 0 ? null : (
          <FieldGroup
            id="info-flagged"
            legend="Flagged on the record"
            hint="Each line goes to the applicant as one item. Untick a line to leave it out."
          >
            {flagged.map((line) => (
              <Choice
                key={line}
                type="checkbox"
                name="ask"
                value={line}
                label={line}
                defaultChecked
              />
            ))}
          </FieldGroup>
        )}
        {asks.length === 0 ? null : (
          <FieldGroup id="info-asks" legend="What to ask for">
            {asks.map((ask) => (
              <Choice
                key={ask}
                type="checkbox"
                name="ask"
                value={ask}
                label={ask}
              />
            ))}
          </FieldGroup>
        )}
        {errorsOf(state, "ask") === undefined ? null : (
          <Alert tone="error">{errorsOf(state, "ask")?.[0]}</Alert>
        )}
        <TextField
          id="info-other"
          name="ask_other"
          label="Something else (optional)"
          maxLength={300}
          errors={errorsOf(state, "ask_other")}
        />
        <TextAreaField
          id="info-message"
          name="ask_message"
          label="Message to the applicant (optional)"
          hint="The applicant sees the items and this message."
          maxLength={1000}
          rows={3}
          errors={errorsOf(state, "ask_message", "message")}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Send the request to the applicant
          </SubmitButton>
        </Cluster>
        <p className="st-emd">
          Sending returns the application to the applicant until they submit it
          again.
        </p>
      </Stack>
    </form>
  );
}

// DEV-001 pass 16b: "Flag / ask for a correction" on one item of the
// record: what needs correcting, starting from the item's standard ask,
// added as a line to the information request (nothing is sent here).
export function FlagForCorrection({
  id,
  subject,
  suggestion,
  hint,
}: {
  readonly id: string;
  // The item, as the applicant knows it ("Licence · State A · SYN-1").
  readonly subject: string;
  // What the reviewer starts from (the item's standard ask).
  readonly suggestion: string;
  // A further note for the reviewer, when the line alone isn't enough.
  readonly hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState(suggestion);
  const [added, setAdded] = useState(false);
  const room = Math.max(20, FLAG_LINE_MAX - subject.length - 3);
  if (!open) {
    return (
      <span className="st-flag">
        <button
          type="button"
          className="btn btn-quiet btn-sm st-flagbtn"
          onClick={() => {
            setAdded(false);
            setOpen(true);
          }}
        >
          Flag / ask for a correction
        </button>
        {added ? (
          <span className="st-flagok" role="status">
            Added to the information request
          </span>
        ) : null}
      </span>
    );
  }
  return (
    <div className="st-flagbox">
      <TextAreaField
        id={`${id}-issue`}
        label={`What needs correcting · ${subject}`}
        hint={
          hint ??
          "Say exactly what to correct; the applicant reads this line as written."
        }
        rows={2}
        maxLength={room}
        value={issue}
        autoFocus
        onChange={(event) => setIssue(event.currentTarget.value)}
      />
      <Cluster>
        <button
          type="button"
          className="btn btn-line btn-sm"
          disabled={issue.trim() === ""}
          onClick={() => {
            window.dispatchEvent(
              new CustomEvent(FLAG_EVENT, {
                detail: flagLineOf(subject, issue),
              }),
            );
            setOpen(false);
            setAdded(true);
            document
              .getElementById("staff-review-information")
              ?.scrollIntoView({ block: "start" });
          }}
        >
          Add to the information request
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => setOpen(false)}
        >
          Cancel
        </button>
      </Cluster>
    </div>
  );
}

// DEV-001 release 6 pass 18f (RECONCILE 15-1): one photo decision: the
// optional staff note and Approve or Reject side by side in one group (the
// pressed button sends its decision; the use case reads exactly one).
export function PhotoReviewForm({
  attorney,
  photo,
}: {
  readonly attorney: string;
  readonly photo: string;
}) {
  const [state, formAction, pending] = useForm(decidePhoto);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <input type="hidden" name="photo" value={photo} />
        <TextAreaField
          id="photo-decision-note"
          name="note"
          label="Staff note (optional, staff only)"
          maxLength={1000}
          rows={2}
          errors={errorsOf(state, "note")}
        />
        <div className="st-decbtns" role="group" aria-label="Photo decision">
          <SubmitButton
            variant="primary"
            name="decision"
            value="publish"
            disabled={pending}
          >
            Approve the photo
          </SubmitButton>
          <SubmitButton
            variant="secondary"
            name="decision"
            value="reject"
            disabled={pending}
          >
            Reject the photo
          </SubmitButton>
        </div>
      </Stack>
    </form>
  );
}

export function DeterminationForm({
  attorney,
  jurisdiction,
  practiceAreas,
}: {
  readonly attorney: string;
  readonly jurisdiction: string;
  readonly practiceAreas: readonly Option[];
}) {
  const [state, formAction, pending] = useForm(recordDetermination);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <input type="hidden" name="jurisdiction_id" value={jurisdiction} />
        <SelectField
          id={`determination-${jurisdiction}-area`}
          name="practice_area_id"
          label="Practice area (optional)"
          defaultValue=""
          errors={errorsOf(state, "practice_area_id")}
        >
          <option value="">Whole jurisdiction</option>
          {practiceAreas.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Record eligibility determination
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

function ArtifactMessage({ state }: { readonly state: ArtifactAccessState }) {
  switch (state.status) {
    case "ready":
      return (
        <Alert tone="information" title="Download started" role="status">
          The download link works for one minute. To download the document again
          later, press the button again.
        </Alert>
      );
    case "not-found":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This document is not available within your current verification
          access.
        </Alert>
      );
    case "not-available":
    case "held":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This document cannot be opened at the moment.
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
        <Alert tone="warning" title="Not authorized" role="alert">
          Your current staff access does not cover this document.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Opening this document needs a sign-in confirmed with a code from your
          authenticator app. Reload this page to confirm it, then try again.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          The document could not be opened right now. Please try again later.
        </Alert>
      );
    default:
      return null;
  }
}

export function ArtifactDownload({ artifact }: { readonly artifact: string }) {
  const [state, formAction, pending] = useActionState(
    openArtifact,
    INITIAL_ARTIFACT_ACCESS,
  );
  useEffect(() => {
    if (state.status === "ready") {
      window.location.assign(state.url);
    }
  }, [state]);
  return (
    <form action={formAction}>
      <Stack>
        <input type="hidden" name="artifact" value={artifact} />
        <SubmitButton variant="tertiary" disabled={pending}>
          Download the source document
        </SubmitButton>
        <ArtifactMessage state={state} />
      </Stack>
    </form>
  );
}
