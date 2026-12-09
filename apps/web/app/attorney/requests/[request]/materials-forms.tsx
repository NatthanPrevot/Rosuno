"use client";

// The attorney's view of a client's booking materials on one accepted
// Request (DEV-001): the attestation the platform requires, and opening the
// voice memo and documents. The server decides every time (the Request is the
// attorney's own and accepted, the platform's disclosure switch is set, the
// attestation is in force); the database audits each opening.

import { useActionState } from "react";

import {
  INITIAL_ACCESS_STATE,
  INITIAL_ATTEST_STATE,
} from "../../../../src/application/request-materials.ts";
import {
  Alert,
  Cluster,
  SubmitButton,
  Stack,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  attestMaterialsAction,
  openMaterialAction,
} from "../materials-actions.ts";

export function AttestForm({
  requestId,
  version,
}: {
  readonly requestId: string;
  readonly version: string;
}) {
  const [state, action, pending] = useActionState(
    attestMaterialsAction,
    INITIAL_ATTEST_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        {state.status === "idle" || state.status === "attested" ? null : (
          <Alert tone="warning" title="Not recorded" role="alert">
            {state.status === "unavailable-now"
              ? "The platform’s confirmation changed or is not enabled. Refresh this page."
              : "Your confirmation could not be recorded. Try again in a moment."}
          </Alert>
        )}
        <input type="hidden" name="request" value={requestId} />
        <input type="hidden" name="version" value={version} />
        <label className="row l-g10">
          <input type="checkbox" name="confirm" value="yes" required />
          <span className="sm">
            {`I give the confirmation the platform requires before showing a client’s materials (version ${version}).`}
          </span>
        </label>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Record confirmation
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function OpenMaterial({
  requestId,
  resourceId,
  kind,
  label,
}: {
  readonly requestId: string;
  readonly resourceId: string;
  readonly kind: "voice_memo" | "intake_document";
  readonly label: string;
}) {
  const [state, action, pending] = useActionState(
    openMaterialAction,
    INITIAL_ACCESS_STATE,
  );
  return (
    <form action={action}>
      <input type="hidden" name="request" value={requestId} />
      <input type="hidden" name="resource" value={resourceId} />
      <input type="hidden" name="kind" value={kind} />
      <Cluster>
        <Text>{label}</Text>
        {state.status === "ready" ? (
          <a className="link sm" href={state.url}>
            {kind === "voice_memo" ? "Play" : "Download"}
          </a>
        ) : (
          <SubmitButton variant="secondary" disabled={pending}>
            {kind === "voice_memo" ? "Listen" : "Open"}
          </SubmitButton>
        )}
      </Cluster>
      {state.status === "idle" || state.status === "ready" ? null : (
        <Alert tone="warning" title="Can’t open this now" role="status">
          Try again in a moment.
        </Alert>
      )}
    </form>
  );
}
