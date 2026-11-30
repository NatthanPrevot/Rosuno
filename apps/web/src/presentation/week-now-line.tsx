"use client";

// The calendar grid's "now" line (DEV-001 pass 7; PASS3 N-A3): drawn once
// the page is in the browser, at the current quarter hour of today's UTC
// column when today is in the week shown, with the fixed placement class of
// that row (no inline style). It reads the browser clock once, holds no
// timer, storage or network call, and renders nothing on the server.

import { useEffect, useState } from "react";

import { quarterOf } from "./week-grid.ts";

export function WeekNowLine({ dates }: { readonly dates: readonly string[] }) {
  const [row, setRow] = useState<number | null>(null);
  useEffect(() => {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    setRow(dates.includes(today) ? quarterOf(today, now) : null);
  }, [dates]);
  return row === null ? null : (
    <div className={`w-now q-t${row}`} aria-hidden="true">
      <span></span>
    </div>
  );
}
