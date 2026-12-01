"use client";

// Attorney lifecycle panel (MVP-001 S11 pass 2).
//
// One form per offered intent (reinstate or remove), each posting the
// profile, the intent and the required staff note. The panel keeps one
// action state and stays mounted while the page re-renders, so the fixed
// message for the state its action returned stays visible after the stage
// changes (when the offered intents change). The server re-checks the
// caller's step-up, identity and capability, and the database decides again.
// DEV-001 release 4 (pass 15a): each intent confirms in the design's
// dialog, holding the required note, instead of an inline form.

import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_LIFECYCLE_STATE,
  MAX_STAFF_NOTE,
  type LifecycleActionState,
  type LifecycleIntent,
} from "../../../src/application/administration-workspace.ts";
import { ConfirmDialog } from "../../../src/presentation/confirm-dialog.tsx";
import {
  Alert,
  Stack,
  Text,
  TextAreaField,
} from "../../../src/presentation/design-system.tsx";
import {
  LIFECYCLE_INTENT_LABELS,
  LIFECYCLE_MESSAGES,
  messageOf,
  REMOVAL_NOTE,
} from "../../../src/presentation/operations-labels.ts";
import { changeAttorneyLifecycleAction } from "./actions.ts";

function Outcome({ state }: { readonly state: LifecycleActionState }) {
  const message = messageOf(state, LIFECYCLE_MESSAGES);
  return message === null ? null : (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "error" ? "alert" : "status"}
    >
      {message.body}
    </Alert>
  );
}

export function AttorneyLifecyclePanel({
  attorney,
  intents,
}: {
  readonly attorney: string;
  readonly intents: readonly LifecycleIntent[];
}) {
  const [state, action, pending] = useActionState<
    LifecycleActionState,
    FormData
  >(changeAttorneyLifecycleAction, INITIAL_LIFECYCLE_STATE);
  // DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S13): the record's actions
  // row; each intent opens the design's confirmation dialog with its
  // required staff note before anything is sent.
  const [open, setOpen] = useState<LifecycleIntent | null>(null);
  useEffect(() => {
    if (state.status !== "idle") {
      setOpen(null);
    }
  }, [state]);
  return (
    <Stack>
      <Outcome state={state} />
      {intents.length === 0 ? (
        <Text tone="muted">
          No lifecycle change is available at this stage.
        </Text>
      ) : (
        <div className="st-decbtns st-actrow">
          {intents.map((intent) => (
            <button
              key={intent}
              type="button"
              className={
                intent === "remove"
                  ? "btn btn-line btn-sm btn-decline"
                  : "btn btn-ink btn-sm"
              }
              disabled={pending}
              onClick={() => setOpen(intent)}
            >
              {LIFECYCLE_INTENT_LABELS[intent]}
            </button>
          ))}
        </div>
      )}
      {open === null ? null : (
        <form action={action}>
          <input type="hidden" name="attorney" value={attorney} />
          <input type="hidden" name="intent" value={open} />
          <ConfirmDialog
            id={`attorney-${open}-title`}
            title={`${LIFECYCLE_INTENT_LABELS[open]}?`}
            keepLabel="Keep the attorney as is"
            confirmLabel={LIFECYCLE_INTENT_LABELS[open]}
            onKeep={() => setOpen(null)}
            pending={pending}
            destructive={open === "remove"}
          >
            <Stack gap="tight">
              {open === "remove" ? (
                <Text size="small" tone="muted">
                  {REMOVAL_NOTE}
                </Text>
              ) : null}
              <TextAreaField
                id={`attorney-note-${open}`}
                name="note"
                label="Staff note"
                hint={`Required, at most ${MAX_STAFF_NOTE} characters. Kept on the audit record only.`}
                maxLength={MAX_STAFF_NOTE}
                required
              />
            </Stack>
          </ConfirmDialog>
        </form>
      )}
    </Stack>
  );
}
