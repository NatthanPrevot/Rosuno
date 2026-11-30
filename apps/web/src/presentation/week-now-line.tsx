"use client";

// The calendar grid's "now" line (DEV-001 pass 7; PASS3 N-A3): drawn once
// the page is in the browser, at the current quarter hour of today's UTC
// column when today is in the week shown, with the fixed placement class of
// that row (no inline style). It reads the browser clock once, holds no
// timer, storage or network call, and renders nothing on the server.
//
// DEV-001 pass 11: today and its quarter hour are those of the zone the grid
// is laid out in (UTC unless the page names the schedule's zone).

import { useEffect, useState } from "react";

import { zonedDateOf } from "../application/zone-clock.ts";
import { quarterOf } from "./week-grid.ts";

export function WeekNowLine({
  dates,
  zone = "UTC",
}: {
  readonly dates: readonly string[];
  readonly zone?: string;
}) {
  const [row, setRow] = useState<number | null>(null);
  useEffect(() => {
    const now = Date.now();
    const today = zonedDateOf(now, zone);
    setRow(
      today !== null && dates.includes(today)
        ? quarterOf(today, now, zone)
        : null,
    );
  }, [dates, zone]);
  return row === null ? null : (
    <div className={`w-now q-t${row}`} aria-hidden="true">
      <span></span>
    </div>
  );
}
