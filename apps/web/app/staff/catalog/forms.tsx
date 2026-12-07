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
// DEV-001 release 4 (pass 15a; UX plan package 5): a new practice area's
// code is made from its name (shown under Technical details, same check), and
// subcategories are typed as tokens, each sent as its own existing creation.
//
// DEV-001 pass 7 (PASS6-SPEC §1.3): a practice area's home page text, the
// one-line summary and up to four example situations the home page's legal
// issue explorer shows. It carries back the version the page showed (none
// before the first save); every field may be left empty.

import { useState, useTransition } from "react";

import {
  INITIAL_CONFIGURATION_STATE,
  type ConfigurationActionState,
} from "../../../src/application/staff-configuration.ts";
import { codeFromName } from "../../../src/presentation/code-labels.ts";
import { NameWithCode } from "../../../src/presentation/code-name-fields.tsx";
import {
  Button,
  Cluster,
  Stack,
  SubmitButton,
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

const AREA_CODE_HINT =
  "2 to 64 lowercase letters, digits, or underscores, starting with a letter. Made from the name.";

export function CreatePracticeAreaForm() {
  const [state, formAction, pending] = useConfigurationAction(
    createPracticeAreaAction,
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <NameWithCode
          idPrefix="practice-area"
          nameHint="As clients will read it, for example “Landlord & tenant”."
          codeHint={AREA_CODE_HINT}
          codeCase="lower"
          min={2}
          max={64}
          nameErrors={errorsOf(state, "name")}
          codeErrors={errorsOf(state, "code")}
        />
        <p className="st-note">
          A new practice area starts active. Add its focus items from its record
          once it is saved.
        </p>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Add practice area
          </SubmitButton>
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
          <SubmitButton variant="tertiary" disabled={pending}>
            {active ? "Make inactive" : "Make active"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

type Token = {
  readonly key: number;
  readonly name: string;
  readonly code: string;
  readonly approvalRequired: boolean;
  readonly state: ConfigurationActionState;
};

// DEV-001 release 4 (pass 15a; the design's subcategory token input): the
// names typed become tokens, each with its code (made from the name, under
// Technical details) and an "Approval required" switch; "Add" sends each
// token as its own existing subcategory creation, one after another, and
// shows each one's own answer (the server and the database decide each).
export function CreateSubcategoryForm({ area }: { readonly area: string }) {
  const [draft, setDraft] = useState("");
  const [tokens, setTokens] = useState<readonly Token[]>([]);
  const [next, setNext] = useState(1);
  const [pending, startTransition] = useTransition();
  const add = () => {
    const name = draft.trim();
    if (name === "" || tokens.some((t) => t.name === name)) {
      return;
    }
    setTokens([
      ...tokens,
      {
        key: next,
        name,
        code: codeFromName(name, "lower", 64),
        approvalRequired: false,
        state: INITIAL_CONFIGURATION_STATE,
      },
    ]);
    setNext(next + 1);
    setDraft("");
  };
  const update = (key: number, change: Partial<Token>) =>
    setTokens((list) =>
      list.map((token) =>
        token.key === key ? { ...token, ...change } : token,
      ),
    );
  const waiting = tokens.filter((token) => token.state.status !== "recorded");
  return (
    <div className="st-tokens">
      <div className="st-tokenadd">
        <TextField
          id={`subcategory-draft-${area}`}
          label="Focus items (subcategories)"
          hint="Type a name and press Enter or “Add to the list”."
          maxLength={120}
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-line btn-sm"
          onClick={add}
          disabled={draft.trim() === ""}
        >
          Add to the list
        </button>
      </div>
      {tokens.length === 0 ? null : (
        <ul className="st-tokenlist" aria-label="Focus items to add">
          {tokens.map((token) => (
            <li key={token.key} className="st-token">
              <div className="st-tokentop">
                <b>{token.name}</b>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={token.approvalRequired}
                    disabled={token.state.status === "recorded"}
                    onChange={(event) =>
                      update(token.key, {
                        approvalRequired: event.currentTarget.checked,
                      })
                    }
                  />
                  <span>Approval required</span>
                </label>
                {token.state.status === "recorded" ? (
                  <span className="pill ok">
                    <i />
                    Added
                  </span>
                ) : (
                  <button
                    type="button"
                    className="st-link"
                    onClick={() =>
                      setTokens((list) =>
                        list.filter((t) => t.key !== token.key),
                      )
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
              <details className="st-tech">
                <summary>Technical details</summary>
                <div className="st-tech-body">
                  <TextField
                    id={`subcategory-code-${area}-${token.key}`}
                    label="Code"
                    hint={AREA_CODE_HINT}
                    maxLength={64}
                    value={token.code}
                    disabled={token.state.status === "recorded"}
                    onChange={(event) =>
                      update(token.key, { code: event.currentTarget.value })
                    }
                    errors={errorsOf(token.state, "code")}
                  />
                </div>
              </details>
              {token.state.status === "recorded" ? null : (
                <Outcome state={token.state} />
              )}
            </li>
          ))}
        </ul>
      )}
      <Cluster>
        <Button
          variant="primary"
          type="button"
          disabled={pending || waiting.length === 0}
          onClick={() =>
            startTransition(async () => {
              for (const token of waiting) {
                const data = new FormData();
                data.set("practice_area", area);
                data.set("code", token.code);
                data.set("name", token.name);
                if (token.approvalRequired) {
                  data.set("approval_required", "true");
                }
                const answer = await createPracticeAreaSubcategoryAction(
                  INITIAL_CONFIGURATION_STATE,
                  data,
                );
                update(token.key, { state: answer });
              }
            })
          }
        >
          {waiting.length <= 1
            ? "Add subcategory"
            : `Add ${waiting.length} subcategories`}
        </Button>
      </Cluster>
    </div>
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
          <SubmitButton variant="tertiary" disabled={pending}>
            {change === "active"
              ? active
                ? "Switch off"
                : "Switch on"
              : approvalRequired
                ? "No approval needed"
                : "Require approval"}
          </SubmitButton>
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
          <SubmitButton variant="primary" disabled={pending}>
            Save home page text
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
