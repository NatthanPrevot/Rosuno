// DEV-001 release 6 staging fixes, disposable local PostgreSQL proof of
// migration 20261220010000_dev_001_staff_policy_selection_modes (synthetic
// data only; no hosted database is touched).
//
// Run: node apps/web/tests/dev-001-release6-staging-fixes-db-proof.mjs
// (PostgreSQL 16 binaries under /usr/lib/postgresql/16/bin). Prints one JSON
// report; exit 0 when every check passes and the cluster is removed.
//
// The defect found on hosted Staging: the staff jurisdiction page and its
// core-policy count asked the selector for every policy with no Regulatory
// Mode, so versions bound to the jurisdiction's development mode (payment
// flow, engagement, cancellation, refund) read "Not decided" and readiness
// stopped at 5 of 6; bookability was asked per jurisdiction although every
// runtime reader selects only the jurisdiction-neutral version.
//
// The proof applies every migration before this one, seeds synthetic
// jurisdictions (one with a single active mode, one with none, one with two),
// reads the staff document and overview with the earlier functions (the
// defect), applies the migration and reads them again; it also checks the
// functions' security settings, that nothing else (the launch gate) reads the
// helper, and, in a copy of the database recorded as production, that the
// helper never selects a development-only version.
//
// H1 (migration 20261220020000_dev_001_staff_batched_scope_reads): the staff
// policy, approvals and verification pages asked each jurisdiction's
// Regulatory Modes and a scoped staff member's scope one call per
// jurisdiction (about 600 calls a page with 52 jurisdictions). The proof
// checks that the two batched reads answer exactly what the per-jurisdiction
// functions answer for each jurisdiction, for a global and a
// jurisdiction-scoped holder, and nothing for a caller without the
// capability, at aal1 or for a non-staff account, with the same security
// settings.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertRegisteredLifecycle,
  assertTailThenRegistered,
} from "./migration-lifecycle.mjs";

const ENROLLED = (user) =>
  `do $enrolled$ begin perform set_config('rosuno.mfa_record', 'on', true); update public.users set mfa_enrolled_at = statement_timestamp() where id = '${user}'; end $enrolled$;`;

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54440;
const DB = "rosuno_dev001_release6_staging_fixes_proof";
const PRODUCTION_DB = "rosuno_dev001_release6_staging_fixes_production";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261219020000_dev_001_public_read_rate_limits.sql";
const OWN = "20261220010000_dev_001_staff_policy_selection_modes.sql";
const OWN_SHA256 =
  "e77799d7deaf4906d3c65b03a1c3c130ec22d7ee2f3f918e984356685a223a47";
const OWN_SEQUENCE = 123;
const OWN_DECISIONS = Object.freeze(["DEC-20261205-REFERENCE-CATALOGS"]);
// H1: the batched staff scope reads.
const BATCHED = "20261220020000_dev_001_staff_batched_scope_reads.sql";
const BATCHED_SHA256 =
  "bd535e99c9f36bfd298f7597f8a10bb7889ed8a93b1bbbbbcd2a3e578f714a3c";
const BATCHED_SEQUENCE = 124;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const POLICY_ORDER = Object.freeze([
  "eligibility:jurisdiction",
  "fee:jurisdiction",
  "fee:platform",
  "payment_flow:jurisdiction",
  "scheduling:jurisdiction",
  "bookability:platform",
  "referral:jurisdiction",
  "cancellation:jurisdiction",
  "refund:jurisdiction",
  "practice_area_request:jurisdiction",
  "practice_area_request:platform",
  "profile_photo:platform",
  "complaint:jurisdiction",
  "engagement:jurisdiction",
]);

const report = {
  proof:
    "DEV-001 release 6 staging fixes: staff policy selection as the marketplace resolves it, disposable local PostgreSQL proof",
  migrations: {},
  checks: [],
  cluster: {},
};
let state = null;
const started = Date.now();
const world = {};

// ---------------------------------------------------------------------------
// Cluster and one-shot psql
// ---------------------------------------------------------------------------

function unprivilegedIdentity() {
  if (process.getuid() !== 0) {
    return { uid: process.getuid(), gid: process.getgid(), spawn: {} };
  }
  const entry = fs
    .readFileSync("/etc/passwd", "utf8")
    .split("\n")
    .find((line) => line.startsWith("nobody:"));
  const fields = entry?.split(":") ?? [];
  if (fields[2] !== "65534" || fields[3] !== "65534") {
    throw new Error("no unprivileged nobody:65534 account to run PostgreSQL");
  }
  return { uid: 65534, gid: 65534, spawn: { uid: 65534, gid: 65534 } };
}

function childEnvironment() {
  return {
    PATH: "/usr/bin:/bin",
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
    HOME: "/",
  };
}

function run(tool, args, input) {
  return spawnSync(path.join(BIN, tool), args, {
    env: childEnvironment(),
    encoding: "utf8",
    input,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    cwd: state.tmp,
    ...state.identity.spawn,
  });
}

function psqlArgs(db) {
  return [
    "-X",
    "-q",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-v",
    "VERBOSITY=verbose",
    "-h",
    state.socketDir,
    "-p",
    String(PORT),
    "-U",
    "postgres",
    "-d",
    db,
  ];
}

function psql(script, db = DB) {
  return run("psql", psqlArgs(db), script);
}

function sql(script, db = DB) {
  const result = psql(script, db);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function sqlstateOf(text) {
  return /ERROR:\s+([0-9A-Z]{5}):/.exec(text ?? "")?.[1] ?? null;
}

function lit(value) {
  if (value === null || value === undefined) {
    return "null";
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

function sessionLines(role, sub, { aal = "aal1" } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
      `select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub, role, aal }))}, true) is not null;`,
    );
  }
  return lines;
}

// One statement as a request, in its own transaction (rolled back: these are
// reads): the last output line, or "ERROR <sqlstate>".
function as(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "rollback;",
      "",
    ].join("\n"),
  );
  if (result.status === 0) {
    const lines = result.stdout.trim().split("\n");
    return lines[lines.length - 1];
  }
  return `ERROR ${sqlstateOf(result.stderr)}`;
}

const uid = () => randomUUID();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const FIXTURE = `
create database ${DB} template template0 encoding 'UTF8' locale 'C';
\\connect ${DB}
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
create type auth.factor_status as enum ('unverified', 'verified');
create table auth.mfa_factors (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  friendly_name text,
  factor_type auth.factor_type not null,
  status auth.factor_status not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  aal text,
  created_at timestamptz not null default now()
);
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
create function public.rls_auto_enable() returns void language sql as $$ select $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
`;

const ROLES = `
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
`;

function startCluster() {
  const identity = unprivilegedIdentity();
  const tmp = fs.mkdtempSync(
    path.join(os.tmpdir(), "rosuno-dev-001-release6-staging-fixes-proof-"),
  );
  const socketDir = path.join(tmp, "socket");
  state = { identity, tmp, socketDir, started: false };
  fs.chmodSync(tmp, 0o700);
  fs.chownSync(tmp, identity.uid, identity.gid);
  fs.mkdirSync(socketDir, { mode: 0o700 });
  fs.chownSync(socketDir, identity.uid, identity.gid);
  const dataDir = path.join(tmp, "data");
  state.dataDir = dataDir;
  const init = run("initdb", [
    "-D",
    dataDir,
    "-U",
    "postgres",
    "--auth=trust",
    "--encoding=UTF8",
    "--locale=C",
    "--no-instructions",
    "--no-sync",
  ]);
  assert.equal(init.status, 0, init.stderr);
  fs.writeFileSync(path.join(dataDir, "pg_hba.conf"), "local all all trust\n");
  fs.appendFileSync(
    path.join(dataDir, "postgresql.conf"),
    [
      "",
      "listen_addresses = ''",
      `port = ${PORT}`,
      `unix_socket_directories = '${socketDir}'`,
      "unix_socket_permissions = 0700",
      "fsync = off",
      "timezone = 'UTC'",
      "max_connections = 40",
      "",
    ].join("\n"),
  );
  const start = run("pg_ctl", [
    "-D",
    dataDir,
    "-w",
    "-t",
    "60",
    "-s",
    "-l",
    path.join(tmp, "postgres.log"),
    "start",
  ]);
  assert.equal(start.status, 0, start.stderr);
  state.started = true;
  const settings = JSON.parse(
    sql(
      "select json_build_object('version', current_setting('server_version'), 'listen_addresses', current_setting('listen_addresses'), 'tcp', inet_server_addr() is not null)::text;",
      "postgres",
    ),
  );
  assert.equal(settings.listen_addresses, "");
  assert.equal(settings.tcp, false);
  report.cluster = { ...settings, postmaster_uid: identity.uid };
}

function teardown() {
  if (state === null) {
    return true;
  }
  if (state.started) {
    run("pg_ctl", [
      "-D",
      state.dataDir,
      "-w",
      "-t",
      "60",
      "-s",
      "-m",
      "fast",
      "stop",
    ]);
  }
  fs.rmSync(state.tmp, { recursive: true, force: true });
  return !fs.existsSync(state.tmp);
}

function migrationFiles() {
  return fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

function applyFile(file, db = DB) {
  const result = run(
    "psql",
    [
      "-X",
      "-q",
      "-v",
      "ON_ERROR_STOP=1",
      "-1",
      "-h",
      state.socketDir,
      "-p",
      String(PORT),
      "-U",
      "postgres",
      "-d",
      db,
    ],
    fs.readFileSync(path.join(MIGRATIONS, file), "utf8"),
  );
  assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  return [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map((m) => m[1]);
}

// The migration's order and registration.
function checkRegistration(files) {
  const read = (file) =>
    JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, file), "utf8"));
  const registered = read(
    "governance/migrations/reviewed-migrations.json",
  ).migrations;
  const program = read("governance/work-items/index.json").work_items.find(
    (item) => item.work_item_id === PROGRAM_WORK_ITEM,
  );
  const decisions = read("governance/decision-log.json").decisions;
  const at = files.indexOf(OWN);
  assert.ok(at > 0, `${OWN} is present`);
  assert.equal(files[at - 1], PREVIOUS_MIGRATION);
  const id = OWN.replace(/\.sql$/, "");
  const before = registered.find(
    (m) => m.migration_id === PREVIOUS_MIGRATION.replace(/\.sql$/, ""),
  );
  const row = registered.find(
    (m) => m.artifact_path === `supabase/migrations/${OWN}`,
  );
  assert.ok(row, `${OWN} is registered`);
  assert.equal(row.migration_id, id);
  assert.equal(row.migration_kind, "product");
  assert.equal(row.sequence, before.sequence + 1);
  assert.equal(row.sequence, OWN_SEQUENCE);
  assert.deepEqual(row.depends_on, [PREVIOUS_MIGRATION.replace(/\.sql$/, "")]);
  assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
  assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
  for (const decision of OWN_DECISIONS) {
    assert.ok(row.decision_refs.includes(decision), decision);
    assert.ok(
      decisions.some((d) => d.decision_id === decision),
      decision,
    );
    assert.ok(program.decision_refs.includes(decision), decision);
  }
  assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
  assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(at + 1), [], OWN);
  return {
    sequence: row.sequence,
    lifecycle: assertRegisteredLifecycle(row),
    later: files.slice(at + 1),
  };
}

// A later migration of this pass: its place, identity, sequence, dependency,
// Program references and a valid lifecycle.
function checkLaterRegistration(files, file, sequence) {
  const read = (name) =>
    JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, name), "utf8"));
  const registered = read(
    "governance/migrations/reviewed-migrations.json",
  ).migrations;
  const program = read("governance/work-items/index.json").work_items.find(
    (item) => item.work_item_id === PROGRAM_WORK_ITEM,
  );
  const at = files.indexOf(file);
  assert.ok(at > 0, `${file} is present`);
  const previous = files[at - 1].replace(/\.sql$/, "");
  const id = file.replace(/\.sql$/, "");
  const row = registered.find(
    (m) => m.artifact_path === `supabase/migrations/${file}`,
  );
  assert.ok(row, `${file} is registered`);
  assert.equal(row.migration_id, id);
  assert.equal(row.migration_kind, "product");
  assert.equal(row.sequence, sequence);
  assert.equal(
    row.sequence,
    registered.find((m) => m.migration_id === previous).sequence + 1,
  );
  assert.deepEqual(row.depends_on, [previous]);
  assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
  assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
  assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
  assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
  return { sequence: row.sequence, lifecycle: assertRegisteredLifecycle(row) };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

let failed = false;

async function check(name, body) {
  try {
    const detail = await body();
    report.checks.push({ name, result: "PASS", ...(detail ? { detail } : {}) });
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.stack ?? error),
    });
  }
}

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

function newAccount() {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     ${ENROLLED(user)}`,
  );
  return { auth, user };
}

function staffMember(capabilities) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  for (const capability of capabilities) {
    sql(
      `insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${account.user}', ${lit(capability)}, '${account.user}', null, now() - interval '1 day', null, null);`,
    );
  }
  return account;
}

function jurisdictionOf(code) {
  const id = sql(`select id from public.jurisdictions where code = '${code}';`);
  assert.match(id, /^[0-9a-f-]{36}$/, code);
  return id;
}

function modeFor(jurisdiction, code) {
  const id = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic');
     insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status)
     values ('${jurisdiction}', '${id}', now() - interval '1 day', 'synthetic');`,
  );
  return id;
}

// A development-only draft version in force now (synthetic parameters).
function version(type, jurisdiction, mode, db = DB) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', '${type}', ${lit(jurisdiction)}, ${lit(mode)}, 'synthetic-${type}-staging-fixes', '{"schema": "synthetic"}'::jsonb, 'draft', now() - interval '1 hour', true);`,
    db,
  );
  return id;
}

function seed() {
  world.staff = staffMember([
    "manage_jurisdiction_configuration",
    "manage_policy_configuration",
  ]);
  world.config = staffMember(["manage_jurisdiction_configuration"]);
  world.AZ = jurisdictionOf("AZ");
  world.NM = jurisdictionOf("NM");
  world.UT = jurisdictionOf("UT");
  world.modeAZ = modeFor(world.AZ, "DEV_AZ_SYNTHETIC");
  modeFor(world.UT, "DEV_UT_SYNTHETIC_ONE");
  modeFor(world.UT, "DEV_UT_SYNTHETIC_TWO");
  world.v = {};
  for (const type of ["eligibility", "fee", "scheduling", "referral"]) {
    world.v[type] = version(type, world.AZ, null);
  }
  for (const type of ["payment_flow", "engagement", "cancellation", "refund"]) {
    world.v[type] = version(type, world.AZ, world.modeAZ);
  }
  // Bookability: the jurisdiction-neutral version every runtime reader uses,
  // and a jurisdiction-scoped one no runtime reader selects.
  world.v.bookabilityPlatform = version("bookability", null, null);
  world.v.bookabilityAZ = version("bookability", world.AZ, null);
  // New Mexico: a payment flow version with no mode, while no mode is active
  // there (the marketplace refuses: regulatory_mode_unavailable).
  world.v.paymentNM = version("payment_flow", world.NM, null);
}

const management = (account, jurisdiction, aal = "aal2") =>
  JSON.parse(
    as(
      "authenticated",
      account.auth,
      `select coalesce(public.staff_jurisdiction_management('${jurisdiction}')::text, 'null');`,
      { aal },
    ),
  );
const coreCount = (account, jurisdiction) =>
  as(
    "authenticated",
    account.auth,
    `select core_policies_selected from public.staff_jurisdiction_overview() where jurisdiction_id = '${jurisdiction}';`,
    { aal: "aal2" },
  );
const outcomes = (document) =>
  Object.fromEntries(
    document.policies.map((p) => [
      `${p.type_code}:${p.scope}`,
      `${p.outcome}|${p.version_id ?? ""}`,
    ]),
  );

// The runtime's own resolution for one jurisdiction (the payment path).
const runtimeMode = (jurisdiction) =>
  sql(
    `select outcome || '|' || coalesce(regulatory_mode_id::text, '') from public.payment_regulatory_mode('${jurisdiction}', clock_timestamp());`,
  );

function migrate() {
  const files = migrationFiles();
  report.migrations.registration = checkRegistration(files);
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN)),
  );
  sql(ROLES, "postgres");
  sql(FIXTURE, "postgres");
  const own = files.indexOf(OWN);
  for (const file of files.slice(0, own)) {
    applyFile(file);
  }
  // A copy with every earlier migration and no environment yet: recorded as
  // production further down.
  sql(`create database ${PRODUCTION_DB} template ${DB};`, "postgres");
  sql("select public.record_deployment_environment('development', null);");
  seed();
  world.before = {
    AZ: management(world.staff, world.AZ),
    NM: management(world.staff, world.NM),
    countAZ: coreCount(world.staff, world.AZ),
  };
  report.migrations.notices = applyFile(OWN);
  for (const file of files.slice(own + 1)) {
    const notices = applyFile(file);
    if (file === BATCHED) {
      report.migrations.batched = {
        registration: checkLaterRegistration(files, BATCHED, BATCHED_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, BATCHED))),
        notices,
      };
    }
  }
  report.migrations.applied = files.length;
}

async function checks() {
  await check(
    "MIG-1 the migration follows the public read rate limits migration, its bytes are the pinned bytes, it is registered (sequence 123, the Program work item and decision, DEC-20261205-REFERENCE-CATALOGS, a valid lifecycle), every later migration is registered, and it applies without notices",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      return report.migrations.registration;
    },
  );
  await check(
    "DEF-1 before the migration (the defect): the Arizona versions bound to its active mode read no_applicable_policy (payment flow, engagement, cancellation, refund), bookability is asked per jurisdiction, and the core count stops at 5; New Mexico's mode-less payment flow reads selected although no mode is active there",
    () => {
      const before = outcomes(world.before.AZ);
      for (const type of [
        "payment_flow",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          before[`${type}:jurisdiction`],
          "no_applicable_policy|",
          type,
        );
      }
      assert.equal(
        before["bookability:jurisdiction"],
        `selected|${world.v.bookabilityAZ}`,
      );
      assert.equal(world.before.countAZ, "5");
      assert.equal(
        outcomes(world.before.NM)["payment_flow:jurisdiction"],
        `selected|${world.v.paymentNM}`,
      );
    },
  );
  await check(
    "SEL-1 after it, Arizona's mode-bound policies are answered for its one active Regulatory Mode (the mode payment_regulatory_mode resolves), bookability is the platform-wide version with scope platform, every other policy is as before, and the overview counts 6 of 6",
    () => {
      assert.equal(runtimeMode(world.AZ), `selected|${world.modeAZ}`);
      const doc = management(world.staff, world.AZ);
      assert.deepEqual(
        doc.policies.map((p) => `${p.type_code}:${p.scope}`),
        POLICY_ORDER,
      );
      const after = outcomes(doc);
      for (const type of [
        "payment_flow",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          after[`${type}:jurisdiction`],
          `selected|${world.v[type]}`,
          type,
        );
      }
      for (const type of ["eligibility", "fee", "scheduling", "referral"]) {
        assert.equal(
          after[`${type}:jurisdiction`],
          `selected|${world.v[type]}`,
          type,
        );
      }
      assert.equal(
        after["bookability:platform"],
        `selected|${world.v.bookabilityPlatform}`,
      );
      const bookability = doc.policies.find(
        (p) => p.type_code === "bookability",
      );
      assert.equal(bookability.readable, true);
      assert.equal(bookability.development_only, true);
      assert.equal(coreCount(world.staff, world.AZ), "6");
      // A holder of the configuration capability alone sees the outcomes,
      // never the versions.
      const plain = management(world.config, world.AZ);
      assert.equal(outcomes(plain)["payment_flow:jurisdiction"], "selected|");
      assert.equal(coreCount(world.config, world.AZ), "6");
    },
  );
  await check(
    "SEL-2 with no active mode the mode-bound policies answer regulatory_mode_unavailable (New Mexico's mode-less payment flow is no longer shown as decided, as the marketplace refuses it), and with two active modes regulatory_mode_conflict (Utah); the core count drops accordingly",
    () => {
      assert.equal(runtimeMode(world.NM), "regulatory_mode_unavailable|");
      assert.equal(runtimeMode(world.UT), "regulatory_mode_conflict|");
      const nm = outcomes(management(world.staff, world.NM));
      const ut = outcomes(management(world.staff, world.UT));
      for (const type of [
        "payment_flow",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          nm[`${type}:jurisdiction`],
          "regulatory_mode_unavailable|",
        );
        assert.equal(ut[`${type}:jurisdiction`], "regulatory_mode_conflict|");
      }
      // Both still read the platform-wide bookability version.
      assert.equal(
        nm["bookability:platform"],
        `selected|${world.v.bookabilityPlatform}`,
      );
      assert.equal(coreCount(world.staff, world.NM), "1");
      assert.equal(coreCount(world.staff, world.UT), "1");
    },
  );
  await check(
    "SEC-1 the helper stays security invoker, stable, with the pinned search_path and executable by no API role; the management read stays security definer, stable, pinned, executable by authenticated only; it answers null at aal1 and for a non-staff account",
    () => {
      const attrs = (fn) =>
        sql(
          `select prosecdef::text || ':' || provolatile::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        );
      assert.equal(
        attrs("staff_policy_selection(text, uuid)"),
        "false:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres",
      );
      assert.equal(
        attrs("staff_jurisdiction_management(uuid)"),
        "true:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          sql(
            `select has_function_privilege('${role}', 'public.staff_policy_selection(text, uuid)', 'execute');`,
          ),
          "f",
          role,
        );
      }
      assert.equal(management(world.staff, world.AZ, "aal1"), null);
      assert.equal(management(newAccount(), world.AZ), null);
    },
  );
  await check(
    "GATE-1 the launch gate does not read the staff selection: only the overview and the management read call staff_policy_selection, and launch_gates_passed, staff_grant_launch_authorization and staff_change_jurisdiction_lifecycle read neither it nor the policy selector",
    () => {
      assert.equal(
        sql(
          "select string_agg(proname, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%staff_policy_selection(%' and proname <> 'staff_policy_selection';",
        ),
        "staff_jurisdiction_management,staff_jurisdiction_overview",
      );
      for (const fn of [
        "launch_gates_passed",
        "staff_grant_launch_authorization",
        "staff_change_jurisdiction_lifecycle",
      ]) {
        assert.equal(
          sql(
            `select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = '${fn}' and (prosrc like '%policy_select%' or prosrc like '%staff_policy_selection%' or prosrc like '%policy_versions%');`,
          ),
          "0",
          fn,
        );
      }
    },
  );
  await check(
    "PROD-1 in a database recorded as production the helper never selects a development-only version (a stray one planted with triggers bypassed): the mode-bound payment flow, the jurisdiction policies and the platform bookability all answer no_applicable_policy",
    () => {
      applyFile(OWN, PRODUCTION_DB);
      for (const file of report.migrations.registration.later) {
        applyFile(file, PRODUCTION_DB);
      }
      sql(
        "select public.record_deployment_environment('production', 'abcdefghijklmnopqrst');",
        PRODUCTION_DB,
      );
      const az = sql(
        "select id from public.jurisdictions where code = 'AZ';",
        PRODUCTION_DB,
      );
      const mode = uid();
      sql(
        `insert into public.regulatory_modes (id, code, name, status) values ('${mode}', 'DEV_AZ_SYNTHETIC', 'Synthetic', 'synthetic');
         insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status)
         values ('${az}', '${mode}', now() - interval '1 day', 'synthetic');
         set session_replication_role = replica;
         insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
         values (gen_random_uuid(), 'payment_flow', '${az}', '${mode}', 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true),
                (gen_random_uuid(), 'eligibility', '${az}', null, 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true),
                (gen_random_uuid(), 'bookability', null, null, 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true);
         set session_replication_role = origin;`,
        PRODUCTION_DB,
      );
      assert.equal(
        sql(
          "select environment_class from public.deployment_environment;",
          PRODUCTION_DB,
        ),
        "production",
      );
      for (const type of ["payment_flow", "eligibility", "bookability"]) {
        assert.equal(
          sql(
            `select outcome || '|' || coalesce(policy_version_id::text, '') from public.staff_policy_selection('${type}', '${az}');`,
            PRODUCTION_DB,
          ),
          "no_applicable_policy|",
          type,
        );
      }
    },
  );
}

// H1: a jurisdiction-scoped holder of one capability.
function scopedStaffMember(capability, jurisdiction) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
     insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
     values ('${uid()}', '${account.user}', ${lit(capability)}, '${account.user}', '${jurisdiction}', now() - interval '1 day', null, null);`,
  );
  return account;
}

const idArray = (ids) =>
  `array[${ids.map((id) => `'${id}'::uuid`).join(", ")}]::uuid[]`;

// The rows as one JSON text (empty: []).
const rowsAs = (account, statement, aal = "aal2") =>
  JSON.parse(
    as(
      "authenticated",
      account.auth,
      `select coalesce(json_agg(x)::jsonb::text, '[]') from (${statement}) as x;`,
      { aal },
    ),
  );

async function batchedChecks() {
  await check(
    "MIG-2 the batched scope reads migration follows migration 123, its bytes are the pinned bytes, it is registered (sequence 124, depending on 123, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const batched = report.migrations.batched;
      assert.ok(batched, `${BATCHED} was applied`);
      assert.equal(batched.sha256, BATCHED_SHA256);
      assert.equal(batched.registration.sequence, BATCHED_SEQUENCE);
      assert.deepEqual(batched.notices, []);
      return batched.registration;
    },
  );
  const all = [world.AZ, world.NM, world.UT];
  const perJurisdiction = (account, ids, aal = "aal2") =>
    ids.flatMap((id) =>
      rowsAs(
        account,
        `select '${id}'::uuid as jurisdiction_id, m.* from public.staff_jurisdiction_regulatory_modes('${id}') as m`,
        aal,
      ),
    );
  const batchedModes = (account, ids, aal = "aal2") =>
    rowsAs(
      account,
      `select * from public.staff_jurisdictions_regulatory_modes(${idArray(ids)})`,
      aal,
    );
  // Code-unit order, as the database's C collation orders them.
  const keyOf = (r) => [r.jurisdiction_id, r.code, r.regulatory_mode_id];
  const sortRows = (rows) =>
    [...rows].sort((a, b) => {
      const [x, y] = [keyOf(a), keyOf(b)];
      const at = x.findIndex((value, i) => value !== y[i]);
      return at < 0 ? 0 : x[at] < y[at] ? -1 : 1;
    });
  await check(
    "BATCH-1 staff_jurisdictions_regulatory_modes answers, for many jurisdictions in one call, exactly the rows staff_jurisdiction_regulatory_modes answers for each (with the jurisdiction id): every listed jurisdiction for a global holder, only its own jurisdiction for a jurisdiction-scoped holder, nothing for a holder of another capability, at aal1, for a non-staff account, or for a null, empty, oversized or null-holding array",
    () => {
      const global = batchedModes(world.staff, all);
      assert.deepEqual(global, sortRows(perJurisdiction(world.staff, all)));
      // Arizona one mode, New Mexico none, Utah two.
      assert.equal(global.length, 3);
      const scoped = scopedStaffMember("manage_policy_configuration", world.AZ);
      const own = batchedModes(scoped, all);
      assert.deepEqual(own, sortRows(perJurisdiction(scoped, all)));
      assert.deepEqual(
        own.map((r) => r.jurisdiction_id),
        [world.AZ],
      );
      assert.deepEqual(batchedModes(world.config, all), []);
      assert.deepEqual(perJurisdiction(world.config, all), []);
      assert.deepEqual(batchedModes(world.staff, all, "aal1"), []);
      assert.deepEqual(batchedModes(newAccount(), all), []);
      for (const argument of [
        "null::uuid[]",
        "array[]::uuid[]",
        `array[${lit(world.AZ)}::uuid, null]::uuid[]`,
        "(select array_agg(gen_random_uuid()) from generate_series(1, 1001))",
      ]) {
        assert.equal(
          as(
            "authenticated",
            world.staff.auth,
            `select count(*) from public.staff_jurisdictions_regulatory_modes(${argument});`,
            { aal: "aal2" },
          ),
          "0",
          argument,
        );
      }
      // A duplicate answers once.
      assert.deepEqual(batchedModes(world.staff, [world.AZ, world.AZ]), [
        ...global.filter((r) => r.jurisdiction_id === world.AZ),
      ]);
    },
  );
  const held = (account, capability, ids, aal = "aal2") =>
    rowsAs(
      account,
      `select jurisdiction_id from public.staff_capability_jurisdictions(${lit(capability)}, ${idArray(ids)})`,
      aal,
    ).map((r) => r.jurisdiction_id);
  const one = (account, statement) =>
    as("authenticated", account.auth, `select ${statement};`, {
      aal: "aal2",
    });
  await check(
    "BATCH-2 staff_capability_jurisdictions answers, of many jurisdictions in one call, exactly those has_staff_capability (and, for manage_attorney_verification, has_manage_attorney_verification_scope) answers true for one at a time: all for a global grant, its own for a jurisdiction-scoped grant, none for another capability, at aal1, for a non-staff account or a bad array",
    () => {
      const sorted = [...all].sort();
      const scoped = scopedStaffMember("manage_policy_configuration", world.NM);
      const verifier = scopedStaffMember(
        "manage_attorney_verification",
        world.UT,
      );
      for (const [account, capability, expected] of [
        [world.staff, "manage_policy_configuration", sorted],
        [world.staff, "manage_jurisdiction_configuration", sorted],
        [world.config, "manage_policy_configuration", []],
        [scoped, "manage_policy_configuration", [world.NM]],
        [scoped, "manage_jurisdiction_configuration", []],
        [verifier, "manage_attorney_verification", [world.UT]],
        [world.staff, "manage_attorney_verification", []],
      ]) {
        assert.deepEqual(held(account, capability, all), expected, capability);
        assert.deepEqual(
          all
            .filter(
              (id) =>
                one(
                  account,
                  `public.has_staff_capability(${lit(capability)}, '${id}', false)`,
                ) === "t",
            )
            .sort(),
          expected,
          capability,
        );
      }
      assert.deepEqual(
        all
          .filter(
            (id) =>
              one(
                verifier,
                `public.has_manage_attorney_verification_scope('${id}', false)`,
              ) === "t",
          )
          .sort(),
        [world.UT],
      );
      assert.deepEqual(
        held(world.staff, "manage_policy_configuration", all, "aal1"),
        [],
      );
      assert.deepEqual(
        held(newAccount(), "manage_policy_configuration", all),
        [],
      );
      for (const argument of [
        "null::uuid[]",
        "array[]::uuid[]",
        `array[${lit(world.AZ)}::uuid, null]::uuid[]`,
        "(select array_agg(gen_random_uuid()) from generate_series(1, 1001))",
      ]) {
        assert.equal(
          one(
            world.staff,
            `count(*) from public.staff_capability_jurisdictions('manage_policy_configuration', ${argument})`,
          ),
          "0",
          argument,
        );
      }
      assert.equal(
        one(
          world.staff,
          `count(*) from public.staff_capability_jurisdictions(null, ${idArray(all)})`,
        ),
        "0",
      );
    },
  );
  await check(
    "SEC-2 both batched reads are security definer, stable, with the pinned search_path, owned by postgres and executable by authenticated only (anon, service_role and public hold nothing), exactly as staff_jurisdiction_regulatory_modes",
    () => {
      const attrs = (fn) =>
        sql(
          `select prosecdef::text || ':' || provolatile::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        );
      const expected =
        "true:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres";
      assert.equal(
        attrs("staff_jurisdiction_regulatory_modes(uuid)"),
        expected,
      );
      assert.equal(
        attrs("staff_jurisdictions_regulatory_modes(uuid[])"),
        expected,
      );
      assert.equal(
        attrs("staff_capability_jurisdictions(text, uuid[])"),
        expected,
      );
      for (const role of ["anon", "service_role"]) {
        for (const fn of [
          "staff_jurisdictions_regulatory_modes(uuid[])",
          "staff_capability_jurisdictions(text, uuid[])",
        ]) {
          assert.equal(
            sql(
              `select has_function_privilege('${role}', 'public.${fn}', 'execute');`,
            ),
            "f",
            `${role} ${fn}`,
          );
        }
      }
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.staff_capability_jurisdictions('manage_policy_configuration', ${idArray(all)});`,
        ),
        "ERROR 42501",
      );
    },
  );
}

async function main() {
  try {
    startCluster();
    migrate();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await checks();
    await batchedChecks();
  } catch (error) {
    report.error = String(error?.stack ?? error);
    failed = true;
  }
  const cleaned = teardown();
  report.cleanup = cleaned;
  report.summary = {
    checks: report.checks.length,
    passed: report.checks.filter((c) => c.result === "PASS").length,
    failed: report.checks.filter((c) => c.result === "FAIL").length,
  };
  report.duration_ms = Date.now() - started;
  report.result = failed ? "FAIL" : cleaned ? "PASS" : "CLEANUP-FAILED";
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = failed ? 1 : cleaned ? 0 : 2;
}

await main();
