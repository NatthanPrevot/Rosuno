"use client";

// Staff capability forms (MVP-001 S1).
//
// A grant names the staff member it is for; the grantor is always the
// caller, as the database records it, and nobody grants themselves a
// capability. A grant changes only by recording its revocation once.
//
// DEV-001 release 4 (pass 15b; HOSTED-UX-AUDIT S9; UX plan package 6): the
// words say "permission" (the codes are unchanged and posted as before);
// the picker lists each permission by its plain name only; the expiry is
// chosen in the viewer's own time and posted in UTC; revoking first asks
// for confirmation in a dialog, then posts the same one field.

import { useState } from "react";

import {
  GLOBAL_SCOPE,
  type Option,
} from "../../../src/application/staff-configuration.ts";
import {
  Button,
  Cluster,
  Dialog,
  DialogActions,
  DialogBody,
  DialogDismissal,
  SelectField,
  Stack,
  SubmitButton,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import { LocalDateTimeField } from "../../../src/presentation/local-datetime-field.tsx";
import { grantCapabilityAction, revokeCapabilityAction } from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

export function GrantCapabilityForm({
  member,
  capabilities,
  jurisdictions,
}: {
  readonly member: string;
  readonly capabilities: readonly Option[];
  readonly jurisdictions: readonly Option[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    grantCapabilityAction,
  );
  const prefix = `grant-${member}`;
  return (
    <form
      action={formAction}
      onReset={keepEntries(["capability_code", "scope", "expires_at"])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="member" value={member} />
        <SelectField
          id={`${prefix}-capability`}
          name="capability_code"
          label="Permission"
          defaultValue=""
          required
          errors={errorsOf(state, "capability_code")}
        >
          <option value="">Choose a permission</option>
          {capabilities.map((capability) => (
            <option key={capability.value} value={capability.value}>
              {capability.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          id={`${prefix}-scope`}
          name="scope"
          label="Scope"
          defaultValue=""
          required
          errors={errorsOf(state, "scope")}
        >
          <option value="">Choose a scope</option>
          <option value={GLOBAL_SCOPE}>All jurisdictions</option>
          {jurisdictions.map((jurisdiction) => (
            <option key={jurisdiction.value} value={jurisdiction.value}>
              {jurisdiction.label}
            </option>
          ))}
        </SelectField>
        <LocalDateTimeField
          id={`${prefix}-expires`}
          name="expires_at"
          label="Expires (optional)"
          hint="Leave empty for a permission that does not expire."
          errors={errorsOf(state, "expires_at")}
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Grant permission
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function RevokeCapabilityForm({
  grant,
  permission,
  member,
}: {
  readonly grant: string;
  // The permission's plain name and the staff member's name, for the
  // confirmation's words only.
  readonly permission: string;
  readonly member: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    revokeCapabilityAction,
  );
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="grant" value={grant} />
        {confirming ? (
          <Dialog
            id={`revoke-${grant}`}
            title="Revoke this permission?"
            titleAs="h4"
            presentation="inline"
            open
          >
            <DialogBody>
              <Text>
                {`${member} loses “${permission}” at once. The revocation is recorded in the activity log and can't be undone; a new grant would be needed.`}
              </Text>
            </DialogBody>
            <DialogActions>
              <SubmitButton variant="primary" disabled={pending}>
                Revoke permission
              </SubmitButton>
            </DialogActions>
            <DialogDismissal>
              <Button variant="tertiary" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </DialogDismissal>
          </Dialog>
        ) : (
          <Cluster>
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => setConfirming(true)}
            >
              Revoke…
            </Button>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}
