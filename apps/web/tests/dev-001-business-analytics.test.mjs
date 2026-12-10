// DEV-001: business analytics (staff_business_analytics) reader and the
// migration's contract. Synthetic rows only.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { readBusinessAnalytics } from "../src/application/operations-workspace.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const day = (i) => `2026-12-${String(i + 1).padStart(2, "0")}`;
const row = (section, period, dimension, value, detail = null) => ({
  section,
  period,
  dimension,
  detail,
  value,
});
const counted = () =>
  [
    ["requests", ["total", "accepted", "declined", "expired", "cancelled"]],
    ["funnel", ["requested", "authorized", "accepted", "completed"]],
    ["retention", ["clients", "returning"]],
    ["attorneys", ["accepting"]],
  ].flatMap(([section, list]) =>
    ["current", "previous"].flatMap((period) =>
      list.map((d, i) => row(section, period, d, i + 1)),
    ),
  );
const trends = (days) =>
  ["trend_requests", "trend_completed"].flatMap((section) =>
    Array.from({ length: days }, (_, i) => row(section, "trend", day(i), i)),
  );
// The database's series runs from the day the window starts on through
// today: the window's days plus one.
const base = (days = 8) => [
  ...counted(),
  ...trends(days),
  row("by_jurisdiction", "current", ID, 3, "Ontario"),
  row("jurisdiction_option", "now", ID, 0, "Ontario"),
];

test("BA-1. the rows read strictly, finance only when it is present", () => {
  const plain = readBusinessAnalytics(base(), 7);
  assert.equal(plain.sections.requests.current.total, 1);
  assert.equal(plain.sections.funnel.previous.completed, 4);
  assert.equal(plain.requestsTrend.length, 8);
  assert.equal(plain.byJurisdiction[0].name, "Ontario");
  assert.equal(plain.finance, null);
  const rich = readBusinessAnalytics(
    [
      ...base(),
      row("finance_captured", "current", "CAD", 9000),
      row("finance_captured", "previous", "CAD", 4500),
      row("finance_captured", "current", "USD", 100),
      row("trend_captured", "trend", "CAD", 9000, day(0)),
    ],
    7,
  );
  assert.deepEqual(Object.keys(rich.finance).sort(), ["CAD", "USD"]);
  assert.equal(rich.finance.CAD.current.captured, 9000);
  assert.equal(rich.finance.CAD.trend.length, 1);
});

test("BA-2. anything unexpected makes the whole read unavailable", () => {
  assert.equal(readBusinessAnalytics(null, 7), null);
  assert.equal(readBusinessAnalytics(base().slice(1), 7), null);
  assert.equal(readBusinessAnalytics(base(30), 7), null);
  assert.equal(readBusinessAnalytics(base(7), 7), null);
  for (const bad of [
    row("requests", "current", "total", -1),
    row("requests", "now", "total", 1),
    row("requests", "current", "mystery", 1),
    row("mystery", "current", "total", 1),
    row("trend_requests", "trend", "not-a-date", 1),
    row("by_jurisdiction", "current", "not-an-id", 1, "x"),
    row("finance_captured", "current", "cad", 1),
    row("finance_captured", "current", "CAD", 1.5),
    { ...row("requests", "current", "total", 1), extra: 1 },
  ]) {
    assert.equal(readBusinessAnalytics([...base(), bad], 7), null);
  }
});

test("BA-3. the migration is gated, definer-pinned, and callable by authenticated alone", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261229030000_dev_001_business_analytics.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(sql, /has_staff_capability\('view_operations', null, false\)/);
  assert.match(
    sql,
    /has_staff_capability\('manage_financial_operations', null, false\)/,
  );
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = pg_catalog, pg_temp/);
  assert.match(
    sql,
    /revoke all on function public\.staff_business_analytics\(integer, uuid, text\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql,
    /grant execute on function public\.staff_business_analytics\(integer, uuid, text\) to authenticated;/,
  );
});

test("BA-4. the chart is a client component: it is given data, never a function", async () => {
  const { readFileSync } = await import("node:fs");
  const chart = readFileSync(
    new URL("../app/staff/analytics/trend-chart.tsx", import.meta.url),
    "utf8",
  );
  const section = readFileSync(
    new URL("../app/staff/analytics/business-section.tsx", import.meta.url),
    "utf8",
  );
  assert.match(chart, /^"use client";/);
  assert.doesNotMatch(chart, /readonly \w+\?: \(.*\) =>/);
  assert.doesNotMatch(section, /format=\{/);
});

test("BA-5. a forward migration counts a payment only where a capture matched", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261231020000_dev_001_business_analytics_payment_count.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    sql,
    /create or replace function public\.staff_business_analytics/,
  );
  assert.match(sql, /case when x\.currency is null then 0 else 1 end/);
  assert.match(
    sql,
    /revoke all on function public\.staff_business_analytics\(integer, uuid, text\)/,
  );
  assert.match(
    sql,
    /grant execute on function public\.staff_business_analytics\(integer, uuid, text\) to authenticated/,
  );
  const original = readFileSync(
    new URL(
      "../../../supabase/migrations/20261229030000_dev_001_business_analytics.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(original, /else 1 end\), 0\)::bigint/);
});
