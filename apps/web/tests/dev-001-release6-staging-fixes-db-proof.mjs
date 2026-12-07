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
//
// M1 (migration 20261220030000_dev_001_scheduled_response_deadline): a
// scheduled Request's response deadline was its creation plus the scheduled
// response window with no cap, while its Hold (and so the Request) ended
// earlier, at the slot start less the pre-slot interval or the Hold window.
// In a separate copy of the database, the proof creates real scheduled and
// instant Requests through request_create before and after the migration:
// before, the deadline outlives the Hold (the defect); after, it is exactly
// the Hold's expiry, the instant (Talk Now) deadline is unchanged, and the
// integrity guard still refuses any other change of a deadline.
//
// D-A (migration 20261220070000_dev_001_released_authorization_refund): in
// the same booking copy, a scheduled Request's payment is authorized through
// the real paths (client_authorize_payment, the provider's authorization
// event), the client withdraws and the provider's own refund record of the
// cancelled authorization arrives (payment_record_provider_event): before
// the migration a critical unexpected_provider_refund exception opens (the
// defect); after, it is consistent (no_effect, no exception), while an
// unrequested refund of a captured charge, or larger than the released
// authorization, still opens the critical exception.
//
// F18 (migration 20261220080000_dev_001_refund_notification): in the same
// copy, a captured payment is refunded by finance staff
// (staff_request_refund) and the provider confirms it: the client is
// notified once, in-app and by email, linking the payment record; a
// requested refund notifies no one and a replayed confirmation adds nothing.
//
// F6 (migration 20261220100000_dev_001_attorney_time_zone): in the same
// copy, the attorney records a preferred time zone for their own profile
// only (the browser's zone saved once, never replacing a chosen one; a zone
// pg_timezone_names does not know refused), audited, with availability rules
// untouched; a client, anon, a direct table write and single-factor
// assurance are refused.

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
  "4e5cd942f397bdb6807514403e59efda49739401c1f70e22dc516c1a40db9238";
const OWN_SEQUENCE = 123;
const OWN_DECISIONS = Object.freeze(["DEC-20261205-REFERENCE-CATALOGS"]);
// H1: the batched staff scope reads.
const BATCHED = "20261220020000_dev_001_staff_batched_scope_reads.sql";
const BATCHED_SHA256 =
  "bd535e99c9f36bfd298f7597f8a10bb7889ed8a93b1bbbbbcd2a3e578f714a3c";
const BATCHED_SEQUENCE = 124;
// M1: the scheduled response deadline.
const DEADLINE = "20261220030000_dev_001_scheduled_response_deadline.sql";
const DEADLINE_SHA256 =
  "d7c83d7c3f1ec19d0498f5c61e417a8fde4338fbce36ca0b16bc2d41007862d0";
const DEADLINE_SEQUENCE = 125;
// M3: the payment step's claim of one job type.
const TYPED = "20261220040000_dev_001_matter_job_claim_of_type.sql";
const TYPED_SHA256 =
  "28fb1bd703a2eb6b73a382edc8521d889f4fe676860cdbd44ac24b2f4e72e9e1";
const TYPED_SEQUENCE = 126;
// Talk Now as one attorney-level state.
const TALK = "20261220050000_dev_001_attorney_level_talk_now.sql";
const TALK_SHA256 =
  "9ac70a92cb1054525f0356a349658a277c206304cdbd245699adec7a5cf9c0ef";
const TALK_SEQUENCE = 127;
// Staff directory search over the whole lists.
const SEARCH = "20261220060000_dev_001_staff_directory_search.sql";
const SEARCH_SHA256 =
  "360c3f7369ff015c71518b444db33fa881b6e5569eead0c8d7300260d76c7190";
const SEARCH_SEQUENCE = 128;
const REFUND = "20261220070000_dev_001_released_authorization_refund.sql";
const REFUND_SHA256 =
  "3fc51b6538a2afe6272535f34f9074c8a35f9e5332cd1665d0e74a66b256c15e";
const REFUND_SEQUENCE = 129;
const NOTIFY = "20261220080000_dev_001_refund_notification.sql";
const NOTIFY_SHA256 =
  "520621e75150e53d9666a9c7402cdf306e8bd7116b19b2a7f615155c526d8df5";
const NOTIFY_SEQUENCE = 130;
const MATCH = "20261220090000_dev_001_booking_matter_match.sql";
const MATCH_SHA256 =
  "fa7c5ffbe08566090e8d02c1b7f79ba94ffe62ec200d36041a0ebd0de5c4b26c";
const MATCH_SEQUENCE = 131;
const ZONE = "20261220100000_dev_001_attorney_time_zone.sql";
const ZONE_SHA256 =
  "708a4a188a84e5561e069d0947a024e72f3574b38709f63af57638cb0f0f2cf4";
const ZONE_SEQUENCE = 132;
const BOOKING_DB = "rosuno_dev001_release6_staging_fixes_booking";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const POLICY_ORDER = Object.freeze([
  "eligibility:jurisdiction",
  "fee:jurisdiction",
  "fee:platform",
  "payment_flow:jurisdiction",
  // The payment policy every booking's payment selects (listed since the
  // payment policy row fix of this pass).
  "payment:jurisdiction",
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

function sessionLines(role, sub, { aal = "aal1", claims = {} } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
      `select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub, role, aal, ...claims }))}, true) is not null;`,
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
      options.commit ? "commit;" : "rollback;",
      "",
    ].join("\n"),
    options.db ?? DB,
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
  for (const type of [
    "payment_flow",
    "payment",
    "engagement",
    "cancellation",
    "refund",
  ]) {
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
  // M1: a copy for the booking world (its own policies and attorney).
  sql(`create database ${BOOKING_DB} template ${DB};`, "postgres");
  migrateBooking(files, own);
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
    if (file === SEARCH) {
      report.migrations.search = {
        registration: checkLaterRegistration(files, SEARCH, SEARCH_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, SEARCH))),
        notices,
      };
    }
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
    "SEL-1 after it, Arizona's mode-bound policies (the payment flow, the payment policy now listed right after it, engagement, cancellation and refund) are answered for its one active Regulatory Mode (the mode payment_regulatory_mode resolves), bookability is the platform-wide version with scope platform, every other policy is as before, and the overview counts 6 of 6",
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
        "payment",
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
        "payment",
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

// ---------------------------------------------------------------------------
// M1: the booking world (BOOKING_DB; synthetic values only)
// ---------------------------------------------------------------------------

const B = (script) => sql(script, BOOKING_DB);
const booking = { ordinals: new Map(), requests: {} };

function bookingAccount() {
  const auth = uid();
  const user = uid();
  B(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     ${ENROLLED(user)}`,
  );
  return { auth, user };
}

function bookingPolicy(type, jurisdiction, parameters, mode = null) {
  B(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${uid()}', ${lit(type)}, ${lit(jurisdiction)}, ${lit(mode)}, ${lit(`synthetic-${type}-${uid().slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
}

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

// Two jurisdictions: in S the slot start binds the Hold (a long Hold window),
// in H the Hold window does (ten minutes). The scheduled response window is
// three hours in both; the quote stays valid for four hours.
const BOOKING_JURISDICTIONS = Object.freeze({
  S: { code: "SYN_M1_S", hold: 14400 },
  H: { code: "SYN_M1_H", hold: 600 },
});
const PRE_SLOT_SECONDS = 300;
const SCHEDULED_WINDOW_SECONDS = 10800;
const INSTANT_WINDOW_SECONDS = 120;

function seedBooking() {
  booking.staff = bookingAccount();
  B("select public.record_deployment_environment('development', null);");
  const mode = uid();
  B(
    `insert into public.regulatory_modes (id, code, name, status) values ('${mode}', 'SYN_M1_MARKETPLACE', 'Synthetic marketplace', 'synthetic');`,
  );
  bookingPolicy("bookability", null, { presence_window_seconds: 600 });
  bookingPolicy("fee", null, {
    permitted_durations_minutes: [30, 60],
    permitted_modalities: ["synthetic_video"],
  });
  booking.J = {};
  for (const [key, spec] of Object.entries(BOOKING_JURISDICTIONS)) {
    const id = uid();
    B(
      `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${spec.code}', 'Synthetic ${spec.code}', 'synthetic', 'unsupported');`,
    );
    booking.J[key] = id;
    bookingPolicy("eligibility", id, {
      schema: "rosuno.attorney_eligibility.v1",
      license: {
        qualifying_reported_statuses: ["synthetic-active"],
        evidence_max_age_days: 30,
      },
      insurance: {
        required: false,
        evidence_max_age_days: null,
        minimum_per_occurrence_minor: null,
        minimum_aggregate_minor: null,
        currency_code: null,
      },
      discipline: {
        disqualifying_statuses: ["synthetic-revoked"],
        cleared_statuses: ["synthetic-cleared"],
      },
      practice_area: { authorisation_required: true },
    });
    bookingPolicy("scheduling", id, {
      hold_response_window_seconds: spec.hold,
      hold_pre_slot_interval_seconds: PRE_SLOT_SECONDS,
      pending_hold_cap: 500,
      minimum_notice_seconds: 600,
      instant_request_response_window_seconds: INSTANT_WINDOW_SECONDS,
      scheduled_request_response_window_seconds: SCHEDULED_WINDOW_SECONDS,
    });
    bookingPolicy("referral", id, { outcome_codes: ["synthetic_closed"] });
    bookingPolicy("fee", id, {
      currency_code: "XTS",
      quote_validity_seconds: 14400,
      listed_price_minimum_minor: 1000,
      listed_price_maximum_minor: 100000,
      rounding: "half_up",
      platform_fee: COMPONENT(1000),
      client_fee: COMPONENT(250, 50, 100, 2000),
      other_required_fee: COMPONENT(100),
    });
    B(
      `insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${id}', '${mode}', now() - interval '1 day', 'synthetic');`,
    );
    const flow = {
      authorization: "before_attorney_decision",
      capture: "at_attorney_acceptance",
    };
    bookingPolicy("payment_flow", id, { instant: flow, scheduled: flow }, mode);
    for (const type of ["payment", "engagement", "cancellation", "refund"]) {
      bookingPolicy(type, id, {}, mode);
    }
  }
  // One live attorney, licensed in both, available all day every day (UTC),
  // with Talk Now on and one 30-minute video offer.
  const account = bookingAccount();
  const profile = uid();
  B(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', 'Mia Synthetic', 7);
     insert into public.attorney_marketplace_listings (attorney_id, listing_state, changed_at) values ('${profile}', 'live', statement_timestamp());`,
  );
  let n = 0;
  for (const jurisdiction of Object.values(booking.J)) {
    n += 1;
    const licence = uid();
    const evidence = uid();
    B(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-M1-LIC-${n}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${booking.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    B(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', 'UTC', ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  const session = uid();
  B(
    `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
     insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
       values ('${profile}', '${session}', now(), now() + interval '2 hours');
     insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS');`,
  );
  // D-B: the attorney is approved for one practice area in both
  // jurisdictions; another area is offered on Rosuno, not by this attorney.
  booking.area = uid();
  booking.otherArea = uid();
  booking.questionSet = uid();
  B(
    `insert into public.practice_areas (id, code, name, active) values ('${booking.area}', 'SYN_DB_MATCH', 'Synthetic matched area', true), ('${booking.otherArea}', 'SYN_DB_OTHER', 'Synthetic other area', true);
     insert into public.intake_question_sets (id, version_key, definition, published_at) values ('${booking.questionSet}', 'synthetic-db-v1', '{"schema": "synthetic"}'::jsonb, now() - interval '2 days');`,
  );
  for (const jurisdiction of Object.values(booking.J)) {
    B(
      `insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${profile}', '${jurisdiction}', '${booking.area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
    );
  }
  booking.attorney = profile;
  // Talk Now: the attorney's account and the session that turned it on.
  booking.attorneyAccount = account;
  booking.sessionA = session;
}

function bookingReferral(client, jurisdiction, requestPath) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (booking.ordinals.get(client.intake) ?? 0) + 1;
  booking.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  const lawyer = booking.attorney;
  B(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer}', '${jurisdiction}', ${ordinal}, 'client_selected');
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

// A slot starting 35 to 65 minutes from now (plus the offset), on a half
// hour: with an offset of at most 90 minutes its start less the pre-slot
// interval always comes before the three-hour response window.
// The half hour is read once, so the slots never overlap.
function soonSlot(offsetMinutes = 0) {
  const half = 30 * 60000;
  booking.base ??= Math.ceil((Date.now() + 35 * 60000) / half) * half;
  return new Date(booking.base + offsetMinutes * 60000).toISOString();
}

// D-B: a new client with one submitted legal matter whose one saved version
// names the practice area given (null: "not sure"; undefined: no saved
// version at all).
function bookingClient(area) {
  const account = bookingAccount();
  const client = uid();
  const intake = uid();
  B(
    `insert into public.client_profiles (id, user_id) values ('${client}', '${account.user}');
     insert into public.intakes (id, client_id, state) values ('${intake}', '${client}', 'submitted');`,
  );
  if (area !== undefined) {
    B(
      `insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
         values ('${intake}', 1, '${booking.questionSet}', ${lit(area)}, 'Synthetic description', '{}'::jsonb);`,
    );
  }
  return { ...account, client, intake };
}

// request_create by the client for a new Referral (committed): its line.
function requestLine(client, key, requestPath, slot = null) {
  const referral = bookingReferral(client, booking.J[key], requestPath);
  return as(
    "authenticated",
    client.auth,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
    { db: BOOKING_DB, commit: true },
  );
}

// A real Request through request_create by a new client (committed), with a
// legal matter in the attorney's approved practice area.
function bookingRequest(key, requestPath, slot = null) {
  const client = bookingClient(booking.area);
  const account = { auth: client.auth, user: client.user };
  const line = requestLine(client, key, requestPath, slot);
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return bookedBy(
    account,
    B(
      `select json_build_object('id', r.id, 'state', r.state, 'created_at', r.created_at, 'response_deadline_at', r.response_deadline_at, 'hold_expires_at', h.expires_at, 'slot', ${slot === null ? "null" : `${lit(slot)}::timestamptz`})::text
       from public.consultation_requests as r left join public.slot_holds as h on h.consultation_request_id = r.id where r.id = '${request}';`,
    ),
  );
}

// D-A: the Request's row with the client account that made it (not
// enumerable, so the row compares as before).
function bookedBy(account, row) {
  const request = JSON.parse(row);
  Object.defineProperty(request, "account", { value: account });
  return request;
}

// --- D-A: provider refunds of a released authorization ----------------------

const payRef = () => `pi_syn${uid().replaceAll("-", "").slice(0, 20)}`;

// The webhook route: one authenticated provider event in the booking world.
function bookingEvent(eventType, observation) {
  booking.events = (booking.events ?? 0) + 1;
  const id = `evt_synthetic_da_${booking.events}_${uid().slice(0, 8)}`;
  const line = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(id)}, ${lit(eventType)}, now(), ${lit(`sha256:${sha256(id)}`)}, ${lit(observation)}::jsonb);`,
    { db: BOOKING_DB, commit: true },
  );
  const [outcome, processing] = line.split("|");
  return { outcome, processing, line };
}

// A scheduled Request whose payment the provider authorized (the client's
// authorization, then the provider's authorization event).
function authorizedBooking(offsetMinutes) {
  const request = bookingRequest("S", "scheduled", soonSlot(offsetMinutes));
  const created = as(
    "authenticated",
    request.account.auth,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(request.id)});`,
    { db: BOOKING_DB, commit: true },
  );
  const [outcome, payment] = created.split("|");
  assert.equal(outcome, "created", `client_authorize_payment: ${created}`);
  const reference = payRef();
  const total = Number(
    B(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${request.id}';`,
    ),
  );
  const authorized = bookingEvent("payment_intent.amount_capturable_updated", {
    kind: "authorization_confirmed",
    payment_transaction_id: payment,
    payment_reference: reference,
    amount_minor: total,
    currency_code: "XTS",
  });
  assert.equal(authorized.processing, "applied", authorized.line);
  return { request, payment, reference, total };
}

// The client withdraws the Request: Rosuno releases the authorization
// (release_pending), and the provider confirms the cancellation.
function releasedBooking(offsetMinutes, { confirmed = true } = {}) {
  const p = authorizedBooking(offsetMinutes);
  const withdrawn = as(
    "authenticated",
    p.request.account.auth,
    `select outcome from public.request_withdraw(${lit(p.request.id)});`,
    { db: BOOKING_DB, commit: true },
  );
  assert.equal(withdrawn, "withdrawn", `request_withdraw: ${withdrawn}`);
  if (confirmed) {
    const released = bookingEvent("payment_intent.canceled", {
      kind: "authorization_released",
      payment_reference: p.reference,
    });
    assert.equal(released.processing, "applied", released.line);
  }
  return p;
}

// The provider's own refund record for a cancelled authorization: no Rosuno
// refund request in its metadata. received: the PaymentIntent's amount
// received as the webhook route reads it from the provider (0: never
// captured; null: not reported).
const providerRefund = (
  p,
  eventType = "refund.created",
  amount = p.total,
  received = 0,
) =>
  bookingEvent(eventType, {
    kind: "refund_observed",
    payment_reference: p.reference,
    refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
    amount_minor: amount,
    currency_code: "XTS",
    provider_status: "succeeded",
    ...(received === null ? {} : { amount_received_minor: received }),
  });

const paymentState = (p) =>
  B(`select state from public.payment_transactions where id = '${p.payment}';`);

const exceptionsOfPayment = (p) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_array(exception_type, severity) order by detected_at, id), '[]'::json)::text from public.reconciliation_exceptions where canonical_id = '${p.payment}';`,
    ),
  );

function migrateBooking(files, own) {
  for (const file of files.slice(own, files.indexOf(DEADLINE))) {
    applyFile(file, BOOKING_DB);
  }
  seedBooking();
  booking.requests.before = {
    S: bookingRequest("S", "scheduled", soonSlot()),
    H: bookingRequest("H", "scheduled", soonSlot(30)),
    instant: bookingRequest("S", "instant"),
  };
  booking.notices = applyFile(DEADLINE, BOOKING_DB);
  for (const file of files.slice(files.indexOf(DEADLINE) + 1)) {
    if (file === TALK) {
      // The attorney signed in a second time (session B); Talk Now was
      // turned on in session A.
      booking.sessionB = uid();
      B(
        `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${booking.sessionB}', '${booking.attorneyAccount.user}', '${sha256(booking.sessionB)}', now() - interval '10 minutes', now() + interval '3 hours');`,
      );
      booking.talkBefore = talkStatus(booking.sessionB);
      booking.presenceBefore = presence();
    }
    if (file === REFUND) {
      // D-A before the migration (the defect): a released authorization's
      // provider refund opens a critical exception.
      const p = releasedBooking(120);
      booking.refundBefore = {
        refund: providerRefund(p),
        state: paymentState(p),
        exceptions: exceptionsOfPayment(p),
      };
    }
    if (file === MATCH) {
      // D-B before the migration (the defect): a legal matter in a practice
      // area the attorney is not approved for is booked.
      booking.matchBefore = requestLine(
        bookingClient(booking.otherArea),
        "S",
        "scheduled",
        soonSlot(480),
      ).split("|")[0];
    }
    const notices = applyFile(file, BOOKING_DB);
    if (file === ZONE) {
      booking.zone = {
        notices,
        registration: checkLaterRegistration(files, ZONE, ZONE_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, ZONE))),
      };
    }
    if (file === MATCH) {
      booking.match = {
        notices,
        registration: checkLaterRegistration(files, MATCH, MATCH_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, MATCH))),
      };
    }
    if (file === NOTIFY) {
      booking.notify = {
        notices,
        registration: checkLaterRegistration(files, NOTIFY, NOTIFY_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, NOTIFY))),
      };
    }
    if (file === REFUND) {
      booking.refund = {
        notices,
        registration: checkLaterRegistration(files, REFUND, REFUND_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, REFUND))),
      };
    }
    if (file === TALK) {
      booking.talk = {
        notices,
        registration: checkLaterRegistration(files, TALK, TALK_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, TALK))),
      };
    }
    if (file === TYPED) {
      booking.typed = {
        notices,
        registration: checkLaterRegistration(files, TYPED, TYPED_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, TYPED))),
      };
    }
  }
  booking.registration = checkLaterRegistration(
    files,
    DEADLINE,
    DEADLINE_SEQUENCE,
  );
  booking.sha256 = sha256(fs.readFileSync(path.join(MIGRATIONS, DEADLINE)));
  booking.requests.after = {
    S: bookingRequest("S", "scheduled", soonSlot(60)),
    H: bookingRequest("H", "scheduled", soonSlot(90)),
    instant: bookingRequest("H", "instant"),
  };
}

const at = (timestamp) => Date.parse(timestamp);

async function deadlineChecks() {
  await check(
    "MIG-3 the scheduled response deadline migration follows migration 124, its bytes are the pinned bytes, it is registered (sequence 125, depending on 124, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.equal(booking.sha256, DEADLINE_SHA256);
      assert.equal(booking.registration.sequence, DEADLINE_SEQUENCE);
      assert.deepEqual(booking.notices, []);
      return booking.registration;
    },
  );
  await check(
    "DEF-2 before the migration (the defect): a scheduled Request's response deadline is its creation plus the three-hour window although its Hold, and so the Request, ends earlier (at the slot start less five minutes, or ten minutes after creation)",
    () => {
      const { S, H } = booking.requests.before;
      for (const r of [S, H]) {
        assert.equal(r.state, "slot_held");
        // The stored deadline is set within the statement that creates the
        // Request (created_at is the transaction's start).
        const window = at(r.response_deadline_at) - at(r.created_at);
        assert.ok(
          window >= SCHEDULED_WINDOW_SECONDS * 1000 &&
            window < SCHEDULED_WINDOW_SECONDS * 1000 + 5000,
          String(window),
        );
        assert.ok(at(r.hold_expires_at) < at(r.response_deadline_at));
      }
      assert.equal(at(S.hold_expires_at), at(S.slot) - PRE_SLOT_SECONDS * 1000);
    },
  );
  await check(
    "DL-1 after it, a scheduled Request's response deadline is exactly its Hold's expiry: the slot start less the pre-slot interval when that binds, the Hold window when that binds; the instant (Talk Now) deadline is unchanged (creation plus the instant window), and the Request still expires with its Hold",
    () => {
      const { S, H, instant } = booking.requests.after;
      for (const r of [S, H]) {
        assert.equal(r.state, "slot_held");
        assert.equal(r.response_deadline_at, r.hold_expires_at);
      }
      assert.equal(
        at(S.response_deadline_at),
        at(S.slot) - PRE_SLOT_SECONDS * 1000,
      );
      assert.ok(
        Math.abs(at(H.response_deadline_at) - at(H.created_at) - 600000) < 5000,
      );
      for (const r of [booking.requests.before.instant, instant]) {
        assert.equal(r.hold_expires_at, null);
        const window = at(r.response_deadline_at) - at(r.created_at);
        assert.ok(
          window >= INSTANT_WINDOW_SECONDS * 1000 &&
            window < INSTANT_WINDOW_SECONDS * 1000 + 5000,
          String(window),
        );
      }
      // The decide-by instant the attorney sees is the deadline itself.
      assert.equal(
        B(
          `select (public.decision_deadline('${S.id}') = r.response_deadline_at)::text from public.consultation_requests as r where r.id = '${S.id}';`,
        ),
        "true",
      );
      // An earlier Request keeps its stored deadline.
      assert.equal(
        B(
          `select (response_deadline_at = '${booking.requests.before.S.response_deadline_at}'::timestamptz)::text from public.consultation_requests where id = '${booking.requests.before.S.id}';`,
        ),
        "true",
      );
    },
  );
  await check(
    "DL-2 the integrity guard still fixes a deadline once set: moving a scheduled deadline later, earlier to anything but its Hold's expiry, or in any other transition is refused (55000)",
    () => {
      const refusedHere = (statement) => {
        const result = psql(`begin; ${statement} rollback;`, BOOKING_DB);
        assert.notEqual(result.status, 0, statement);
        return sqlstateOf(result.stderr);
      };
      const { S } = booking.requests.after;
      for (const change of [
        "response_deadline_at = response_deadline_at + interval '1 second'",
        "response_deadline_at = response_deadline_at - interval '1 second'",
        "state = 'awaiting_attorney', response_deadline_at = response_deadline_at - interval '1 second'",
      ]) {
        assert.equal(
          refusedHere(
            `update public.consultation_requests set ${change} where id = '${S.id}';`,
          ),
          "55000",
          change,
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

// --- M3: the claim of one matter's jobs of one type --------------------------

// One email Notification about a Request (to its own synthetic recipient),
// planted by the owner (triggers bypassed) as the S10 outbox writes it, with
// one job of the given type.
function plantMatterJob(request, jobType) {
  const notification = uid();
  const recipient = bookingAccount().user;
  B(
    `set session_replication_role = replica;
     insert into public.notifications (id, recipient_user_id, notification_type, source_event_type, source_event_id, channel, state)
       values ('${notification}', '${recipient}', 'request_awaiting_decision', 'consultation_request.awaiting_attorney', '${request}', 'email', 'pending');
     set session_replication_role = origin;`,
  );
  return B(
    `select public.job_enqueue(${lit(jobType)}, 'notification', '${notification}', clock_timestamp(), 8);`,
  );
}

const WORKER = "synthetic-m3-worker";

// The claim as the worker credential (committed): the claimed job ids.
function typedClaim(request, jobType, limit = 10) {
  const line = as(
    "service_role",
    null,
    `select coalesce(json_agg(x.job_id order by x.job_id), '[]'::json)::text from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, ${limit}, 'consultation_request', ${lit(request)}, ${lit(jobType)}) as x;`,
    { db: BOOKING_DB, commit: true },
  );
  return JSON.parse(line);
}

function matterClaim(request) {
  const line = as(
    "service_role",
    null,
    `select coalesce(json_agg(x.job_id order by x.job_id), '[]'::json)::text from public.job_claim_for_matter(${lit(WORKER)}, 60, 50, 'consultation_request', ${lit(request)}) as x;`,
    { db: BOOKING_DB, commit: true },
  );
  return JSON.parse(line);
}

const jobState = (id) =>
  B(
    `select state || '|' || attempt_count || '|' || coalesce(locked_by, '') from public.operational_jobs where id = '${id}';`,
  );

async function typedClaimChecks() {
  await check(
    "MIG-4 the matter job claim of one type follows migration 125, its bytes are the pinned bytes, it is registered (sequence 126, depending on 125, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.ok(booking.typed, `${TYPED} was applied`);
      assert.equal(booking.typed.sha256, TYPED_SHA256);
      assert.equal(booking.typed.registration.sequence, TYPED_SEQUENCE);
      assert.deepEqual(booking.typed.notices, []);
      return booking.typed.registration;
    },
  );
  await check(
    "CAT-4 job_claim_for_matter_of_type is volatile, security definer, owned by postgres, with the pinned search_path and 3 second lock timeout, executable by service_role only, and its body is job_claim_for_matter's with exactly two additions: the job type bound and the job type condition",
    () => {
      const row = JSON.parse(
        B(
          `select json_build_object(
             'volatile', p.provolatile, 'definer', p.prosecdef, 'owner', pg_get_userbyid(p.proowner),
             'config', p.proconfig, 'src', p.prosrc,
             'matter', (select m.prosrc from pg_proc m where m.oid = 'public.job_claim_for_matter(text,integer,integer,text,uuid)'::regprocedure),
             'service_role', has_function_privilege('service_role', p.oid, 'execute'),
             'authenticated', has_function_privilege('authenticated', p.oid, 'execute'),
             'anon', has_function_privilege('anon', p.oid, 'execute'),
             'public', exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))::text
           from pg_proc p where p.oid = 'public.job_claim_for_matter_of_type(text,integer,integer,text,uuid,text)'::regprocedure;`,
        ),
      );
      assert.equal(row.volatile, "v");
      assert.equal(row.definer, true);
      assert.equal(row.owner, "postgres");
      assert.deepEqual(row.config, [
        "search_path=pg_catalog, pg_temp",
        "lock_timeout=3s",
      ]);
      assert.equal(row.service_role, true);
      assert.equal(row.authenticated, false);
      assert.equal(row.anon, false);
      assert.equal(row.public, false);
      const additions = [
        "\n     or p_job_type is null\n     or p_job_type collate \"C\" !~ '^[a-z][a-z0-9_.]{2,63}$'",
        "\n      and j.job_type = p_job_type",
      ];
      let body = row.src;
      for (const addition of additions) {
        assert.equal(body.split(addition).length, 2, addition);
        body = body.replace(addition, "");
      }
      assert.equal(body, row.matter);
    },
  );
  await check(
    "CLAIM-1 the payment step's claim takes only its Request's job of the named type: the Request's earlier notification jobs and another Request's job of the same type stay pending and untouched; the matter claim then takes the notifications and never the job already leased",
    () => {
      const request = booking.requests.after.S.id;
      const other = booking.requests.after.H.id;
      const notes = [
        plantMatterJob(request, "notification.deliver"),
        plantMatterJob(request, "notification.deliver"),
      ];
      const checkout = plantMatterJob(request, "synthetic.checkout");
      const elsewhere = plantMatterJob(other, "synthetic.checkout");
      assert.deepEqual(typedClaim(request, "synthetic.checkout"), [checkout]);
      assert.equal(jobState(checkout), `running|1|${WORKER}`);
      for (const id of [...notes, elsewhere]) {
        assert.equal(jobState(id), "pending|0|", id);
      }
      // Nothing more of that type is due for the Request.
      assert.deepEqual(typedClaim(request, "synthetic.checkout"), []);
      assert.deepEqual(typedClaim(request, "synthetic.unknown"), []);
      const rest = matterClaim(request);
      for (const id of notes) {
        assert.ok(rest.includes(id), id);
      }
      assert.ok(!rest.includes(checkout));
      assert.ok(!rest.includes(elsewhere));
      assert.equal(jobState(elsewhere), "pending|0|");
      return { checkout, notes: notes.length, matterClaimed: rest.length };
    },
  );
  await check(
    "CLAIM-2 a job type that is null or outside the operational job format raises 22023 like every other invalid argument, and an unknown Request answers no row",
    () => {
      const request = booking.requests.after.S.id;
      for (const jobType of [
        null,
        "",
        "Payment.checkout",
        "pc",
        "payment checkout",
        `p${"a".repeat(64)}`,
      ]) {
        assert.equal(
          as(
            "service_role",
            null,
            `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(request)}, ${lit(jobType)});`,
            { db: BOOKING_DB },
          ),
          "ERROR 22023",
          String(jobType),
        );
      }
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from public.job_claim_for_matter_of_type('bad worker', 60, 5, 'consultation_request', ${lit(request)}, 'synthetic.checkout');`,
          { db: BOOKING_DB },
        ),
        "ERROR 22023",
      );
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(uid())}, 'synthetic.checkout');`,
          { db: BOOKING_DB },
        ),
        "0",
      );
    },
  );
  await check(
    "SEC-3 a signed-in user and an anonymous caller cannot claim jobs with it (42501)",
    () => {
      const request = booking.requests.after.S.id;
      const statement = `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(request)}, 'synthetic.checkout');`;
      assert.equal(
        as("authenticated", uid(), statement, { db: BOOKING_DB }),
        "ERROR 42501",
      );
      assert.equal(
        as("anon", null, statement, { db: BOOKING_DB }),
        "ERROR 42501",
      );
    },
  );
}

// --- Talk Now as one attorney-level state ------------------------------------

// The attorney's request in one of their sessions (aal2, that provider
// session's session_id and exp claims).
function asAttorney(session, statement, commit = false) {
  return as("authenticated", booking.attorneyAccount.auth, statement, {
    db: BOOKING_DB,
    aal: "aal2",
    claims: {
      session_id: session,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    commit,
  });
}

function talkStatus(session) {
  return JSON.parse(
    asAttorney(
      session,
      "select coalesce((select row_to_json(x)::text from public.attorney_instant_status() as x), 'null');",
    ),
  );
}

const presence = () =>
  B(
    `select observed::text || '|' || reason from public.scheduling_presence('${booking.attorney}');`,
  );

// The owner moves an intent's lease (triggers bypassed: the integrity trigger
// lets an expiry only move forward) to simulate time passing.
function leaseIn(session, seconds) {
  B(
    `set session_replication_role = replica;
     update public.instant_availability_intents set expires_at = clock_timestamp() + make_interval(secs => ${seconds}) where application_session_id = '${session}';
     set session_replication_role = origin;`,
  );
}

const leaseOf = (session) =>
  Number(
    B(
      `select extract(epoch from expires_at - clock_timestamp())::integer from public.instant_availability_intents where application_session_id = '${session}';`,
    ),
  );

async function talkChecks() {
  await check(
    "MIG-5 the attorney-level Talk Now migration follows migration 126, its bytes are the pinned bytes, it is registered (sequence 127, depending on 126, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.ok(booking.talk, `${TALK} was applied`);
      assert.equal(booking.talk.sha256, TALK_SHA256);
      assert.equal(booking.talk.registration.sequence, TALK_SEQUENCE);
      assert.deepEqual(booking.talk.notices, []);
      return booking.talk.registration;
    },
  );
  await check(
    "DEF-3 before the migration (the defect): with Talk Now turned on in session A, the directory's presence is observed but session B's status reads off (only A counted as another session)",
    () => {
      assert.equal(booking.presenceBefore, "true|presence_observed");
      assert.equal(booking.talkBefore.instant_on, false);
      assert.equal(booking.talkBefore.other_sessions_on, 1);
      assert.equal(booking.talkBefore.session_active, true);
    },
  );
  await check(
    "TN-1 after it, every signed-in session reads the one state the directory reads: session B and session A both read on, with the latest live expiry, while presence is observed",
    () => {
      leaseIn(booking.sessionA, 3600);
      assert.equal(presence(), "true|presence_observed");
      const fromB = talkStatus(booking.sessionB);
      assert.equal(fromB.instant_on, true);
      assert.ok(fromB.intent_expires_at);
      assert.equal(fromB.other_sessions_on, 1);
      const fromA = talkStatus(booking.sessionA);
      assert.equal(fromA.instant_on, true);
      assert.equal(fromA.other_sessions_on, 0);
      assert.equal(fromA.intent_expires_at, fromB.intent_expires_at);
    },
  );
  await check(
    "TN-2 a heartbeat from session B keeps the attorney's Talk Now alive: A's lease, about to lapse, moves forward to the presence window (600 s), never past A's own session expiry",
    () => {
      leaseIn(booking.sessionA, 30);
      assert.ok(leaseOf(booking.sessionA) <= 30);
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.scheduling_touch_session();",
          true,
        ),
        "observed",
      );
      const lease = leaseOf(booking.sessionA);
      assert.ok(lease > 550 && lease <= 600, String(lease));
      assert.equal(talkStatus(booking.sessionB).instant_on, true);
    },
  );
  await check(
    "TN-3 expiry: when no session was heard from within the window the lease lapses, a later heartbeat never revives it, and every session and the directory read off",
    () => {
      leaseIn(booking.sessionA, -1);
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.scheduling_touch_session();",
          true,
        ),
        "observed",
      );
      assert.ok(leaseOf(booking.sessionA) < 0, "the lapsed lease stays lapsed");
      assert.equal(presence(), "false|presence_not_observed");
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      assert.equal(talkStatus(booking.sessionA).instant_on, false);
    },
  );
  await check(
    "TN-4 any session turns it off: turned on in session A, turned off from session B, every intent is revoked, and both sessions and the directory read off",
    () => {
      assert.equal(
        asAttorney(
          booking.sessionA,
          "select public.attorney_set_instant_intent(true);",
          true,
        ),
        "enabled",
      );
      assert.equal(talkStatus(booking.sessionB).instant_on, true);
      assert.equal(presence(), "true|presence_observed");
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.attorney_set_instant_intent(false);",
          true,
        ),
        "disabled",
      );
      assert.equal(
        B(
          `select count(*) from public.instant_availability_intents where attorney_id = '${booking.attorney}' and revoked_at is null;`,
        ),
        "0",
      );
      assert.equal(talkStatus(booking.sessionA).instant_on, false);
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      assert.equal(presence(), "false|presence_not_observed");
    },
  );
  await check(
    "TN-5 an ended session's intent is never renewed by another session's heartbeat, and the two functions keep their grants: the renewal executable by no API role, the status by authenticated only (security definer)",
    () => {
      assert.equal(
        asAttorney(
          booking.sessionA,
          "select public.attorney_set_instant_intent(true);",
          true,
        ),
        "enabled",
      );
      leaseIn(booking.sessionA, 30);
      B(
        `update public.application_sessions set ended_at = clock_timestamp() where id = '${booking.sessionA}';`,
      );
      asAttorney(
        booking.sessionB,
        "select public.scheduling_touch_session();",
        true,
      );
      assert.ok(leaseOf(booking.sessionA) <= 30);
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      const grants = JSON.parse(
        B(
          `select json_build_object(
             'renew', (select json_build_array(has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.prosecdef) from pg_proc p where p.oid = 'public.scheduling_renew_instant_lease(uuid,timestamptz)'::regprocedure),
             'status', (select json_build_array(has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.prosecdef) from pg_proc p where p.oid = 'public.attorney_instant_status()'::regprocedure))::text;`,
        ),
      );
      assert.deepEqual(grants.renew, [false, false, false, false]);
      assert.deepEqual(grants.status, [false, true, false, true]);
    },
  );
}

// --- Staff directory search --------------------------------------------------

// A client account with a display name (synthetic), created in order so the
// earliest are on the last page of the newest-first list.
function searchClient(name, offsetSeconds) {
  const account = newAccount();
  sql(
    `update public.users set display_name = ${lit(name)}, created_at = now() - make_interval(secs => ${offsetSeconds}) where id = '${account.user}';
     insert into public.client_profiles (id, user_id) values ('${uid()}', '${account.user}');`,
  );
  return account.user;
}

// An attorney profile under review with a display name, licensed in one
// jurisdiction.
function searchAttorney(name, jurisdiction, offsetSeconds) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'under_review', ${lit(name)}, 3);
     update public.attorney_profiles set updated_at = now() - make_interval(secs => ${offsetSeconds}) where id = '${profile}';
     insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${uid()}', '${profile}', '${jurisdiction}', 'SYN-SRCH-${profile.slice(0, 8)}', 'synthetic-active');`,
  );
  return profile;
}

const searchIds = (who, statement, options = {}) => {
  const line = as("authenticated", who.auth, statement, {
    aal: "aal2",
    ...options,
  });
  return line.startsWith("ERROR") ? line : JSON.parse(line);
};

const clientSearch = (who, state, text, offset = 0, options = {}) =>
  searchIds(
    who,
    `select coalesce(json_agg(x.user_id order by x.created_at desc, x.user_id), '[]'::json)::text from public.staff_clients_search(${lit(state)}, ${lit(text)}, ${offset}) as x;`,
    options,
  );

const stageSearch = (who, section, text, offset = 0, options = {}) =>
  searchIds(
    who,
    `select coalesce(json_agg(x.attorney_id order by x.recorded_at desc, x.attorney_id), '[]'::json)::text from public.staff_profile_stage_search(${lit(section)}, ${lit(text)}, ${offset}) as x;`,
    options,
  );

function seedSearch() {
  const clients = [];
  for (let n = 1; n <= 30; n += 1) {
    clients.push(
      searchClient(`Zqclient ${String(n).padStart(2, "0")}`, 3000 - n),
    );
  }
  world.search = {
    clients,
    percent: searchClient("Zq 100% Client", 10),
    underscore: searchClient("Zq_score Client", 11),
    backslash: searchClient("Zq back\\slash Client", 12),
    suspended: searchClient("Zqclient suspended", 13),
    lawyers: [],
  };
  sql(
    `update public.users set account_state = 'suspended' where id = '${world.search.suspended}';`,
  );
  for (let n = 1; n <= 30; n += 1) {
    world.search.lawyers.push(
      searchAttorney(
        `Zqlawyer ${String(n).padStart(2, "0")}`,
        n % 2 === 0 ? world.AZ : world.NM,
        3000 - n,
      ),
    );
  }
  world.search.lawyerPercent = searchAttorney("Zq 50% Lawyer", world.AZ, 5);
  world.search.clientStaff = staffMember(["manage_client_accounts"]);
  world.search.verifier = staffMember(["manage_attorney_verification"]);
  world.search.scoped = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.search.scoped.user}', 'active');
     insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${world.search.scoped.user}', 'manage_attorney_verification', '${world.search.scoped.user}', '${world.AZ}', now() - interval '1 day', null, null);`,
  );
  world.search.plain = staffMember([]);
}

async function searchChecks() {
  await check(
    "MIG-6 the staff directory search migration follows migration 127, its bytes are the pinned bytes, it is registered (sequence 128, depending on 127, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = report.migrations.search;
      assert.ok(own, `${SEARCH} was applied`);
      assert.equal(own.sha256, SEARCH_SHA256);
      assert.equal(own.registration.sequence, SEARCH_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  seedSearch();
  const s = world.search;
  await check(
    "SRCH-1 the client search covers the whole list: a client beyond the first page of staff_clients is found by name, and a search matching 31 accounts pages 25 plus one, then the rest, newest first",
    () => {
      const firstPage = searchIds(
        s.clientStaff,
        "select coalesce(json_agg(x.user_id), '[]'::json)::text from public.staff_clients(null, 0) as x;",
      );
      assert.ok(
        !firstPage.includes(s.clients[2]),
        "client 03 is not on page 1",
      );
      assert.deepEqual(clientSearch(s.clientStaff, null, "zqclient 03"), [
        s.clients[2],
      ]);
      const page1 = clientSearch(s.clientStaff, null, " Zqclient ");
      assert.equal(page1.length, 26);
      const page2 = clientSearch(s.clientStaff, null, "Zqclient", 25);
      assert.equal(page2.length, 6);
      assert.ok(!page1.slice(0, 25).some((id) => page2.includes(id)));
      assert.deepEqual(clientSearch(s.clientStaff, "suspended", "zqclient"), [
        s.suspended,
      ]);
    },
  );
  await check(
    "SRCH-2 the search text is matched literally: %, _ and \\ match only themselves, never as LIKE wildcards",
    () => {
      assert.deepEqual(clientSearch(s.clientStaff, null, "100%"), [s.percent]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "%"), [s.percent]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "zq_"), [
        s.underscore,
      ]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "_"), [s.underscore]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "\\"), [s.backslash]);
      assert.deepEqual(stageSearch(s.verifier, "under_review", "50%"), [
        s.lawyerPercent,
      ]);
      assert.deepEqual(stageSearch(s.verifier, "under_review", "%"), [
        s.lawyerPercent,
      ]);
    },
  );
  await check(
    "SRCH-3 the bounds answer nothing: an empty, blank, null or 81-character text, an unknown account state or section, and an offset past 100000",
    () => {
      for (const text of ["", "   ", null, "z".repeat(81)]) {
        assert.deepEqual(
          clientSearch(s.clientStaff, null, text),
          [],
          String(text),
        );
        assert.deepEqual(stageSearch(s.verifier, "under_review", text), []);
      }
      assert.deepEqual(clientSearch(s.clientStaff, "unknown", "zq"), []);
      assert.deepEqual(clientSearch(s.clientStaff, null, "zq", 100025), []);
      assert.deepEqual(stageSearch(s.verifier, "waitlist", "zq"), []);
      assert.deepEqual(
        stageSearch(s.verifier, "under_review", "zq", 100025),
        [],
      );
    },
  );
  await check(
    "SRCH-4 the attorney search covers a stage's whole list within the caller's scope: a global verifier finds a profile beyond the first page; a verifier scoped to Arizona finds only Arizona-licensed profiles",
    () => {
      assert.deepEqual(stageSearch(s.verifier, "under_review", "zqlawyer 03"), [
        s.lawyers[2],
      ]);
      assert.equal(
        stageSearch(s.verifier, "under_review", "zqlawyer").length,
        26,
      );
      assert.equal(
        stageSearch(s.verifier, "under_review", "zqlawyer", 25).length,
        5,
      );
      assert.deepEqual(stageSearch(s.verifier, "approved", "zqlawyer"), []);
      const scoped = [
        ...stageSearch(s.scoped, "under_review", "zqlawyer"),
        ...stageSearch(s.scoped, "under_review", "zqlawyer", 25),
      ];
      assert.deepEqual(
        [...scoped].sort(),
        s.lawyers.filter((_, i) => (i + 1) % 2 === 0).sort(),
      );
      assert.deepEqual(
        stageSearch(s.scoped, "under_review", "zqlawyer 03"),
        [],
      );
    },
  );
  await check(
    "SRC-REF the refusals: an aal1 session, a staff member without the capability, a verifier asking for clients and a client-accounts holder asking for attorneys answer nothing; anon cannot execute either function, and no API role can execute staff_like_pattern (42501)",
    () => {
      assert.deepEqual(
        clientSearch(s.clientStaff, null, "zqclient 03", 0, { aal: "aal1" }),
        [],
      );
      assert.deepEqual(
        stageSearch(s.verifier, "under_review", "zqlawyer 03", 0, {
          aal: "aal1",
        }),
        [],
      );
      assert.deepEqual(clientSearch(s.plain, null, "zqclient"), []);
      assert.deepEqual(stageSearch(s.plain, "under_review", "zqlawyer"), []);
      assert.deepEqual(clientSearch(s.verifier, null, "zqclient"), []);
      assert.deepEqual(
        stageSearch(s.clientStaff, "under_review", "zqlawyer"),
        [],
      );
      assert.equal(
        as(
          "anon",
          null,
          "select count(*) from public.staff_clients_search(null, 'zq', 0);",
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "anon",
          null,
          "select count(*) from public.staff_profile_stage_search('under_review', 'zq', 0);",
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "authenticated",
          s.clientStaff.auth,
          "select public.staff_like_pattern('zq');",
          { aal: "aal2" },
        ),
        "ERROR 42501",
      );
      const grants = JSON.parse(
        sql(
          `select json_agg(json_build_array(p.proname, p.prosecdef, p.provolatile, has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.proconfig) order by p.proname)::text
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('staff_clients_search', 'staff_profile_stage_search', 'staff_like_pattern');`,
        ),
      );
      assert.deepEqual(grants, [
        [
          "staff_clients_search",
          true,
          "s",
          true,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
        [
          "staff_like_pattern",
          false,
          "i",
          false,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
        [
          "staff_profile_stage_search",
          true,
          "s",
          true,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
      ]);
    },
  );
}

async function refundChecks() {
  await check(
    "MIG-7 the released-authorization refund migration follows migration 128, its bytes are the pinned bytes, it is registered (sequence 129, depending on 128, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = booking.refund;
      assert.ok(own, `${REFUND} was applied`);
      assert.equal(own.sha256, REFUND_SHA256);
      assert.equal(own.registration.sequence, REFUND_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  await check(
    "DEF-4 before the migration (the defect): the provider's refund record for an authorization Rosuno released after the client withdrew is recorded as a contradiction with a critical unexpected_provider_refund exception",
    () => {
      const before = booking.refundBefore;
      assert.equal(
        before.refund.processing,
        "contradiction",
        before.refund.line,
      );
      assert.equal(before.state, "authorization_released");
      assert.deepEqual(before.exceptions, [
        ["unexpected_provider_refund", "critical"],
      ]);
      return before;
    },
  );
  await check(
    "REF-1 a released authorization's provider refund (refund.created, refund.updated and charge.refund.updated, after or before the provider confirms the cancellation) is consistent: no_effect, the payment unchanged, no exception",
    () => {
      const confirmed = releasedBooking(180);
      const pending = releasedBooking(240, { confirmed: false });
      assert.equal(paymentState(pending), "release_pending");
      const answers = [
        providerRefund(confirmed, "refund.created"),
        providerRefund(confirmed, "refund.updated"),
        providerRefund(confirmed, "charge.refund.updated"),
        providerRefund(pending, "refund.created"),
      ].map((event) => [event.outcome, event.processing]);
      assert.deepEqual(answers, [
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
      ]);
      assert.equal(paymentState(confirmed), "authorization_released");
      assert.equal(paymentState(pending), "release_pending");
      assert.deepEqual(exceptionsOfPayment(confirmed), []);
      assert.deepEqual(exceptionsOfPayment(pending), []);
      return { answers };
    },
  );
  await check(
    "REF-2 an unrequested refund of a captured charge still opens the critical unexpected_provider_refund exception (contradiction, nothing refunded); a refund larger than the released authorization is still a contradiction",
    () => {
      const p = authorizedBooking(300);
      assert.equal(
        B(`select public.payment_request_capture('${p.payment}');`),
        "capture_requested",
      );
      const captured = bookingEvent("payment_intent.succeeded", {
        kind: "capture_confirmed",
        payment_reference: p.reference,
        amount_minor: p.total,
        currency_code: "XTS",
      });
      assert.equal(captured.processing, "applied", captured.line);
      assert.equal(paymentState(p), "captured");
      const refund = providerRefund(p, "refund.created", 200);
      assert.equal(refund.processing, "contradiction", refund.line);
      assert.equal(paymentState(p), "captured");
      assert.equal(
        B(
          `select amount_refunded_minor from public.payment_transactions where id = '${p.payment}';`,
        ),
        "0",
      );
      assert.deepEqual(exceptionsOfPayment(p), [
        ["unexpected_provider_refund", "critical"],
      ]);
      const released = releasedBooking(360);
      const larger = providerRefund(
        released,
        "refund.created",
        released.total + 1,
      );
      assert.equal(larger.processing, "contradiction", larger.line);
      assert.deepEqual(exceptionsOfPayment(released), [
        ["unexpected_provider_refund", "critical"],
      ]);
      return { captured: refund.processing, larger: larger.processing };
    },
  );
  await check(
    "REF-3 the release is taken as expected only when the provider reports the refunded charge never captured: a released authorization whose charge the provider reports captured out of band (amount received equal to the total) and then refunded, or whose refund carries no such report, opens the critical unexpected_provider_refund exception (contradiction, the payment unchanged, nothing refunded)",
    () => {
      const outOfBand = releasedBooking(120);
      const captured = providerRefund(
        outOfBand,
        "refund.created",
        outOfBand.total,
        outOfBand.total,
      );
      assert.equal(captured.processing, "contradiction", captured.line);
      assert.equal(paymentState(outOfBand), "authorization_released");
      assert.deepEqual(exceptionsOfPayment(outOfBand), [
        ["unexpected_provider_refund", "critical"],
      ]);
      const unreported = releasedBooking(180);
      const silent = providerRefund(
        unreported,
        "refund.updated",
        unreported.total,
        null,
      );
      assert.equal(silent.processing, "contradiction", silent.line);
      assert.equal(paymentState(unreported), "authorization_released");
      assert.deepEqual(exceptionsOfPayment(unreported), [
        ["unexpected_provider_refund", "critical"],
      ]);
      for (const p of [outOfBand, unreported]) {
        assert.equal(
          B(
            `select amount_refunded_minor from public.payment_transactions where id = '${p.payment}';`,
          ),
          "0",
        );
      }
      return { outOfBand: captured.processing, unreported: silent.processing };
    },
  );
}

// F18: a captured payment, a finance staff member and the refund request.
function capturedBooking(offsetMinutes) {
  const p = authorizedBooking(offsetMinutes);
  assert.equal(
    B(`select public.payment_request_capture('${p.payment}');`),
    "capture_requested",
  );
  const captured = bookingEvent("payment_intent.succeeded", {
    kind: "capture_confirmed",
    payment_reference: p.reference,
    amount_minor: p.total,
    currency_code: "XTS",
  });
  assert.equal(captured.processing, "applied", captured.line);
  return p;
}

function financeStaff() {
  booking.finance ??= (() => {
    const account = bookingAccount();
    B(
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
       insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
         values ('${uid()}', '${account.user}', 'manage_financial_operations', '${account.user}', null, now() - interval '1 day', null, null);`,
    );
    return account;
  })();
  return booking.finance;
}

function staffRefund(p, amounts) {
  const [share, platform, clientFee, other] = amounts;
  const line = as(
    "authenticated",
    financeStaff().auth,
    `select outcome || '|' || coalesce(refund_request_id::text, '') from public.staff_request_refund('${p.payment}', ${share}, ${platform}, ${clientFee}, ${other}, 'Synthetic staff refund reason');`,
    { db: BOOKING_DB, commit: true, aal: "aal2" },
  );
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "requested", `staff_request_refund: ${line}`);
  return request;
}

const refundNotices = (p) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_array(n.channel, n.notification_type, n.source_event_type, n.source_event_id, n.recipient_user_id, public.notification_link_path(n), public.notification_recipient_role(n)) order by n.channel), '[]'::json)::text
       from public.notifications as n where n.notification_type = 'refund_confirmed'
         and n.source_event_id in (select a.id from public.audit_events as a where a.resource_id = '${p.payment}');`,
    ),
  );

async function notifyChecks() {
  await check(
    "MIG-8 the refund notification migration follows migration 129, its bytes are the pinned bytes, it is registered (sequence 130, depending on 129, the Program work item and decision, a valid lifecycle) and it applies without notices; notifications_type_v5_check replaces v4 and admits exactly the listed types, refund_confirmed among them",
    () => {
      const own = booking.notify;
      assert.ok(own, `${NOTIFY} was applied`);
      assert.equal(own.sha256, NOTIFY_SHA256);
      assert.equal(own.registration.sequence, NOTIFY_SEQUENCE);
      assert.deepEqual(own.notices, []);
      // The v5 check replaces v4 and admits exactly the listed types.
      const checks = B(
        "select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%_check';",
      );
      assert.equal(checks, "notifications_type_v5_check");
      const admitted = B(
        "select string_agg(t, ',' order by t) from unnest(public.notification_types()) as t where position(quote_literal(t) in (select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_v5_check')) > 0;",
      );
      const listed = B(
        "select string_agg(t, ',' order by t) from unnest(public.notification_types()) as t;",
      );
      assert.equal(admitted, listed);
      assert.ok(listed.split(",").includes("refund_confirmed"));
      return own.registration;
    },
  );
  await check(
    "NOT-1 a confirmed refund notifies the payment's client once, in-app and by email (refund_confirmed, partial or full, linking the client's payment record); a requested refund notifies no one, and a replayed confirmation adds nothing",
    () => {
      const p = capturedBooking(420);
      const client = p.request.account.user;
      const partial = staffRefund(p, [100, 0, 0, 0]);
      assert.deepEqual(refundNotices(p), []);
      const confirmation = {
        kind: "refund_observed",
        payment_reference: p.reference,
        refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
        refund_request_id: partial,
        amount_minor: 100,
        currency_code: "XTS",
        provider_status: "succeeded",
      };
      const confirmed = bookingEvent("refund.updated", confirmation);
      assert.equal(confirmed.processing, "applied", confirmed.line);
      const link = `/client/payments/${p.payment}`;
      const expected = [
        [
          "email",
          "refund_confirmed",
          "payment_refund.partial",
          partial,
          client,
          link,
          "client",
        ],
        [
          "in_app",
          "refund_confirmed",
          "payment_refund.partial",
          partial,
          client,
          link,
          "client",
        ],
      ];
      assert.deepEqual(refundNotices(p), expected);
      const replay = bookingEvent("charge.refund.updated", confirmation);
      assert.equal(replay.processing, "no_effect", replay.line);
      assert.deepEqual(refundNotices(p), expected);
      const jobs = B(
        `select count(*) from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id
         where j.job_type = 'notification.deliver' and n.notification_type = 'refund_confirmed' and n.source_event_id = '${partial}';`,
      );
      assert.equal(jobs, "1");
      // The rest: a full refund of what remains.
      const remaining = JSON.parse(
        B(
          `select json_build_array(attorney_share_minor, platform_fee_minor, client_fee_minor, other_required_fee_minor)::text from public.payment_refundable_components('${p.payment}');`,
        ),
      );
      const full = staffRefund(p, remaining);
      const rest = remaining.reduce((a, b) => a + b, 0);
      const fully = bookingEvent("refund.updated", {
        ...confirmation,
        refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
        refund_request_id: full,
        amount_minor: rest,
      });
      assert.equal(fully.processing, "applied", fully.line);
      assert.equal(paymentState(p), "fully_refunded");
      assert.deepEqual(
        refundNotices(p)
          .filter((n) => n[3] === full)
          .map((n) => [n[0], n[2]]),
        [
          ["email", "payment_refund.full"],
          ["in_app", "payment_refund.full"],
        ],
      );
      return { partial: expected.length, rest };
    },
  );
  await check(
    "NOT-2 notification_refund_email answers the running delivery job of a refund email (amount, currency, scope, payment path) and nothing else; it is executable by service_role only",
    () => {
      const row = JSON.parse(
        B(
          `select json_build_array(j.id, n.source_event_id)::text from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id
           where j.job_type = 'notification.deliver' and n.notification_type = 'refund_confirmed' order by j.created_at limit 1;`,
        ),
      );
      const [job] = row;
      const idle = B(
        `select count(*) from public.notification_refund_email('${job}');`,
      );
      assert.equal(idle, "0");
      B(
        `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'proof', attempt_count = attempt_count + 1 where id = '${job}';`,
      );
      const details = B(
        `select amount_minor || '|' || currency_code || '|' || refund_scope || '|' || payment_path from public.notification_refund_email('${job}');`,
      );
      assert.match(
        details,
        /^100\|XTS\|partial\|\/client\/payments\/[0-9a-f-]{36}$/,
      );
      const grants = B(
        `select has_function_privilege('authenticated', 'public.notification_refund_email(uuid)', 'execute') || '|' || has_function_privilege('service_role', 'public.notification_refund_email(uuid)', 'execute') || '|' || has_function_privilege('anon', 'public.notification_refund_email(uuid)', 'execute');`,
      );
      assert.equal(grants, "false|true|false");
      return { details };
    },
  );
}

// --- D-B: a booking needs a matching legal matter ---------------------------

// A further saved version of the client's legal matter, naming the area.
function reviseMatter(client, number, area) {
  B(
    `insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
       values ('${client.intake}', ${number}, '${booking.questionSet}', ${lit(area)}, 'Synthetic description ${number}', '{}'::jsonb);`,
  );
}

const requestsOfIntake = (client) =>
  B(
    `select count(*) from public.consultation_requests where intake_id = '${client.intake}';`,
  );

const referralsOfIntake = (client) =>
  B(
    `select count(*) from public.referrals where intake_id = '${client.intake}';`,
  );

function referralLine(client, key, fn = "referral_create_filtered") {
  const extra = fn === "referral_create_filtered" ? ", null, null, null" : "";
  return as(
    "authenticated",
    client.auth,
    `select outcome || '|' || coalesce(referral_id::text, '') from public.${fn}('${client.intake}', '${booking.attorney}', '${booking.J[key]}', null, 'scheduled', 'any', 1${extra});`,
    { db: BOOKING_DB, commit: true },
  );
}

async function matchChecks() {
  await check(
    "MIG-9 the booking matter migration follows migration 130, its bytes are the pinned bytes, it is registered (sequence 131, depending on 130, the Program work item and decision, a valid lifecycle) and it applies without notices; before it, a legal matter in a practice area the attorney is not approved for was booked (the defect)",
    () => {
      const own = booking.match;
      assert.ok(own, `${MATCH} was applied`);
      assert.equal(own.sha256, MATCH_SHA256);
      assert.equal(own.registration.sequence, MATCH_SEQUENCE);
      assert.deepEqual(own.notices, []);
      assert.equal(booking.matchBefore, "created");
      return { ...own.registration, before: booking.matchBefore };
    },
  );
  await check(
    "MAT-1 request_create refuses, with not_available and the problem practice_area_mismatch and nothing written, a legal matter whose latest saved version names a practice area the attorney is not approved for in the jurisdiction, names none (not sure), or that has no saved version, including one whose earlier version matched",
    () => {
      const other = bookingClient(booking.otherArea);
      const unsure = bookingClient(null);
      const unsaved = bookingClient(undefined);
      const moved = bookingClient(booking.area);
      reviseMatter(moved, 2, booking.otherArea);
      const lines = {
        other: requestLine(other, "S", "instant"),
        unsure: requestLine(unsure, "H", "instant"),
        unsaved: requestLine(unsaved, "S", "scheduled", soonSlot(600)),
        moved: requestLine(moved, "H", "scheduled", soonSlot(660)),
      };
      for (const [name, line] of Object.entries(lines)) {
        assert.equal(line, "not_available||practice_area_mismatch", name);
      }
      for (const client of [other, unsure, unsaved, moved]) {
        assert.equal(requestsOfIntake(client), "0");
      }
      assert.equal(
        B(
          `select count(*) from public.slot_holds as h join public.consultation_requests as r on r.id = h.consultation_request_id where r.intake_id in ('${unsaved.intake}', '${moved.intake}');`,
        ),
        "0",
      );
      return lines;
    },
  );
  await check(
    "MAT-2 request_create accepts a legal matter whose latest saved version names a practice area the attorney is approved for in the jurisdiction, including one whose earlier version did not match; every Request created after the migration (scheduled and Talk Now) had a matching matter",
    () => {
      const matched = bookingClient(booking.area);
      const corrected = bookingClient(booking.otherArea);
      reviseMatter(corrected, 2, booking.area);
      const lines = {
        matched: requestLine(matched, "S", "scheduled", soonSlot(720)).split(
          "|",
        )[0],
        corrected: requestLine(
          corrected,
          "H",
          "scheduled",
          soonSlot(540),
        ).split("|")[0],
      };
      assert.deepEqual(lines, { matched: "created", corrected: "created" });
      assert.equal(requestsOfIntake(matched), "1");
      assert.equal(requestsOfIntake(corrected), "1");
      for (const request of Object.values(booking.requests.after)) {
        assert.ok(request.id, "created after the migration");
      }
      return lines;
    },
  );
  await check(
    "MAT-3 referral_create_filtered and the legacy referral_create refuse, with not_available and no Referral written, a legal matter that does not match the attorney in the jurisdiction, and record one that does",
    () => {
      const other = bookingClient(booking.otherArea);
      const unsure = bookingClient(null);
      const matched = bookingClient(booking.area);
      const refused = {
        filtered: referralLine(other, "S"),
        legacy: referralLine(other, "S", "referral_create"),
        unsure: referralLine(unsure, "H"),
      };
      assert.deepEqual(refused, {
        filtered: "not_available|",
        legacy: "not_available|",
        unsure: "not_available|",
      });
      assert.equal(referralsOfIntake(other), "0");
      assert.equal(referralsOfIntake(unsure), "0");
      const accepted = referralLine(matched, "S");
      assert.match(accepted, /^created\|[0-9a-f-]{36}$/);
      assert.equal(referralsOfIntake(matched), "1");
      return { refused, accepted: accepted.split("|")[0] };
    },
  );
  await check(
    "MAT-4 client_booking_matter_matches answers, of the given ids (1 to 50), only the calling client's own open legal matters that match the attorney in the jurisdiction now; nothing for another client's, a closed or draft matter, an empty or oversized list, or anon; booking_matter_matches is executable by no API role",
    () => {
      const client = bookingClient(booking.area);
      const second = uid();
      const closed = uid();
      const draft = uid();
      const mismatched = uid();
      B(
        `insert into public.intakes (id, client_id, state) values ('${second}', '${client.client}', 'active'), ('${draft}', '${client.client}', 'draft'), ('${mismatched}', '${client.client}', 'submitted');
         insert into public.intakes (id, client_id, state, closed_at) values ('${closed}', '${client.client}', 'closed', now());
         insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers) values
           ('${second}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${closed}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${draft}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${mismatched}', 1, '${booking.questionSet}', '${booking.otherArea}', 'Synthetic', '{}'::jsonb);`,
      );
      const stranger = bookingClient(booking.area);
      const ids = [
        client.intake,
        second,
        closed,
        draft,
        mismatched,
        stranger.intake,
      ];
      const array = `array[${ids.map((id) => `'${id}'`).join(", ")}]::uuid[]`;
      const ask = (who, list, key = "S") =>
        as(
          "authenticated",
          who.auth,
          `select count(*) || ':' || coalesce(string_agg(intake_id::text, ',' order by intake_id), '') from public.client_booking_matter_matches('${booking.attorney}', '${booking.J[key]}', ${list});`,
          { db: BOOKING_DB },
        );
      const answered = ask(client, array);
      assert.equal(answered, `2:${[client.intake, second].sort().join(",")}`);
      assert.equal(ask(stranger, array), `1:${stranger.intake}`);
      assert.equal(ask(client, "array[]::uuid[]"), "0:");
      const oversized = `array[${Array.from({ length: 51 }, (_, k) => (k === 0 ? `'${client.intake}'` : `'${uid()}'`)).join(", ")}]::uuid[]`;
      assert.equal(ask(client, oversized), "0:");
      const grants = B(
        `select has_function_privilege('authenticated', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('anon', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('service_role', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('authenticated', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute') || '|' || has_function_privilege('anon', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute') || '|' || has_function_privilege('service_role', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute');`,
      );
      assert.equal(grants, "true|false|false|false|false|false");
      return { answered: answered.split(":")[0], grants };
    },
  );
}

// --- F6: the attorney's preferred time zone ------------------------------------

// The booking attorney's own request (aal2, session A); committed when asked.
const zoneOf = (session = booking.sessionA) =>
  asAttorney(
    session,
    "select coalesce((select coalesce(timezone_name, '<none>') from public.attorney_time_zone()), '<no row>');",
  );
const setZone = (zone, onlyIfUnset, session = booking.sessionA) =>
  asAttorney(
    session,
    `select public.attorney_set_time_zone(${zone === null ? "null" : lit(zone)}, ${onlyIfUnset === null ? "null" : onlyIfUnset});`,
    true,
  );

async function zoneChecks() {
  await check(
    "MIG-10 the time-zone migration follows migration 131, its bytes are the pinned bytes, it is registered (sequence 132, depending on 131, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = booking.zone;
      assert.ok(own, `${ZONE} was applied`);
      assert.equal(own.sha256, ZONE_SHA256);
      assert.equal(own.registration.sequence, ZONE_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  await check(
    "TZ-1 an attorney with no preference reads none; the browser's zone saved automatically (only if unset) is recorded once and never replaces a preference; a chosen zone replaces it, the same zone again is unchanged, and each change is audited with the zone before and after; availability rules keep their own zone",
    () => {
      const rulesBefore = B(
        `select string_agg(distinct timezone_name, ',') from public.availability_rules where attorney_id = '${booking.attorney}';`,
      );
      const auditOf = () =>
        B(
          `select count(*) || ':' || coalesce(string_agg(coalesce(before_snapshot ->> 'timezone_name', '-') || '>' || (after_snapshot ->> 'timezone_name') || '/' || (after_snapshot ->> 'automatic'), ',' order by occurred_at), '') from public.audit_events where action_code = 'attorney_time_zone.set' and resource_id = '${booking.attorney}';`,
        );
      const steps = {
        none: zoneOf(),
        automatic: setZone("America/Denver", true),
        afterAutomatic: zoneOf(),
        automaticAgain: setZone("America/Phoenix", true),
        keptPreference: zoneOf(),
        chosen: setZone("America/Phoenix", false),
        afterChosen: zoneOf(),
        same: setZone("America/Phoenix", false),
      };
      assert.deepEqual(steps, {
        none: "<none>",
        automatic: "applied",
        afterAutomatic: "America/Denver",
        automaticAgain: "unchanged",
        keptPreference: "America/Denver",
        chosen: "applied",
        afterChosen: "America/Phoenix",
        same: "unchanged",
      });
      assert.equal(
        auditOf(),
        "2:->America/Denver/true,America/Denver>America/Phoenix/false",
      );
      assert.equal(
        B(
          `select string_agg(distinct timezone_name, ',') from public.availability_rules where attorney_id = '${booking.attorney}';`,
        ),
        rulesBefore,
      );
      return steps;
    },
  );
  await check(
    "TZ-2 a zone that is not a pg_timezone_names name is invalid and records nothing: an unknown name, a fixed offset, an abbreviation, surrounding space, empty, over 64 characters, null, or a missing only-if-unset flag",
    () => {
      const refused = {};
      for (const zone of [
        "Mars/Olympus",
        "+07:00",
        "UTC+7",
        " America/Denver",
        "",
        "A".repeat(65),
        null,
      ]) {
        refused[String(zone).slice(0, 16)] = setZone(zone, false);
      }
      refused.flag = setZone("America/Denver", null);
      for (const [zone, outcome] of Object.entries(refused)) {
        assert.equal(outcome, "invalid", zone);
      }
      assert.equal(zoneOf(), "America/Phoenix");
      return refused;
    },
  );
  await check(
    "TZ-3 no one sets or reads another attorney's preference: the functions take no attorney id and act on the caller's own profile only; a client is denied and reads no row; anon and service_role cannot execute them; no API role can read or write the table directly; both functions are security definer with the pinned search_path; at single-factor assurance an enrolled attorney is denied",
    () => {
      const other = bookingAccount();
      const otherProfile = uid();
      B(
        `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${otherProfile}', '${other.user}', 'approved', 'Noa Synthetic', 3);
         insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${otherProfile}', 'America/New_York');`,
      );
      const client = bookingClient(booking.area);
      const asClient = (statement) =>
        as("authenticated", client.auth, statement, {
          db: BOOKING_DB,
          aal: "aal2",
          commit: true,
        });
      const answers = {
        clientSet: asClient(
          "select public.attorney_set_time_zone('America/Chicago', false);",
        ),
        clientRead: asClient(
          "select count(*) from public.attorney_time_zone();",
        ),
        ownAfterOther: setZone("America/Chicago", false),
        directRead: as(
          "authenticated",
          booking.attorneyAccount.auth,
          "select count(*) from public.attorney_time_zones;",
          { db: BOOKING_DB, aal: "aal2" },
        ),
        directUpdate: as(
          "authenticated",
          booking.attorneyAccount.auth,
          `update public.attorney_time_zones set timezone_name = 'UTC' where attorney_id = '${otherProfile}';`,
          { db: BOOKING_DB, aal: "aal2" },
        ),
        directInsert: as(
          "authenticated",
          client.auth,
          `insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${otherProfile}', 'UTC');`,
          { db: BOOKING_DB, aal: "aal2" },
        ),
        aal1: as(
          "authenticated",
          booking.attorneyAccount.auth,
          "select public.attorney_set_time_zone('America/Denver', false);",
          { db: BOOKING_DB, aal: "aal1", commit: true },
        ),
      };
      assert.deepEqual(answers, {
        clientSet: "denied",
        clientRead: "0",
        ownAfterOther: "applied",
        directRead: "ERROR 42501",
        directUpdate: "ERROR 42501",
        directInsert: "ERROR 42501",
        aal1: "denied",
      });
      assert.equal(
        B(
          `select timezone_name from public.attorney_time_zones where attorney_id = '${otherProfile}';`,
        ),
        "America/New_York",
      );
      assert.equal(zoneOf(), "America/Chicago");
      const privileges = B(
        `select string_agg(r || ':' || has_function_privilege(r, f, 'execute'), ',' order by f, r)
         from unnest(array['authenticated', 'anon', 'service_role']) as r,
              unnest(array['public.attorney_set_time_zone(text, boolean)', 'public.attorney_time_zone()']) as f;`,
      );
      assert.equal(
        privileges,
        "anon:false,authenticated:true,service_role:false,anon:false,authenticated:true,service_role:false",
      );
      const table = B(
        `select bool_or(has_table_privilege(r, 'public.attorney_time_zones', 'select, insert, update, delete'))::text from unnest(array['authenticated', 'anon', 'service_role']) as r;`,
      );
      assert.equal(table, "false");
      const settings = B(
        `select string_agg(p.proname || ':' || p.prosecdef || ':' || array_to_string(p.proconfig, ';'), ',' order by p.proname) from pg_proc as p where p.pronamespace = 'public'::regnamespace and p.proname in ('attorney_set_time_zone', 'attorney_time_zone');`,
      );
      assert.match(
        settings,
        /^attorney_set_time_zone:true:search_path=pg_catalog, pg_temp;lock_timeout=3s,attorney_time_zone:true:search_path=pg_catalog, pg_temp$/,
      );
      return answers;
    },
  );
  await check(
    "TZ-4 daylight saving time: every window is expanded from its rule's own IANA zone (scheduling_local_instant, never a fixed offset): a weekly 9:00 rule in America/Denver stays 9:00 local on both sides of 2027-03-14 and 2027-11-07 (16:00 then 15:00 UTC in March, 15:00 then 16:00 UTC in November), an all-day window lasts 23 and 25 hours on those days (no hour duplicated or missing), and America/Phoenix (no daylight saving) stays 16:00 UTC throughout",
    () => {
      const zoned = (zone) => {
        const account = bookingAccount();
        const profile = uid();
        B(
          `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', 'Dst Synthetic', 2);
           insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
             values ('${profile}', 'recurring', '${zone}', 6, '09:00', '10:00', '2027-03-01', true), ('${profile}', 'recurring', '${zone}', 7, '09:00', '10:00', '2027-03-01', true);
           insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active)
             values ('${profile}', 'one_time', '${zone}', '2027-03-14', '00:00', '24:00', true), ('${profile}', 'one_time', '${zone}', '2027-11-07', '00:00', '24:00', true);`,
        );
        return profile;
      };
      const windows = (profile, from, to) =>
        B(
          `select string_agg(to_char(local_date, 'MM-DD') || ' ' || to_char(window_start at time zone 'UTC', 'HH24:MI') || '+' || extract(epoch from window_end - window_start)::integer / 3600 || 'h', ',' order by window_start) from public.scheduling_expand_availability('${profile}', '${from}', '${to}');`,
        );
      const denver = zoned("America/Denver");
      const phoenix = zoned("America/Phoenix");
      const result = {
        denverMarch: windows(denver, "2027-03-13", "2027-03-14"),
        denverNovember: windows(denver, "2027-11-06", "2027-11-07"),
        phoenixMarch: windows(phoenix, "2027-03-13", "2027-03-14"),
        phoenixNovember: windows(phoenix, "2027-11-06", "2027-11-07"),
      };
      assert.deepEqual(result, {
        denverMarch: "03-13 16:00+1h,03-14 07:00+23h,03-14 15:00+1h",
        denverNovember: "11-06 15:00+1h,11-07 06:00+25h,11-07 16:00+1h",
        phoenixMarch: "03-13 16:00+1h,03-14 07:00+24h,03-14 16:00+1h",
        phoenixNovember: "11-06 16:00+1h,11-07 07:00+24h,11-07 16:00+1h",
      });
      return result;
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
    await searchChecks();
    await deadlineChecks();
    await typedClaimChecks();
    await talkChecks();
    await refundChecks();
    await notifyChecks();
    await matchChecks();
    await zoneChecks();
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
