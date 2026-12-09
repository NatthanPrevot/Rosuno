// DEV-001 platform operational defaults: the selector's inheritance rule, as committed (structural; the behavior was
// proved on a disposable database: override wins, inheritance, no fallback for other types, conflict not resolved).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230010000_dev_001_platform_operational_defaults.sql",
    import.meta.url,
  ),
  "utf8",
);

test("PD-1. only the scheduling family inherits, and only for a call that names a jurisdiction", () => {
  assert.match(
    sql,
    /exit when v_count > 0\s+or not \(p_policy_type_code = 'scheduling' and p_jurisdiction_id is not null\)/,
  );
  assert.equal((sql.match(/p_policy_type_code = '/g) ?? []).length, 1);
});

test("PD-2. the fallback scope is jurisdiction and regulatory mode null, with the same predicates", () => {
  assert.match(sql, /case when v_try = 1 then p_jurisdiction_id end/);
  assert.match(sql, /case when v_try = 1 then p_regulatory_mode_id end/);
  assert.match(
    sql,
    /v\.development_only\s+and v\.status = 'draft'\s+and v_class in \('development', 'staging'\)/,
  );
});

test("PD-3. a conflict is never resolved silently, no row is inserted and no privilege changes", () => {
  assert.match(sql, /'policy_conflict'/);
  // The selector and the management read (everything before the overview).
  const selector = sql
    .slice(
      0,
      sql.indexOf(
        "create or replace function public.staff_platform_defaults_overview",
      ),
    )
    .replace(/^--.*$/gm, "");
  assert.doesNotMatch(selector, /\binsert into\b|\bgrant\b|\brevoke\b/i);
});

test("PD-7. the platform defaults overview is a staff read granted to authenticated only, writing nothing", () => {
  const overview = sql.slice(
    sql.indexOf(
      "create or replace function public.staff_platform_defaults_overview",
    ),
  );
  assert.match(
    overview,
    /has_staff_capability\('manage_policy_configuration', null, false\) is not true/,
  );
  assert.match(
    overview,
    /revoke all on function public\.staff_platform_defaults_overview\(\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    overview,
    /grant execute on function public\.staff_platform_defaults_overview\(\) to authenticated;/,
  );
  assert.doesNotMatch(
    overview.replace(/^--.*$/gm, ""),
    /\binsert into\b|\bupdate\b\s+public|\bdelete from\b/i,
  );
});

test("PD-4. the management read answers inherited without changing its other keys", () => {
  assert.match(sql, /'inherited', coalesce\(v_inherited, false\)/);
});

test("PD-5. a Talk Now price is shown held no longer than its payment plus response windows", () => {
  const page = readFileSync(
    new URL("../app/client/requests/new/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    page,
    /view\.path === "instant" && reservation !== null && responseWindow !== null\s+\? Math\.min\(validity, reservation \+ responseWindow\)/,
  );
  assert.match(page, /heldSeconds\(quote\.validitySeconds\)/);
  // A scheduled request is never shown held for the quote ceiling.
  assert.match(page, /held until your request is answered/);
});

test("PD-6. the management read reports consultation readiness through the gate's own predicate", () => {
  assert.match(
    sql,
    /'timing_ready', public\.consultation_timing_configured\(p_jurisdiction_id, clock_timestamp\(\)\)/,
  );
  const reader = readFileSync(
    new URL("../src/application/staff-catalogs.ts", import.meta.url),
    "utf8",
  );
  assert.match(reader, /timing_ready: raw/);
  assert.match(reader, /timingReady,\n/);
});
