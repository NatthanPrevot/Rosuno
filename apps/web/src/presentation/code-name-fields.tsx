"use client";

// A name and the code made from it (DEV-001 release 4, pass 15a; UX plan
// package 5, "codes from names"). The person types the name; the code the
// form posts follows it in the shape the database accepts, shown and
// editable only under "Technical details" (opened when the proposed code
// does not fit, so the person can type one). Both fields keep their names,
// so the server reads and checks them exactly as before.

import { useState } from "react";

import { codeFromName, codeShapeOk, type CodeStyle } from "./code-labels.ts";
import { TextField, type FieldMessages } from "./design-system.tsx";

export function NameWithCode({
  idPrefix,
  nameLabel = "Name",
  nameHint,
  codeHint,
  codeCase,
  min,
  max,
  name,
  onName,
  proposed,
  nameField = "name",
  codeField = "code",
  nameErrors,
  codeErrors,
}: {
  readonly idPrefix: string;
  readonly nameLabel?: string;
  readonly nameHint?: string;
  readonly codeHint: string;
  readonly codeCase: CodeStyle;
  readonly min: number;
  readonly max: number;
  // A name chosen elsewhere (for example from a list) replaces the typed
  // one; onName reports typing back to its owner.
  readonly name?: string;
  readonly onName?: (name: string) => void;
  // A code that comes with a chosen name (a state's postal code) instead of
  // the one the name makes.
  readonly proposed?: string;
  // The posted field names; a null name field posts no name (only the code
  // is kept, as for a launch gate).
  readonly nameField?: string | null;
  readonly codeField?: string;
  readonly nameErrors?: FieldMessages;
  readonly codeErrors?: FieldMessages;
}) {
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const shown = name ?? typed;
  const value = code ?? proposed ?? codeFromName(shown, codeCase, max);
  const fits = codeShapeOk(value, codeCase, min, max);
  return (
    <>
      <TextField
        id={`${idPrefix}-name`}
        name={nameField ?? undefined}
        label={nameLabel}
        hint={nameHint}
        maxLength={120}
        required
        value={shown}
        onChange={(event) => {
          setTyped(event.currentTarget.value);
          onName?.(event.currentTarget.value);
        }}
        errors={nameErrors}
      />
      <details
        className="st-tech"
        open={
          (shown !== "" && !fits) || codeErrors !== undefined ? true : undefined
        }
      >
        <summary>Technical details</summary>
        <div className="st-tech-body">
          <TextField
            id={`${idPrefix}-code`}
            name={codeField}
            label="Code"
            hint={codeHint}
            maxLength={max}
            required
            value={value}
            onChange={(event) => setCode(event.currentTarget.value)}
            errors={codeErrors}
          />
          {shown === "" || fits ? null : (
            <p className="st-emd">
              The name doesn&apos;t make a code of this shape; type one.
            </p>
          )}
        </div>
      </details>
    </>
  );
}
