"use client";

// A calendar day in the viewer's own time zone that posts the exact UTC
// minute of one of its edges (DEV-001 release 5, pass 16c: the activity
// log's period, chosen in the reviewer's own days). The visible date field
// has no name, so only the hidden value is posted, under the field's name:
// the start of the chosen day ("start"), or the start of the day after it
// ("end", which the server reads as an excluded end, so the whole day is
// included). It starts from the value the page was opened with (posted
// unchanged until the reviewer changes the day), and the label names the
// viewer's zone once the browser knows it. Display and input only: the
// server reads and checks the value as before.

import { useEffect, useState } from "react";

import { TextField } from "./design-system.tsx";
import { localDayOf, utcEdgeOf, type DayEdge } from "./local-datetime.ts";
import { zoneAbbreviation } from "./local-time.tsx";

export function LocalDayField({
  id,
  name,
  label,
  edge,
  initial,
}: {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly edge: DayEdge;
  // The value the page was opened with (a UTC minute or a whole UTC day),
  // or an empty string.
  readonly initial: string;
}) {
  const [day, setDay] = useState("");
  const [posted, setPosted] = useState(initial);
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      setZone(zoneAbbreviation());
      setDay(localDayOf(initial, edge));
    } catch {
      // The field stays empty and unlabelled by zone.
    }
  }, [initial, edge]);
  return (
    <>
      <TextField
        id={id}
        type="date"
        label={zone === null ? label : `${label} (${zone})`}
        value={day}
        onChange={(event) => {
          const value = event.currentTarget.value;
          setDay(value);
          setPosted(value === "" ? "" : utcEdgeOf(value, edge));
        }}
      />
      <input type="hidden" name={name} value={posted} />
    </>
  );
}
