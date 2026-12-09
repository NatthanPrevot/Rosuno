// DEV-001: marketplace analytics (staff_marketplace_analytics) reader and
// resolver. Synthetic rows only.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  ANALYTICS_DIMENSIONS,
  analyticsWindowOf,
  readMarketplaceAnalytics,
} from "../src/application/operations-workspace.ts";

const rows = () =>
  Object.entries(ANALYTICS_DIMENSIONS).flatMap(([metric, list]) =>
    list.map((dimension, index) => ({ metric, dimension, value: index })),
  );

test("MA-1. the analytics rows read strictly: every metric's dimensions once, in order", () => {
  const read = readMarketplaceAnalytics(rows());
  assert.equal(read.requests_by_path.scheduled, 1);
  assert.equal(read.payments.charged_back, 12);
  assert.equal(readMarketplaceAnalytics(rows().slice(1)), null);
  assert.equal(readMarketplaceAnalytics([...rows(), rows()[0]]), null);
  assert.equal(readMarketplaceAnalytics(null), null);
  assert.equal(
    readMarketplaceAnalytics(rows().map((r) => ({ ...r, value: -1 }))),
    null,
  );
  assert.equal(
    readMarketplaceAnalytics(rows().map((r) => ({ ...r, extra: 1 }))),
    null,
  );
  assert.equal(
    readMarketplaceAnalytics([{ metric: "x", dimension: "y", value: 1 }]),
    null,
  );
});

test("MA-2. the window is 7, 30 or 90 days and defaults to 30", () => {
  assert.equal(analyticsWindowOf("7"), 7);
  assert.equal(analyticsWindowOf(["90", "7"]), 90);
  for (const bad of [undefined, "", "1", "30; drop", "-7", null, {}]) {
    assert.equal(analyticsWindowOf(bad), 30);
  }
});

test("MA-3. the migration answers counts only, behind the view_operations grant, to authenticated alone", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261228020000_dev_001_marketplace_analytics.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(sql, /has_staff_capability\('view_operations', null, false\)/);
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = pg_catalog, pg_temp/);
  assert.match(
    sql,
    /revoke all on function public\.staff_marketplace_analytics\(integer\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql,
    /grant execute on function public\.staff_marketplace_analytics\(integer\) to authenticated;/,
  );
  assert.doesNotMatch(sql, /review_text|client_message|email|display_name/);
});
