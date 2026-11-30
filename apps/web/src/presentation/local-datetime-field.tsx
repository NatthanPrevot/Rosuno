"use client";

// A date-and-time field in the viewer's own time zone that posts UTC
// (DEV-001 release 4, pass 15a). The visible control has no name, so only
// the hidden UTC value is posted, under the field's name, exactly as the
// existing forms posted their "(UTC)" fields; the server reads and checks it
// as before. With "now", the field starts at the current minute (the
// reviewer can change it). The label names the viewer's zone once the
// browser knows it.

import { useEffect, useState } from "react";

import { TextField, type FieldMessages } from "./design-system.tsx";
import { localFieldOf, utcFieldOf } from "./local-datetime.ts";
import { zoneAbbreviation } from "./local-time.tsx";

export function LocalDateTimeField({
  id,
  name,
  label,
  hint,
  required = false,
  initial = null,
  errors,
  withSeconds = false,
}: {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly required?: boolean;
  // A stored instant to start from, "now" for the current minute, or null.
  readonly initial?: string | null;
  readonly errors?: FieldMessages;
  // DEV-001 release 4 (pass 15b): to the second, so a stored time with
  // seconds is shown and posted back unchanged.
  readonly withSeconds?: boolean;
}) {
  const [local, setLocal] = useState("");
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      setZone(zoneAbbreviation());
      if (initial === "now") {
        setLocal(localFieldOf(new Date().toISOString(), withSeconds));
      } else if (initial !== null) {
        setLocal(localFieldOf(initial, withSeconds));
      }
    } catch {
      // The field stays empty and unlabelled by zone.
    }
  }, [initial, withSeconds]);
  return (
    <>
      <TextField
        id={id}
        type="datetime-local"
        label={zone === null ? label : `${label} (${zone})`}
        hint={hint}
        required={required}
        step={withSeconds ? 1 : undefined}
        value={local}
        onChange={(event) => setLocal(event.currentTarget.value)}
        errors={errors}
      />
      <input type="hidden" name={name} value={utcFieldOf(local)} />
    </>
  );
}
