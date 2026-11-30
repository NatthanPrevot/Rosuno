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
//
// DEV-001 pass 7 (PASS6-SPEC §1.3): a practice area's home page text, the
// one-line summary and up to four example situations the home page's legal
// issue explorer shows. It carries back the version the page showed (none
// before the first save); every field may be left empty.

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
  setPracticeAreaPresentationAction,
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

const EXAMPLE_FIELDS = Object.freeze([1, 2, 3, 4] as const);

export function PresentationForm({
  area,
  summary,
  examples,
  updatedAt,
}: {
  readonly area: string;
  readonly summary: string | null;
  readonly examples: readonly string[];
  readonly updatedAt: string | null;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    setPracticeAreaPresentationAction,
  );
  return (
    <form
      action={formAction}
      onReset={keepEntries([
        "summary",
        ...EXAMPLE_FIELDS.map((n) => `example_${n}`),
      ])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="practice_area" value={area} />
        <input
          type="hidden"
          name="expected_updated_at"
          value={updatedAt ?? ""}
        />
        <TextField
          id={`presentation-summary-${area}`}
          name="summary"
          label="Summary"
          hint="One line shown under the practice area on the home page, up to 120 characters. Optional."
          maxLength={120}
          defaultValue={summary ?? ""}
          errors={errorsOf(state, "summary")}
        />
        {EXAMPLE_FIELDS.map((n) => (
          <TextField
            key={n}
            id={`presentation-example-${n}-${area}`}
            name={`example_${n}`}
            label={`Example situation ${n}`}
            hint={
              n === 1
                ? "A situation in a client's own words, 3 to 120 characters. Optional."
                : undefined
            }
            maxLength={120}
            defaultValue={examples[n - 1] ?? ""}
            errors={errorsOf(state, `example_${n}`)}
          />
        ))}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Save home page text
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}
