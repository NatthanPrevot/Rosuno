"use client";

// Rows grouped under the day they belong to, in the viewer's own zone
// (DEV-001 pass 10; PASS3 T0-3: the attorney's Consultations list).
//
// The caller's server read gives each row its instant (or none, for a row
// without a booked time) and renders the row itself; this only groups
// consecutive rows of one day, in the read's own order, under that day's
// heading. On the server and the browser's first render the days are the
// UTC ones (so hydration always matches); after hydration, the viewer's.
// Display only: nothing is stored, sent or decided here.

import { Fragment, useEffect, useState, type ReactNode } from "react";

import { useViewerZone } from "./local-time.tsx";

export type DayGroupRow = {
  readonly key: string;
  // The row's instant, or null (grouped under the undated label).
  readonly at: string | null;
  readonly row: ReactNode;
};

function dayLabelOf(at: string, timeZone: string | undefined): string {
  const instant = new Date(at);
  return Number.isNaN(instant.getTime())
    ? at
    : new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
      }).format(instant);
}

export function LocalDayGroups({
  rows,
  undatedLabel,
}: {
  readonly rows: readonly DayGroupRow[];
  readonly undatedLabel: string;
}) {
  // DEV-001 release 6 staging fixes (F6): the viewer's chosen zone (an
  // attorney's preferred time zone), else the browser's own.
  const viewer = useViewerZone();
  const [zone, setZone] = useState<string | undefined>("UTC");
  useEffect(() => {
    try {
      dayLabelOf(new Date(0).toISOString(), viewer);
      setZone(viewer);
    } catch {
      // The UTC days stay.
    }
  }, [viewer]);
  const groups: { label: string; rows: DayGroupRow[] }[] = [];
  for (const row of rows) {
    const label = row.at === null ? undatedLabel : dayLabelOf(row.at, zone);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.label === label) {
      last.rows.push(row);
    } else {
      groups.push({ label, rows: [row] });
    }
  }
  return (
    <div className="w-clist">
      {groups.map((group, index) => (
        <section
          className="w-cgrp"
          key={`${group.label}-${index}`}
          aria-label={group.label}
        >
          <h2 className="w-gh">{group.label}</h2>
          <div className="w-box w-crs">
            {group.rows.map((row) => (
              <Fragment key={row.key}>{row.row}</Fragment>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
