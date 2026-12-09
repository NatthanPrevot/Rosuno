"use client";

// The switch for attorney access to a client's booking materials (DEV-001).
// The version code names the attorney confirmation text the platform has in
// force; its wording is set outside this application. The server decides
// again who may change it.

import { useActionState } from "react";

import { INITIAL_DISCLOSURE_STATE } from "../../../src/application/request-materials.ts";
import {
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { setMaterialDisclosureAction } from "./disclosure-actions.ts";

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
