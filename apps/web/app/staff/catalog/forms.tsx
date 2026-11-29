"use client";

// Practice-area catalog forms (MVP-001 S1).
//
// A new practice area starts active. Making one inactive keeps it and its
// history; it can be made active again.
//
// DEV-001 pass 6: a practice area's subcategories (pass 5's catalogue
// functions). A new subcategory starts on; switching one off keeps it and
// its history. "Approval required" says whether an attorney's selection of
// it needs a verification decision. Each change carries back the version the
// page showed.

import {
  Button,
  Choice,
  Cluster,
  Stack,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import {
  changePracticeAreaSubcategoryAction,
  createPracticeAreaAction,
  createPracticeAreaSubcategoryAction,
  setPracticeAreaActiveAction,
} from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

export function CreatePracticeAreaForm() {
  const [state, formAction, pending] = useConfigurationAction(
    createPracticeAreaAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["code", "name"])}>
      <Stack>
        <Outcome state={state} />
        <TextField
          id="practice-area-code"
          name="code"
          label="Code"
          hint="2 to 64 lowercase letters, digits, or underscores, starting with a letter."
          maxLength={64}
          required
          errors={errorsOf(state, "code")}
        />
        <TextField
          id="practice-area-name"
          name="name"
          label="Name"
          maxLength={120}
          required
          errors={errorsOf(state, "name")}
        />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Add practice area
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function PracticeAreaActivityForm({
  area,
  active,
}: {
  readonly area: string;
  readonly active: boolean;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    setPracticeAreaActiveAction,
  );
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="practice_area" value={area} />
        <input type="hidden" name="active" value={active ? "false" : "true"} />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            {active ? "Make inactive" : "Make active"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function CreateSubcategoryForm({ area }: { readonly area: string }) {
  const [state, formAction, pending] = useConfigurationAction(
    createPracticeAreaSubcategoryAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["code", "name"])}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="practice_area" value={area} />
        <TextField
          id={`subcategory-code-${area}`}
          name="code"
          label="Code"
          hint="2 to 64 lowercase letters, digits, or underscores, starting with a letter."
          maxLength={64}
          required
          errors={errorsOf(state, "code")}
        />
        <TextField
          id={`subcategory-name-${area}`}
          name="name"
          label="Name"
          maxLength={120}
          required
          errors={errorsOf(state, "name")}
        />
        <Choice
          type="checkbox"
          name="approval_required"
          value="true"
          label="Approval required"
          hint="An attorney's selection of this subcategory needs a verification decision."
        />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Add subcategory
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// One change of one subcategory: switch it on or off, or change whether it
// needs approval; the other value is sent back unchanged.
export function SubcategoryChangeForm({
  subcategory,
  updatedAt,
  active,
  approvalRequired,
  change,
}: {
  readonly subcategory: string;
  readonly updatedAt: string;
  readonly active: boolean;
  readonly approvalRequired: boolean;
  readonly change: "active" | "approval";
}) {
  const [state, formAction, pending] = useConfigurationAction(
    changePracticeAreaSubcategoryAction,
  );
  const nextActive = change === "active" ? !active : active;
  const nextApproval =
    change === "approval" ? !approvalRequired : approvalRequired;
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="subcategory" value={subcategory} />
        <input type="hidden" name="expected_updated_at" value={updatedAt} />
        <input type="hidden" name="active" value={String(nextActive)} />
        <input
          type="hidden"
          name="approval_required"
          value={String(nextApproval)}
        />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            {change === "active"
              ? active
                ? "Switch off"
                : "Switch on"
              : approvalRequired
                ? "No approval needed"
                : "Require approval"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}
