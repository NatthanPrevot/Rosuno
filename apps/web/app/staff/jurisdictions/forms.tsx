"use client";

// Jurisdiction configuration forms (MVP-001 S1).
//
// A new jurisdiction starts unsupported. A lifecycle change carries back the
// record version the page showed; LIVE is decided by the database from the
// launch gates and the human launch authorization, never by this form.
//
// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT 4.5 and S5): "Add a
// jurisdiction" picks a state, the District of Columbia or a territory from
// a searchable list of factual names and USPS codes (a typing aid: it fills
// the name, the region type and the code, and nothing exists until staff
// save), the region type is a choice, and the code is made from the pick or
// the name and shown only under Technical details (the same check as
// before). A service area's code comes from its name, and its dates are
// chosen in the viewer's own time and posted in UTC as before.

import { useState } from "react";

import {
  REGION_TYPES,
  searchRegions,
  type UsRegion,
} from "../../../src/presentation/code-labels.ts";
import { NameWithCode } from "../../../src/presentation/code-name-fields.tsx";
import {
  Cluster,
  SelectField,
  Stack,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import { LocalDateTimeField } from "../../../src/presentation/local-datetime-field.tsx";
import { LIFECYCLE_LABELS } from "../../../src/presentation/staff-configuration-labels.ts";
import {
  ADD_MISSING_JURISDICTIONS_INTENT,
  type LifecycleState,
} from "../../../src/application/staff-configuration.ts";
import {
  addAllUsStatesAction,
  changeJurisdictionLifecycleAction,
  createJurisdictionAction,
  createServiceAreaAction,
} from "../actions.ts";
import { errorsOf, Outcome, useConfigurationAction } from "../outcome.tsx";

const JURISDICTION_CODE_HINT =
  "2 to 32 capital letters, digits, or underscores, starting with a letter. Made from the pick or the name.";

// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01:
// licences from all 50 states): one action that adds every state and the
// District of Columbia not here yet, each as not supported through the same
// staff jurisdiction write (audited by the database); repeating it adds
// nothing more. Nothing launches: attorneys can record licences there.
export function AddAllUsStatesForm() {
  const [state, formAction, pending] =
    useConfigurationAction(addAllUsStatesAction);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input
          type="hidden"
          name={ADD_MISSING_JURISDICTIONS_INTENT.field}
          value={ADD_MISSING_JURISDICTIONS_INTENT.value}
        />
        <p className="sm muted">
          Adds each of the 50 states and the District of Columbia that
          isn&apos;t listed yet, as not supported. Attorneys can then record
          licences there; nothing is launched.
        </p>
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Add all US states
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function CreateJurisdictionForm() {
  const [state, formAction, pending] = useConfigurationAction(
    createJurisdictionAction,
  );
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<UsRegion | null>(null);
  const [name, setName] = useState("");
  const [regionType, setRegionType] = useState("");
  const matches = searchRegions(query).slice(0, 8);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <div className="st-pick">
          <TextField
            id="jurisdiction-search"
            type="search"
            label="Find a state or territory"
            hint="Names and postal codes of the US states, the District of Columbia and the territories. Picking one only fills the form."
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <ul className="st-picklist" aria-label="States and territories">
            {matches.map((region) => (
              <li key={region.code}>
                <button
                  type="button"
                  className={
                    picked?.code === region.code
                      ? "st-pickopt on"
                      : "st-pickopt"
                  }
                  aria-pressed={picked?.code === region.code}
                  onClick={() => {
                    setPicked(region);
                    setName(region.name);
                    setRegionType(region.type);
                  }}
                >
                  <span>{region.name}</span>
                  <span className="st-pickcode">{region.code}</span>
                </button>
              </li>
            ))}
            {matches.length === 0 ? (
              <li className="st-emd">
                No state or territory matches. Type the name below.
              </li>
            ) : null}
          </ul>
        </div>
        <NameWithCode
          key={picked?.code ?? "typed"}
          idPrefix="jurisdiction"
          codeHint={JURISDICTION_CODE_HINT}
          codeCase="upper"
          min={2}
          max={32}
          name={name}
          onName={(typed) => {
            setName(typed);
            if (picked !== null && typed !== picked.name) {
              setPicked(null);
            }
          }}
          proposed={picked?.code}
          nameErrors={errorsOf(state, "name")}
          codeErrors={errorsOf(state, "code")}
        />
        <SelectField
          id="jurisdiction-region-type"
          name="region_type"
          label="Region type"
          value={regionType}
          onChange={(event) => setRegionType(event.currentTarget.value)}
          required
          errors={errorsOf(state, "region_type")}
        >
          <option value="">Choose a region type</option>
          {REGION_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </SelectField>
        <p className="st-note">
          A new jurisdiction starts as not supported. Nothing goes live until
          its launch gates pass and a launch is authorized.
        </p>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Add jurisdiction
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function LifecycleForm({
  jurisdiction,
  expectedUpdatedAt,
  targets,
}: {
  readonly jurisdiction: string;
  readonly expectedUpdatedAt: string;
  readonly targets: readonly LifecycleState[];
}) {
  const [state, formAction, pending] = useConfigurationAction(
    changeJurisdictionLifecycleAction,
  );
  return (
    <form action={formAction} onReset={keepEntries(["target_state"])}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="jurisdiction" value={jurisdiction} />
        <input
          type="hidden"
          name="expected_updated_at"
          value={expectedUpdatedAt}
        />
        <SelectField
          id={`lifecycle-${jurisdiction}`}
          name="target_state"
          label="New lifecycle state"
          hint="Live needs every required launch gate passed and an active launch authorization."
          defaultValue=""
          required
          errors={errorsOf(state, "target_state")}
        >
          <option value="">Choose a state</option>
          {targets.map((target) => (
            <option key={target} value={target}>
              {LIFECYCLE_LABELS[target].label}
            </option>
          ))}
        </SelectField>
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Change lifecycle state
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function ServiceAreaForm({
  jurisdiction,
}: {
  readonly jurisdiction: string;
}) {
  const [state, formAction, pending] = useConfigurationAction(
    createServiceAreaAction,
  );
  const prefix = `service-area-${jurisdiction}`;
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="jurisdiction" value={jurisdiction} />
        <NameWithCode
          idPrefix={prefix}
          codeHint="2 to 64 capital letters, digits, or underscores, starting with a letter. Made from the name."
          codeCase="upper"
          min={2}
          max={64}
          nameErrors={errorsOf(state, "name")}
          codeErrors={errorsOf(state, "code")}
        />
        <LocalDateTimeField
          id={`${prefix}-from`}
          name="active_from"
          label="Active from"
          required
          errors={errorsOf(state, "active_from")}
        />
        <LocalDateTimeField
          id={`${prefix}-until`}
          name="active_until"
          label="Active until (optional)"
          errors={errorsOf(state, "active_until")}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Add service area
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
