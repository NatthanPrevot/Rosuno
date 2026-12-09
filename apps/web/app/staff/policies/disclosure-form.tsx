"use client";

// The switch for attorney access to a client's booking materials (DEV-001).
// The version code names the attorney confirmation text the platform has in
// force; its wording is set outside this application. The server decides
// again who may change it.

import { useActionState } from "react";

import {
  INITIAL_DISCLOSURE_STATE,
  INITIAL_DOCUMENT_POLICY_STATE,
} from "../../../src/application/request-materials.ts";
import {
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  setDocumentPolicyAction,
  setMaterialDisclosureAction,
} from "./disclosure-actions.ts";

export function DisclosureForm({
  enabled,
  version,
}: {
  readonly enabled: boolean;
  readonly version: string | null;
}) {
  const [state, action, pending] = useActionState(
    setMaterialDisclosureAction,
    INITIAL_DISCLOSURE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        {state.status === "idle" ? null : state.status === "applied" ||
          state.status === "unchanged" ? (
          <Alert tone="success" title="Saved" role="status">
            {state.status === "applied"
              ? "The setting was changed."
              : "The setting was already as chosen."}
          </Alert>
        ) : (
          <Alert tone="warning" title="Not saved" role="alert">
            {state.status === "invalid"
              ? "Enter a confirmation version code of lowercase letters, digits, dots, dashes or underscores."
              : "The setting could not be changed. Check your access and try again."}
          </Alert>
        )}
        <input
          type="hidden"
          name="mode"
          value={enabled ? "disable" : "enable"}
        />
        {enabled ? null : (
          <TextField
            id="material-disclosure-version"
            name="version"
            label="Confirmation version code"
            hint="The code of the attorney confirmation text now in force."
            defaultValue={version ?? ""}
            required
          />
        )}
        <Cluster>
          <SubmitButton
            variant={enabled ? "secondary" : "primary"}
            disabled={pending}
          >
            {enabled ? "Turn off attorney access" : "Turn on attorney access"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// The limits on the documents a client may keep with one booking. The
// database holds the ceilings (20 documents, 1 MB each) and decides again.
export function DocumentPolicyForm({
  maxDocuments,
  maxKilobytes,
}: {
  readonly maxDocuments: number;
  readonly maxKilobytes: number;
}) {
  const [state, action, pending] = useActionState(
    setDocumentPolicyAction,
    INITIAL_DOCUMENT_POLICY_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        {state.status === "idle" ? null : state.status === "applied" ||
          state.status === "unchanged" ? (
          <Alert tone="success" title="Saved" role="status">
            {state.status === "applied"
              ? "The limits were changed. They apply to documents added from now on."
              : "The limits were already as chosen."}
          </Alert>
        ) : (
          <Alert tone="warning" title="Not saved" role="alert">
            {state.status === "invalid"
              ? "Choose 1 to 20 documents of 1 to 1000 KB each."
              : "The limits could not be changed. Check your access and try again."}
          </Alert>
        )}
        <TextField
          id="document-policy-count"
          name="maxDocuments"
          label="Documents per booking"
          hint="From 1 to 20."
          defaultValue={String(maxDocuments)}
          inputMode="numeric"
          required
        />
        <TextField
          id="document-policy-size"
          name="maxKilobytes"
          label="Largest document (KB)"
          hint="From 1 to 1000 KB; 1000 KB is the platform’s storage ceiling."
          defaultValue={String(maxKilobytes)}
          inputMode="numeric"
          required
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Save document limits
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
