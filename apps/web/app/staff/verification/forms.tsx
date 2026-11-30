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

import { useActionState, useEffect, useMemo, useState } from "react";

import {
  INITIAL_ARTIFACT_ACCESS,
  INITIAL_STAFF_STATE,
  type ArtifactAccessState,
  type LicenceStatusChoices,
  type ReviewIntent,
  type StaffActionState,
} from "../../../src/application/staff-verification.ts";
import type { SubjectKind } from "../../../src/application/professional-records.ts";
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
import {
  announcing,
  RecordedNotice,
} from "../../../src/presentation/recorded-notice.tsx";
import {
  changeStage,
  decidePhoto,
  openArtifact,
  recordDetermination,
  recordDiscipline,
  recordFinding,
  recordUnavailableSource,
} from "./actions.ts";

type Action = (
  previous: StaffActionState,
  formData: FormData,
) => Promise<StaffActionState>;

type Option = { readonly value: string; readonly label: string };

function errorsOf(state: StaffActionState, field: string) {
  return state.status === "invalid" ? state.fieldErrors[field] : undefined;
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

function EvidenceFields({
  prefix,
  state,
  document = false,
}: {
  readonly prefix: string;
  readonly state: StaffActionState;
  // MVP-001 S3: the form can attach the source document instead.
  readonly document?: boolean;
}) {
  return (
    <>
      <TextField
        id={`${prefix}-source-type`}
        name="source_type"
        label={
          document
            ? "Source type (unless you attach the document)"
            : "Source type"
        }
        hint="For example, the licensing authority's public register."
        maxLength={80}
        required={!document}
        errors={errorsOf(state, "source_type")}
      />
      <TextField
        id={`${prefix}-source-reference`}
        name="source_reference"
        label={
          document
            ? "Source reference (unless you attach the document)"
            : "Source reference"
        }
        hint="The record, entry, or document consulted at that source."
        maxLength={200}
        required={!document}
        errors={errorsOf(state, "source_reference")}
      />
      {document ? (
        <TextField
          id={`${prefix}-artifact`}
          name="artifact"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          label="Source document (optional)"
          hint="A PDF, PNG, or JPEG of at most 1 MB. When you attach it, leave the source type and reference empty: the document is the source."
          errors={errorsOf(state, "artifact")}
        />
      ) : null}
      <TextField
        id={`${prefix}-source-uri`}
        name="source_uri"
        type="url"
        label="Source address (optional, https)"
        maxLength={500}
        errors={errorsOf(state, "source_uri")}
      />
      <TextField
        id={`${prefix}-retrieved-at`}
        name="retrieved_at"
        type="datetime-local"
        label="Retrieved at (UTC)"
        required
        errors={errorsOf(state, "retrieved_at")}
      />
      <TextField
        id={`${prefix}-method`}
        name="verification_method"
        label="Method"
        hint="How the source was consulted, for example a direct register lookup."
        maxLength={80}
        required
        errors={errorsOf(state, "verification_method")}
      />
      <TextAreaField
        id={`${prefix}-summary`}
        name="evidence_summary"
        label="What the source showed"
        maxLength={2000}
        rows={4}
        required
        errors={errorsOf(state, "evidence_summary")}
      />
      <TextField
        id={`${prefix}-digest`}
        name="evidence_digest"
        label="Document digest (optional)"
        maxLength={128}
        errors={errorsOf(state, "evidence_digest")}
      />
      <FieldGroup
        id={`${prefix}-outcome`}
        legend="Does the source match the claim?"
      >
        <Choice
          type="radio"
          name="outcome"
          value="consistent"
          label="It matches the claim"
          required
        />
        <Choice
          type="radio"
          name="outcome"
          value="discrepancy"
          label="It shows a discrepancy"
        />
      </FieldGroup>
      {errorsOf(state, "outcome") === undefined ? null : (
        <Alert tone="error">{errorsOf(state, "outcome")?.[0]}</Alert>
      )}
    </>
  );
}

type RecordFormProps = {
  readonly kind: SubjectKind;
  readonly record: string;
};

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
          label="Status reported by the source"
          hint="No eligibility policy applies in this jurisdiction right now, so its statuses can't be listed. Type the status exactly as the source states it, or leave it empty if the source stated none."
          maxLength={40}
          errors={errorsOf(state, "observed_status")}
        />
        <p className="st-note">{UNLISTED_WARNING}</p>
      </>
    );
  }
  const qualifies = statuses.qualifying.includes(chosen);
  return (
    <>
      <SelectField
        id={`${prefix}-observed`}
        name="observed_status"
        label="Status reported by the source"
        hint="The status the source states, from the eligibility policy's lists. Choose “No status stated” only if the source stated none."
        value={chosen}
        onChange={(event) => setChosen(event.currentTarget.value)}
        errors={errorsOf(state, "observed_status")}
      >
        <option value="">No status stated by the source</option>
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
      {qualifies ? (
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

export function FindingForm({
  kind,
  record,
  statuses = null,
}: RecordFormProps & {
  // DEV-001 release 4: for a licence, the statuses the policy names.
  readonly statuses?: LicenceStatusChoices | null;
}) {
  const [state, formAction, pending] = useForm(recordFinding);
  const prefix = `finding-${record}`;
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="subject_kind" value={kind} />
        <input type="hidden" name="record" value={record} />
        <EvidenceFields prefix={prefix} state={state} document />
        {kind === "license" ? (
          <LicenceStatusField
            prefix={prefix}
            state={state}
            statuses={statuses}
          />
        ) : null}
        {kind === "discipline" ? (
          <>
            <TextField
              id={`${prefix}-discipline-status`}
              name="discipline_status"
              label="Current status reported by the source (optional)"
              maxLength={40}
              errors={errorsOf(state, "discipline_status")}
            />
            <TextField
              id={`${prefix}-resolved`}
              name="resolved_at"
              type="date"
              label="Resolved date (optional)"
              errors={errorsOf(state, "resolved_at")}
            />
          </>
        ) : null}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Record finding
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function SourceUnavailableForm({ kind, record }: RecordFormProps) {
  const [state, formAction, pending] = useForm(recordUnavailableSource);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="subject_kind" value={kind} />
        <input type="hidden" name="record" value={record} />
        <TextAreaField
          id={`unavailable-${record}`}
          name="note"
          label="What could not be consulted"
          hint="This is kept in the audit history only. It is not evidence and verifies nothing."
          maxLength={500}
          rows={3}
          required
          errors={errorsOf(state, "note")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Record source unavailable
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

type DisciplineFormProps = {
  readonly attorney: string;
  readonly jurisdictions: readonly Option[];
};

export function DisciplineForm({
  attorney,
  jurisdictions,
}: DisciplineFormProps) {
  const [state, formAction, pending] = useForm(recordDiscipline);
  const prefix = `discipline-${attorney}`;
  return (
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
        <TextField
          id={`${prefix}-reference`}
          name="external_reference"
          label="Regulator reference (optional)"
          maxLength={120}
          errors={errorsOf(state, "external_reference")}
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
        <TextField
          id={`${prefix}-status`}
          name="discipline_status"
          label="Status reported by the source"
          maxLength={40}
          required
          errors={errorsOf(state, "discipline_status")}
        />
        <EvidenceFields prefix={prefix} state={state} />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Record discipline finding
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

const INTENT_LABELS: Readonly<Record<ReviewIntent, string>> = {
  approve: "Approve the profile stage",
  request_information: "Return to the applicant for more information",
  suspend: "Suspend the profile",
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
};

export function StageForm({
  attorney,
  intent,
}: {
  readonly attorney: string;
  readonly intent: ReviewIntent;
}) {
  const [state, formAction, pending] = useForm(changeStage);
  const prefix = `stage-${intent}`;
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        {state.status === "recorded" ? (
          <p className="st-note" role="status">
            {`The attorney now sees: ${ATTORNEY_NOW_SEES[intent]}`}
          </p>
        ) : null}
        <input type="hidden" name="attorney" value={attorney} />
        <input type="hidden" name="intent" value={intent} />
        {intent === "request_information" ? (
          <TextAreaField
            id={`${prefix}-message`}
            name="message"
            label="Message to the applicant"
            hint="The applicant will see this message."
            maxLength={1000}
            rows={4}
            required
            errors={errorsOf(state, "message")}
          />
        ) : (
          <TextAreaField
            id={`${prefix}-note`}
            name="note"
            label="Staff note (optional, staff only)"
            maxLength={500}
            rows={3}
            errors={errorsOf(state, "note")}
          />
        )}
        <Cluster>
          <Button
            variant={intent === "approve" ? "primary" : "secondary"}
            type="submit"
            disabled={pending}
          >
            {INTENT_LABELS[intent]}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function PhotoReviewForm({
  attorney,
  photo,
  decision,
}: {
  readonly attorney: string;
  readonly photo: string;
  readonly decision: "publish" | "reject";
}) {
  const [state, formAction, pending] = useForm(decidePhoto);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="attorney" value={attorney} />
        <input type="hidden" name="photo" value={photo} />
        <input type="hidden" name="decision" value={decision} />
        <TextAreaField
          id={`photo-${decision}-note`}
          name="note"
          label="Staff note (optional, staff only)"
          maxLength={1000}
          rows={3}
          errors={errorsOf(state, "note")}
        />
        <Cluster>
          <Button
            variant={decision === "publish" ? "primary" : "secondary"}
            type="submit"
            disabled={pending}
          >
            {decision === "publish" ? "Approve the photo" : "Reject the photo"}
          </Button>
        </Cluster>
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
          <Button variant="secondary" type="submit" disabled={pending}>
            Record eligibility determination
          </Button>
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
        <Button variant="tertiary" type="submit" disabled={pending}>
          Download the source document
        </Button>
        <ArtifactMessage state={state} />
      </Stack>
    </form>
  );
}
