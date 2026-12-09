// DEV-001 disposable PostgreSQL proof: the staff dashboard reads of migration
// 20261204020000_dev_001_staff_dashboard_reads (PASS6-SPEC §3.3):
// staff_queue_counts, staff_dashboard_schedule and staff_marketplace_counts.
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-staff-dashboard-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54404). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the
// hosted platform's default privileges, and a no-op public.rls_auto_enable()
// are synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before this migration, and an inventory one migrated exactly
// through it, so the catalog the migration leaves can be compared with the
// catalog before it. The migration is pinned by SHA-256.
//
// Every account, profile, licence, referral, request, consultation, booking,
// hold, complaint, review, data request, exception, job, notification,
// break-glass grant, practice-area record and capability grant is synthetic
// test data. The operational records are planted by the owner role with
// triggers bypassed (session_replication_role = replica) from consistent
// synthetic values, since only their reads are under proof; the listed
// attorneys are created through the ordinary relations. Staff sessions are
// modelled as PostgREST sets them from a verified JWT (aal2 unless a probe
// says otherwise).
//
// The JSON report goes to stdout; exit 0 means PASS, 1 FAIL, 2 cleanup
// failure.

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

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION, migration
// 20261213010000): every synthetic account here has enrolled a second
// factor, recorded once in users.mfa_enrolled_at (where the database already
// has that column; under the recording flag its guard requires), so its
// attorneys are listed and requested as before.
const ENROLLED = (user) =>
  `do $enrolled$ begin if exists (select 1 from pg_attribute where attrelid = 'public.users'::regclass and attname = 'mfa_enrolled_at' and not attisdropped) then perform set_config('rosuno.mfa_record', 'on', true); update public.users set mfa_enrolled_at = statement_timestamp() where id = '${user}'; end if; end $enrolled$;`;

// DEV-001 release 6 (pass 18a, owner decision register row 38, migration
// 20261214010000): every synthetic attorney profile here has gone live
// (recorded right after the profile is, where the database already has the
// activation state), so its listing turns on the facts each check sets, as
// before.
const LIVE = (user) =>
  `do $live$ begin if to_regclass('public.attorney_marketplace_listings') is not null then insert into public.attorney_marketplace_listings (attorney_id, listing_state, changed_at) select p.id, 'live', statement_timestamp() from public.attorney_profiles as p where p.user_id = '${user}' on conflict (attorney_id) do nothing; end if; end $live$;`;

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54404;
const DB = "rosuno_dev001_staff_dashboard_proof";
const BASE_DB = "rosuno_dev001_staff_dashboard_proof_base";
const INVENTORY_DB = "rosuno_dev001_staff_dashboard_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261204010000_dev_001_discovery_refinements.sql";
const OWN_MIGRATION = "20261204020000_dev_001_staff_dashboard_reads.sql";
const OWN_SHA256 =
  "e8f952cac28a95de785b7ef9df2b130a525c58c64ebae843988cc4752143f744";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof: "DEV-001 staff dashboard reads, disposable local PostgreSQL proof",
  migrations: {},
  checks: [],
  cluster: {},
};
let state = null;
const started = Date.now();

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

// The SQLSTATE and message of an owner script that must fail, in its own
// transaction.
function refused(script, db = DB) {
  const result = psql(["begin;", script, "commit;"].join("\n"), db);
  assert.notEqual(result.status, 0, `expected a refusal: ${script}`);
  return {
    sqlstate: sqlstateOf(result.stderr),
    message: /ERROR:\s+[0-9A-Z]{5}:\s+(.*)/.exec(result.stderr)?.[1] ?? "",
  };
}

// An owner script that must succeed, inside a transaction rolled back.
function acceptedThenRolledBack(script, db = DB) {
  const result = psql(["begin;", script, "rollback;"].join("\n"), db);
  assert.equal(result.status, 0, `${script}\n${result.stderr}`);
  return result.stdout.trim();
}

function lit(value) {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

// The session lines of one request: a role, a JWT subject and the JWT claims
// (aal1 for the clients of this proof).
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

// One statement as a request, in its own committed transaction: the last
// output line, or "ERROR <sqlstate>".
function as(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "commit;",
      "",
    ].join("\n"),
  );
  if (result.status === 0) {
    const lines = result.stdout.trim().split("\n");
    return lines[lines.length - 1];
  }
  return `ERROR ${sqlstateOf(result.stderr)}`;
}

// Every output line of one statement as a request, in its own committed
// transaction.
function rowsAs(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "commit;",
      "",
    ].join("\n"),
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout
    .trim()
    .split("\n")
    .filter((line) => line !== "" && line !== "t");
}

const uid = () => randomUUID();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ms = (timestamp) => Date.parse(timestamp);

const fixtureFor = (db) => `
create database ${db} template template0 encoding 'UTF8' locale 'C';
\\connect ${db}
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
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
    path.join(os.tmpdir(), "rosuno-dev-001-staff-dashboard-db-proof-"),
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
    .filter(
      (f) =>
        f.endsWith(".sql") &&
        // PS-A7 step 2 (the completeness gate) is applied only by the consultation
        // timing proof: this proof's commitments predate it.
        !f.includes("_ps_a7_timing_configuration_step2_gate"),
    )
    .sort();
}

// Applies the files in order, each in one transaction; answers the notices of
// this proof's migration.
function applyMigrationsTo(db, files) {
  let notices = null;
  for (const file of files) {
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
    assert.equal(result.status, 0, `${db} ${file}: ${result.stderr}`);
    if (file === OWN_MIGRATION) {
      notices = [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map(
        (match) => match[1],
      );
    }
  }
  return notices;
}

// The migration set, its order and its registration.
function applyMigrations() {
  const files = migrationFiles();
  const own = files.indexOf(OWN_MIGRATION);
  assert.ok(own > 0, `${OWN_MIGRATION} is present`);
  assert.equal(
    files[own - 1],
    PREVIOUS_MIGRATION,
    "the staff dashboard migration directly follows the discovery refinements migration",
  );
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION)),
  );
  const registered = JSON.parse(
    fs.readFileSync(
      path.join(
        REPOSITORY_ROOT,
        "governance/migrations/reviewed-migrations.json",
      ),
      "utf8",
    ),
  ).migrations;
  const id = OWN_MIGRATION.replace(/\.sql$/, "");
  const previous = PREVIOUS_MIGRATION.replace(/\.sql$/, "");
  const row = registered.find(
    (migration) =>
      migration.artifact_path === `supabase/migrations/${OWN_MIGRATION}`,
  );
  const before = registered.find(
    (migration) => migration.migration_id === previous,
  );
  assert.ok(row, `${OWN_MIGRATION} is registered`);
  assert.equal(row.migration_id, id);
  assert.equal(row.migration_kind, "product");
  assert.equal(row.sequence, before.sequence + 1);
  assert.equal(row.sequence, 90);
  assert.deepEqual(row.depends_on, [previous]);
  assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
  assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
  assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan !== "");
  const lifecycle = assertRegisteredLifecycle(row);
  const program = JSON.parse(
    fs.readFileSync(
      path.join(REPOSITORY_ROOT, "governance/work-items/index.json"),
      "utf8",
    ),
  ).work_items.find((item) => item.work_item_id === PROGRAM_WORK_ITEM);
  assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(own + 1), [], OWN_MIGRATION);
  report.migrations.registration = {
    sequence: row.sequence,
    lifecycle,
    later: files.slice(own + 1),
  };
  sql(ROLES, "postgres");
  sql(fixtureFor(DB), "postgres");
  sql(fixtureFor(BASE_DB), "postgres");
  sql(fixtureFor(INVENTORY_DB), "postgres");
  report.migrations.notices = applyMigrationsTo(DB, files);
  applyMigrationsTo(BASE_DB, files.slice(0, own));
  applyMigrationsTo(INVENTORY_DB, files.slice(0, own + 1));
  report.migrations.applied = files.length;
  report.migrations.base_applied = own;
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

let failed = false;

async function check(name, body) {
  try {
    const detail = await body();
    report.checks.push({
      name,
      result: "PASS",
      ...(detail === undefined ? {} : { detail }),
    });
    process.stderr.write(`[dev-001-staff-dashboard-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-staff-dashboard-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration, people and operational records (test data only)
// ---------------------------------------------------------------------------

const world = { licences: 0 };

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

function newJurisdiction(code) {
  const id = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', 'unsupported');`,
  );
  return id;
}

function policy(type, jurisdiction, parameters) {
  sql(
    `insert into public.policy_versions (policy_type_code, jurisdiction_id, version_label, parameters, status, effective_from, development_only)
     values (${lit(type)}, ${lit(jurisdiction)}, ${lit(`synthetic-${type}-${uid().slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
}

const ELIGIBILITY = Object.freeze({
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

const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: 900,
  scheduled_request_response_window_seconds: 3600,
});

// DEV-001 release 6 staging fixes (P4, fixture robustness): the synthetic
// attorneys' availability zone, a whole-hour offset from UTC chosen when the
// proof starts so that local midnight, where one day's availability window
// ends and the next begins, falls about twelve hours from now. A Talk Now
// Request (now to now plus its length) or a slot starting near now is then
// inside one window whatever the hour the proof runs (with 'UTC' such
// fixtures crossed midnight shortly before 24:00 UTC and were refused as
// outside_availability), and slots on UTC whole and half hours never
// straddle a window's end. Every assertion is unchanged.
// (Etc/GMT names invert the sign: Etc/GMT-5 is five hours ahead of UTC.)
const AVAILABILITY_ZONE = (() => {
  const offset = 12 - new Date().getUTCHours();
  return offset === 0
    ? "UTC"
    : offset > 0
      ? `Etc/GMT-${offset}`
      : `Etc/GMT+${-offset}`;
})();

// A listed attorney (an approved profile, fresh licence evidence, all-day
// availability, optionally live now) in each given jurisdiction.
function listedAttorney(name, jurisdictions, { live = false } = {}) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 5); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    world.licences += 1;
    const licence = uid();
    const evidence = uid();
    sql(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-SD-LIC-${String(world.licences).padStart(4, "0")}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.owner.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    sql(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  if (live) {
    const session = uid();
    sql(
      `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
       insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
         values ('${profile}', '${session}', now(), now() + interval '2 hours');`,
    );
  }
  return { ...account, profile, name };
}

// Owner planting with triggers and deferred checks bypassed (the disposable
// cluster's superuser), from consistent synthetic values: the dashboard reads
// only join these rows.
const plant = (statements) =>
  sql(
    `set session_replication_role = replica;\n${statements}\nreset session_replication_role;`,
  );

const at = (expression) => `now() + interval '${expression}'`;

function plantRequest(
  jurisdiction,
  { state, path, deadline = null, hold = null, expired = false },
) {
  const referral = uid();
  const request = uid();
  world.ordinal += 1;
  plant(
    `insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${world.intake}', '${world.lawyer}', '${jurisdiction}', ${world.ordinal}, 'client_selected');
     insert into public.consultation_requests (id, intake_id, client_id, selected_attorney_id, referral_id, request_path, referral_policy_version_id, requested_modality, requested_duration_minutes, state, response_deadline_at, accepted_at, expired_at, created_at)
       values ('${request}', '${world.intake}', '${world.client}', '${world.lawyer}', '${referral}', '${path}', '${world.referralPolicy}', 'synthetic_video', 30, '${state}', ${deadline === null ? "null" : at(deadline)}, ${state === "accepted" ? "now() - interval '5 days'" : "null"}, ${expired ? "now() - interval '1 hour'" : "null"}, now() - interval '6 days');
     ${
       hold === null
         ? ""
         : `insert into public.slot_holds (consultation_request_id, attorney_id, slot_start_at, slot_end_at, held_at, expires_at) values ('${request}', '${world.lawyer}', ${at(hold)}, ${at(hold)} + interval '30 minutes', now() - interval '5 minutes', ${at("1 hour")});`
     }`,
  );
  return { referral, request, jurisdiction };
}

function plantConsultation(
  jurisdiction,
  { state, path, booking = null, startedAgo = null, endedAgo = null },
) {
  const { request } = plantRequest(jurisdiction, { state: "accepted", path });
  const consultation = uid();
  plant(
    `insert into public.consultations (id, consultation_request_id, client_id, attorney_id, request_path, referral_policy_version_id, modality, state, started_at, ended_at, created_at)
       values ('${consultation}', '${request}', '${world.client}', '${world.lawyer}', '${path}', '${world.referralPolicy}', 'synthetic_video', '${state}', ${startedAgo === null ? "null" : `now() - interval '${startedAgo}'`}, ${endedAgo === null ? "null" : `now() - interval '${endedAgo}'`}, now() - interval '5 days');
     ${
       booking === null
         ? ""
         : `insert into public.bookings (consultation_id, attorney_id, client_id, starts_at, ends_at, status, created_at) values ('${consultation}', '${world.lawyer}', '${world.client}', ${at(booking)}, ${at(booking)} + interval '30 minutes', 'confirmed', now() - interval '5 days');`
     }`,
  );
  return { consultation, request, jurisdiction };
}

function seedRecords() {
  world.ordinal = 0;
  world.owner = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  policy("bookability", null, { presence_window_seconds: 600 });
  world.A = newJurisdiction("SYN_SD_A");
  world.B = newJurisdiction("SYN_SD_B");
  world.C = newJurisdiction("SYN_SD_C");
  world.W = newJurisdiction("SYN_SD_W");
  for (const id of [world.A, world.B, world.C, world.W]) {
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, SCHEDULING);
  }
  world.referralPolicy = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, version_label, parameters, status, effective_from, development_only)
     values ('${world.referralPolicy}', 'referral', '${world.A}', 'synthetic-referral', '{"outcome_codes": ["synthetic_closed"]}'::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
  // The planted records' participants (one client and one attorney).
  const clientAccount = newAccount();
  const lawyerAccount = newAccount();
  world.client = uid();
  world.intake = uid();
  world.lawyer = uid();
  world.lawyerUser = lawyerAccount.user;
  plant(
    `insert into public.client_profiles (id, user_id) values ('${world.client}', '${clientAccount.user}');
     insert into public.intakes (id, client_id, state) values ('${world.intake}', '${world.client}', 'active');
     insert into public.attorney_profiles (id, user_id, profile_state, display_name) values ('${world.lawyer}', '${lawyerAccount.user}', 'approved', 'Synthetic Planted Attorney'); ${LIVE(lawyerAccount.user)}`,
  );
  world.records = {};
  for (const [key, j] of [
    ["A", world.A],
    ["B", world.B],
  ]) {
    const r = {};
    r.awaitingInstant = plantRequest(j, {
      state: "awaiting_attorney",
      path: "instant",
      deadline: "10 minutes",
    });
    r.awaitingHeld = plantRequest(j, {
      state: "awaiting_attorney",
      path: "scheduled",
      deadline: "1 hour",
      hold: "2 days",
    });
    r.awaitingFar = plantRequest(j, {
      state: "awaiting_attorney",
      path: "scheduled",
      deadline: "2 hours",
      hold: "20 days",
    });
    r.expired = plantRequest(j, {
      state: "expired",
      path: "instant",
      expired: true,
    });
    r.upcoming = plantConsultation(j, {
      state: "scheduled",
      path: "scheduled",
      booking: "1 day",
    });
    r.farUpcoming = plantConsultation(j, {
      state: "scheduled",
      path: "scheduled",
      booking: "20 days",
    });
    r.live = plantConsultation(j, {
      state: "live",
      path: "instant",
      startedAgo: "10 minutes",
    });
    r.stale = plantConsultation(j, {
      state: "scheduled",
      path: "scheduled",
      booking: "-3 days",
    });
    r.terminal = plantConsultation(j, {
      state: "completed",
      path: "instant",
      startedAgo: "4 days",
      endedAgo: "4 days",
    });
    r.instantReady = plantConsultation(j, { state: "ready", path: "instant" });
    // Complaints in each state; reviews; break-glass grants.
    plant(
      `insert into public.complaint_cases (complainant_user_id, jurisdiction_id, consultation_id, state, opened_at, assigned_to_user_id) values
         ('${clientAccount.user}', '${j}', '${r.terminal.consultation}', 'opened', now() - interval '3 days', null),
         ('${clientAccount.user}', '${j}', '${r.stale.consultation}', 'in_review', now() - interval '2 days', '${world.owner.user}'),
         ('${clientAccount.user}', '${j}', '${r.live.consultation}', 'escalated', now() - interval '1 day', '${world.owner.user}');
       insert into public.complaint_cases (complainant_user_id, jurisdiction_id, consultation_id, state, opened_at, assigned_to_user_id, resolved_at, resolution_code) values
         ('${clientAccount.user}', '${j}', '${r.farUpcoming.consultation}', 'resolved', now() - interval '4 days', '${world.owner.user}', now() - interval '1 day', 'synthetic_resolution');
       insert into public.reviews (consultation_id, client_id, rating, state, submitted_at) values ('${r.terminal.consultation}', '${world.client}', 4, 'submitted', now() - interval '1 day');
       insert into public.reviews (consultation_id, client_id, rating, state, submitted_at, published_at, moderated_at) values ('${r.stale.consultation}', '${world.client}', 5, 'published', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');
       insert into public.break_glass_grants (requested_by_user_id, resource_type, resource_id, reason, requested_at) values ('${world.owner.user}', 'consultation', '${r.live.consultation}', 'Synthetic reason', now() - interval '30 minutes');
       insert into public.break_glass_grants (requested_by_user_id, resource_type, resource_id, reason, requested_at, approved_by_user_id, approved_at, expires_at) values ('${world.owner.user}', 'consultation', '${r.live.consultation}', 'Synthetic reason', now() - interval '20 minutes', '${clientAccount.user}', now() - interval '10 minutes', now() + interval '1 hour');`,
    );
    world.records[key] = r;
  }
  // Global records: data requests, exceptions, jobs and notifications.
  plant(
    `insert into public.data_requests (requester_user_id, request_type, state, submitted_at) values
       ('${clientAccount.user}', 'access', 'submitted', now() - interval '2 days'),
       ('${clientAccount.user}', 'export', 'in_review', now() - interval '1 day');
     insert into public.data_requests (requester_user_id, request_type, state, submitted_at, decided_at, decided_by_user_id, outcome_code) values
       ('${clientAccount.user}', 'deletion', 'decided', now() - interval '3 days', now() - interval '1 day', '${world.owner.user}', 'denied');
     insert into public.reconciliation_exceptions (source_type, canonical_type, exception_type, severity, detected_at, status, evidence_reference) values
       ('payment_transaction', 'payment_transaction', 'capture_failed', 'high', now() - interval '3 hours', 'open', '{}'::jsonb),
       ('payment_transaction', 'payment_transaction', 'dispute_opened', 'critical', now() - interval '2 hours', 'open', '{}'::jsonb),
       ('attorney_profile', 'attorney_profile', 'eligibility_change_review', 'medium', now() - interval '5 hours', 'open', '{}'::jsonb),
       ('consultation', 'consultation', 'media_room_missing', 'low', now() - interval '1 hour', 'open', '{}'::jsonb);
     insert into public.reconciliation_exceptions (source_type, canonical_type, exception_type, severity, detected_at, status, evidence_reference, resolved_at, resolution_notes) values
       ('payment_transaction', 'payment_transaction', 'capture_failed', 'low', now() - interval '9 hours', 'resolved', '{}'::jsonb, now() - interval '8 hours', 'Synthetic resolution');
     insert into public.operational_jobs (job_type, state, available_at, max_attempts, failed_at) values
       ('synthetic_job', 'escalated', now() - interval '1 day', 3, now() - interval '20 hours'),
       ('synthetic_job', 'escalated', now() - interval '1 day', 3, now() - interval '10 hours'),
       ('synthetic_job', 'pending', now(), 3, null);
     insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, failed_at) values
       ('${clientAccount.user}', 'request_accepted', 'consultation_request.accepted', '${world.records.A.upcoming.request}', 'email', 'permanently_failed', now() - interval '3 hours'),
       ('${clientAccount.user}', 'request_accepted', 'consultation_request.accepted', '${world.records.B.upcoming.request}', 'email', 'retrying', null);`,
  );
  // Profiles under review (licensed in A and in B) and practice-area work.
  world.area = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${world.area}', 'syn_sd_area', 'Synthetic SD area', true);`,
  );
  world.reviewed = {};
  for (const [key, j] of [
    ["A", world.A],
    ["B", world.B],
  ]) {
    const account = newAccount();
    const profile = uid();
    plant(
      `insert into public.attorney_profiles (id, user_id, profile_state, display_name, updated_at) values ('${profile}', '${account.user}', 'under_review', 'Synthetic Applicant ${key}', now() - interval '2 days'); ${LIVE(account.user)}
       insert into public.licenses (attorney_id, jurisdiction_id, license_number, reported_status) values ('${profile}', '${j}', 'SYN-SD-UR-${key}', 'synthetic-active');`,
    );
    world.reviewed[key] = { ...account, profile };
  }
  world.selfStaff = newAccount();
  world.selfProfile = uid();
  plant(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name) values ('${world.selfProfile}', '${world.selfStaff.user}', 'approved', 'Synthetic Staff Attorney'); ${LIVE(world.selfStaff.user)}
     insert into public.licenses (attorney_id, jurisdiction_id, license_number, reported_status) values ('${world.selfProfile}', '${world.A}', 'SYN-SD-SELF', 'synthetic-active');`,
  );
  const membership = (attorney, j, request) => {
    const z = uid();
    plant(
      `insert into public.practice_area_authorisations (id, attorney_id, jurisdiction_id, practice_area_id, status, requested_at) values ('${z}', '${attorney}', '${j}', '${world.area}', 'requested', now() - interval '3 days');
       ${
         request === null
           ? ""
           : `insert into public.practice_area_requests (attorney_id, jurisdiction_id, practice_area_id, authorisation_id, origin, request_kind, state, submitted_at) values ('${attorney}', '${j}', '${world.area}', '${z}', 'supplemental', 'area', '${request}', now() - interval '2 days');`
       }`,
    );
  };
  membership(world.reviewed.A.profile, world.A, "submitted");
  membership(world.reviewed.B.profile, world.B, "information_requested");
  membership(world.lawyer, world.A, null);
  // The staff member's own profile is never in their own queue.
  membership(world.selfProfile, world.A, "submitted");
}

function seedMarketplace() {
  world.listed = {
    a1: listedAttorney("Synthetic Listed One", [world.A], { live: true }),
    a2: listedAttorney("Synthetic Listed Two", [world.A, world.B]),
    w1: listedAttorney("Synthetic Waitlisted", [world.W]),
  };
  sql(
    `update public.jurisdictions set lifecycle_state = 'waitlist' where id = '${world.W}';`,
  );
}

const CAPABILITIES = Object.freeze([
  "view_referral_operations",
  "manage_consultation_operations",
  "manage_attorney_verification",
  "manage_complaints",
  "moderate_reviews",
  "manage_data_requests",
  "manage_financial_operations",
  "manage_compliance_reviews",
  "approve_break_glass",
  "view_operations",
]);

function staffMember({ grants = [], state = "active", account = null }) {
  const person = account ?? newAccount();
  plant(
    `insert into public.staff_profiles (user_id, staff_state) values ('${person.user}', '${state}');
     ${grants
       .map(
         (g) =>
           `insert into public.capability_grants (user_id, capability_code, jurisdiction_id, granted_by_user_id, granted_at, expires_at, revoked_at, resource_scope) values ('${person.user}', '${g.capability}', ${lit(g.jurisdiction ?? null)}, '${world.owner.user}', ${g.grantedAt ?? "now() - interval '1 day'"}, ${g.expiresAt ?? "null"}, ${g.revokedAt ?? "null"}, ${g.resourceScope ? `'${JSON.stringify(g.resourceScope)}'::jsonb` : "null"});`,
       )
       .join("\n")}`,
  );
  return person;
}

function seedStaff() {
  world.G = staffMember({
    grants: CAPABILITIES.map((capability) => ({ capability })),
  });
  world.SA = staffMember({
    grants: CAPABILITIES.map((capability) => ({
      capability,
      jurisdiction: world.A,
    })),
  });
  world.N = staffMember({});
  world.R = staffMember({
    grants: CAPABILITIES.map((capability) => ({
      capability,
      revokedAt: "now() - interval '1 hour'",
    })),
  });
  world.E = staffMember({
    grants: CAPABILITIES.map((capability) => ({
      capability,
      grantedAt: "now() - interval '2 days'",
      expiresAt: "now() - interval '1 hour'",
    })),
  });
  world.X = staffMember({
    grants: CAPABILITIES.map((capability) => ({
      capability,
      resourceScope: { synthetic: true },
    })),
  });
  world.I = staffMember({
    grants: CAPABILITIES.map((capability) => ({ capability })),
    state: "deactivated",
  });
  // A reviewer of jurisdiction C only, where nothing is waiting.
  world.Z = staffMember({
    grants: [
      { capability: "moderate_reviews", jurisdiction: world.C },
      { capability: "manage_complaints", jurisdiction: world.C },
    ],
  });
  // A verification reviewer who is also an attorney with a waiting request.
  world.SELF = staffMember({
    grants: [{ capability: "manage_attorney_verification" }],
    account: world.selfStaff,
  });
}

// ---------------------------------------------------------------------------
// Reads as staff
// ---------------------------------------------------------------------------

const asStaff = (person, statement, aal = "aal2") =>
  rowsAs("authenticated", person.auth, statement, { aal });

function counts(person, aal = "aal2") {
  return Object.fromEntries(
    asStaff(
      person,
      "select q.queue || '|' || q.value || '|' || coalesce(q.marker_at::text, '') from public.staff_queue_counts() q;",
      aal,
    ).map((line) => {
      const [queue, value, marker] = line.split("|");
      return [queue, { value: Number(value), marker: marker || null }];
    }),
  );
}

const rowCount = (person, statement) =>
  asStaff(person, `select count(*) from (${statement}) as x;`).map(Number)[0];

function schedule(person, days, aal = "aal2") {
  return asStaff(
    person,
    `select row_to_json(s)::text from public.staff_dashboard_schedule(${days === null ? "null" : days}) s;`,
    aal,
  ).map((line) => JSON.parse(line));
}

function marketplace(person, aal = "aal2") {
  return asStaff(
    person,
    "select row_to_json(m)::text from public.staff_marketplace_counts() m;",
    aal,
  ).map((line) => JSON.parse(line));
}

function summary(person, metric, dimension) {
  return rowCount(
    person,
    `select 1 from public.staff_operations_summary() s, generate_series(1, s.value::integer) where s.metric = '${metric}' and s.dimension = '${dimension}'`,
  );
}

// ---------------------------------------------------------------------------
// MIG: the migration and the catalog it leaves
// ---------------------------------------------------------------------------

const CATALOG_QUERIES = Object.freeze({
  relations:
    "select coalesce(string_agg(relkind::text || ':' || relname || ':' || relrowsecurity::text || ':' || relforcerowsecurity::text, '|' order by relname), '') from pg_class where relnamespace = 'public'::regnamespace;",
  columns:
    "select coalesce(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), '|' order by table_name, ordinal_position), '') from information_schema.columns where table_schema = 'public';",
  constraints:
    "select coalesce(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), '|' order by conrelid::regclass::text, conname), '') from pg_constraint where connamespace = 'public'::regnamespace;",
  indexes:
    "select coalesce(string_agg(indexdef, '|' order by indexname), '') from pg_indexes where schemaname = 'public';",
  triggers:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), '|' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, '|' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  views:
    "select coalesce(string_agg(viewname, '|' order by viewname), '') from pg_views where schemaname = 'public';",
  capability_codes:
    "select coalesce(string_agg(capability_code, '|' order by capability_code), '') from public.capability_definitions;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, '|' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');",
  function_attributes:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || pg_get_function_result(p.oid) || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || p.proowner::regrole::text || ':' || coalesce(array_to_string(p.proacl, ';'), ''), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
  function_comments:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
  function_bodies:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
});

function listingDelta(name) {
  const before = sql(CATALOG_QUERIES[name], BASE_DB).split("|").filter(Boolean);
  const after = sql(CATALOG_QUERIES[name], INVENTORY_DB)
    .split("|")
    .filter(Boolean);
  const had = new Set(before);
  const has = new Set(after);
  return {
    added: after.filter((entry) => !had.has(entry)).sort(),
    removed: before.filter((entry) => !has.has(entry)).sort(),
  };
}

const namesOf = (entries) => entries.map((entry) => entry.split(":")[0]).sort();

const NEW_FUNCTIONS = Object.freeze(
  [
    "staff_dashboard_schedule(integer)",
    "staff_marketplace_counts()",
    "staff_queue_counts()",
  ].sort(),
);

async function migrationChecks() {
  await check(
    "MIG-1 the staff dashboard migration follows the discovery refinements migration, its bytes are the pinned bytes, it is registered as sequence 90 (the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly the three function creations, their revokes and grants to authenticated, and their comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 3);
      const outside = text
        .replace(body, "as <body>;")
        .replace(/'(?:[^']|'')*'/g, "<text>")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .map((s) => s.replace(/ returns [\s\S]* as <body>$/, " … as <body>"));
      assert.deepEqual(outside, [
        "create function public.staff_queue_counts() … as <body>",
        "create function public.staff_dashboard_schedule(p_days integer) … as <body>",
        "create function public.staff_marketplace_counts() … as <body>",
        "revoke all on function public.staff_queue_counts() from public, anon, authenticated, service_role",
        "grant execute on function public.staff_queue_counts() to authenticated",
        "revoke all on function public.staff_dashboard_schedule(integer) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_dashboard_schedule(integer) to authenticated",
        "revoke all on function public.staff_marketplace_counts() from public, anon, authenticated, service_role",
        "grant execute on function public.staff_marketplace_counts() to authenticated",
        "comment on function public.staff_queue_counts() is <text>",
        "comment on function public.staff_dashboard_schedule(integer) is <text>",
        "comment on function public.staff_marketplace_counts() is <text>",
      ]);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the three new functions (stable, security definer, the pinned search_path, owner postgres, EXECUTE for authenticated only, each with its comment): no relation, column, constraint, index, trigger, policy, type, view, capability or table grant changes, and no existing function changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name.startsWith("function_")) {
          assert.deepEqual(namesOf(delta.added), NEW_FUNCTIONS, name);
          assert.deepEqual(delta.removed, [], name);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      for (const fn of NEW_FUNCTIONS) {
        assert.equal(
          sql(
            `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || array_to_string(proacl, ';') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
            INVENTORY_DB,
          ),
          "s:true:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres",
          fn,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// QC: queue counts
// ---------------------------------------------------------------------------

const GLOBAL_ONLY = Object.freeze([
  "data_requests.submitted",
  "data_requests.in_review",
  "finance.exceptions_open",
  "finance.disputes_open",
  "review_exceptions.compliance",
  "review_exceptions.operations",
  "operations.jobs_escalated",
  "operations.notifications_failed",
]);

const ALL_QUEUES = Object.freeze([
  "requests.awaiting_attorney",
  "consultations.live",
  "consultations.outcome_due",
  "verification.under_review",
  "practice_areas.waiting",
  "practice_areas.information_requested",
  "complaints.opened",
  "complaints.in_review",
  "complaints.escalated",
  "reviews.submitted",
  ...GLOBAL_ONLY.slice(0, 4),
  "review_exceptions.compliance",
  "review_exceptions.operations",
  "break_glass.requested",
  "operations.jobs_escalated",
  "operations.notifications_failed",
]);

// Each count as its cited queue read lists it for the same caller.
function queueReads(person) {
  const reads = {
    "requests.awaiting_attorney": rowCount(
      person,
      "select 1 from public.staff_referrals(0) where request_state = 'awaiting_attorney'",
    ),
    "consultations.outcome_due": rowCount(
      person,
      "select 1 from public.staff_stale_consultations(0)",
    ),
    "verification.under_review": rowCount(
      person,
      "select 1 from public.staff_compliance_summary() s, generate_series(1, s.value::integer) where s.metric = 'attorney_profiles' and s.dimension = 'under_review'",
    ),
    "practice_areas.waiting": rowCount(
      person,
      "select 1 from public.staff_practice_area_queue('waiting', 0)",
    ),
    "practice_areas.information_requested": rowCount(
      person,
      "select 1 from public.staff_practice_area_queue('information_requested', 0)",
    ),
    "reviews.submitted": rowCount(
      person,
      "select 1 from public.staff_review_queue('submitted', 0)",
    ),
    "break_glass.requested": rowCount(
      person,
      "select 1 from public.staff_break_glass_queue('requested', 0)",
    ),
  };
  for (const state of ["opened", "in_review", "escalated"]) {
    reads[`complaints.${state}`] = rowCount(
      person,
      `select 1 from public.staff_complaint_queue('${state}', 0)`,
    );
  }
  for (const state of ["submitted", "in_review"]) {
    reads[`data_requests.${state}`] = rowCount(
      person,
      `select 1 from public.staff_data_request_queue('${state}', 0)`,
    );
  }
  reads["finance.exceptions_open"] = rowCount(
    person,
    "select 1 from public.staff_finance_exceptions('open', 0)",
  );
  reads["finance.disputes_open"] = rowCount(
    person,
    "select 1 from public.staff_finance_exceptions('open', 0) where exception_type = 'dispute_opened'",
  );
  for (const family of ["compliance", "operations"]) {
    reads[`review_exceptions.${family}`] = rowCount(
      person,
      `select 1 from public.staff_review_exceptions('${family}', 'open', 0)`,
    );
  }
  return reads;
}

async function countChecks() {
  await check(
    "QC-1 parity: for the global holder and for the jurisdiction-scoped holder, every count equals the row count of its cited queue read for the same caller; the live and request counts, escalated jobs and failed email notifications equal staff_operations_summary for the global holder; the markers are the earliest times (the request marker is the next deadline still ahead)",
    () => {
      const detail = {};
      for (const [label, person] of [
        ["G", world.G],
        ["S_A", world.SA],
      ]) {
        const answered = counts(person);
        const reads = queueReads(person);
        for (const [queue, expected] of Object.entries(reads)) {
          if (Object.hasOwn(answered, queue)) {
            assert.equal(answered[queue].value, expected, `${label} ${queue}`);
          }
        }
        detail[label] = Object.fromEntries(
          Object.entries(answered).map(([q, v]) => [q, v.value]),
        );
      }
      const g = counts(world.G);
      assert.deepEqual(Object.keys(g), ALL_QUEUES);
      assert.equal(
        g["consultations.live"].value,
        summary(world.G, "consultations", "live"),
      );
      assert.equal(
        g["requests.awaiting_attorney"].value,
        summary(world.G, "requests", "awaiting_attorney"),
      );
      assert.equal(
        g["operations.jobs_escalated"].value,
        summary(world.G, "jobs", "escalated"),
      );
      assert.equal(
        g["operations.notifications_failed"].value,
        summary(world.G, "notifications", "permanently_failed"),
      );
      // The fixture's own expectations (two jurisdictions of planted records).
      assert.equal(g["requests.awaiting_attorney"].value, 6);
      assert.equal(g["consultations.live"].value, 2);
      assert.ok(g["consultations.outcome_due"].value >= 2);
      assert.equal(g["complaints.opened"].value, 2);
      assert.equal(g["reviews.submitted"].value, 2);
      assert.equal(g["break_glass.requested"].value, 2);
      assert.equal(g["finance.exceptions_open"].value, 2);
      assert.equal(g["finance.disputes_open"].value, 1);
      assert.equal(g["operations.jobs_escalated"].value, 2);
      // The next deadline still ahead: the instant requests' 10 minutes.
      const deadline = ms(g["requests.awaiting_attorney"].marker);
      assert.ok(
        deadline > Date.now() && deadline < Date.now() + 15 * 60 * 1000,
      );
      return detail;
    },
  );
  await check(
    "QC-2 scope: the jurisdiction-scoped holder counts only its jurisdiction's records, and the global-only sections (data requests, finance, exception families, operations) are absent for it although it holds scoped grants of those capabilities",
    () => {
      const g = counts(world.G);
      const a = counts(world.SA);
      for (const queue of GLOBAL_ONLY) {
        assert.equal(Object.hasOwn(a, queue), false, queue);
      }
      assert.equal(a["requests.awaiting_attorney"].value, 3);
      assert.equal(a["consultations.live"].value, 1);
      assert.equal(a["complaints.opened"].value, 1);
      assert.equal(a["reviews.submitted"].value, 1);
      assert.equal(a["break_glass.requested"].value, 1);
      assert.equal(a["verification.under_review"].value, 1);
      assert.ok(
        a["requests.awaiting_attorney"].value <
          g["requests.awaiting_attorney"].value,
      );
    },
  );
  await check(
    "QC-3 a held section is present with zeros where nothing waits in its scope, an unheld one is absent, and a staff member with no grant gets nothing; a reviewer's own attorney profile is never in their own practice-area count",
    () => {
      const z = counts(world.Z);
      assert.deepEqual(z, {
        "complaints.opened": { value: 0, marker: null },
        "complaints.in_review": { value: 0, marker: null },
        "complaints.escalated": { value: 0, marker: null },
        "reviews.submitted": { value: 0, marker: null },
      });
      assert.deepEqual(counts(world.N), {});
      const self = counts(world.SELF);
      const g = counts(world.G);
      assert.equal(
        self["practice_areas.waiting"].value,
        g["practice_areas.waiting"].value - 1,
      );
      assert.equal(
        self["practice_areas.waiting"].value,
        rowCount(
          world.SELF,
          "select 1 from public.staff_practice_area_queue('waiting', 0)",
        ),
      );
    },
  );
}

// ---------------------------------------------------------------------------
// SC: the schedule
// ---------------------------------------------------------------------------

async function scheduleChecks() {
  await check(
    "SC-1 the schedule holds exactly the in-window upcoming, live and unbooked instant consultations for the consultation gate and the awaiting requests (respond-by and held slot) for the referral gate, by time; terminal, stale, expired and out-of-window rows are excluded; the scoped holder sees only its jurisdiction; 0, 15 or no days answer nothing; at most 200 rows",
    () => {
      const rows = schedule(world.G, 14);
      const ids = new Set(rows.map((r) => r.item_id));
      for (const key of ["A", "B"]) {
        const r = world.records[key];
        for (const included of [
          r.upcoming.consultation,
          r.live.consultation,
          r.instantReady.consultation,
          r.awaitingInstant.request,
          r.awaitingHeld.request,
        ]) {
          assert.ok(ids.has(included), `${key} ${included}`);
        }
        for (const excluded of [
          r.stale.consultation,
          r.terminal.consultation,
          r.farUpcoming.consultation,
          r.expired.request,
          r.awaitingFar.request,
        ]) {
          assert.equal(ids.has(excluded), false, `${key} ${excluded}`);
        }
      }
      assert.equal(rows.length, 10);
      const keys = rows.map((r) => [
        ms(r.starts_at ?? r.respond_by ?? "9999-12-31T00:00:00Z"),
        r.item_kind,
        r.item_id,
      ]);
      const sorted = [...keys].sort(
        (x, y) =>
          x[0] - y[0] ||
          (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] < y[2] ? -1 : 1),
      );
      assert.deepEqual(keys, sorted);
      const held = rows.find(
        (r) => r.item_id === world.records.A.awaitingHeld.request,
      );
      assert.equal(held.item_kind, "request");
      assert.ok(held.starts_at !== null && held.respond_by !== null);
      assert.equal(held.request_path, "scheduled");
      assert.equal(held.modality, "synthetic_video");
      assert.equal(held.duration_minutes, 30);
      const scoped = schedule(world.SA, 14);
      assert.equal(scoped.length, 5);
      assert.ok(scoped.every((r) => r.jurisdiction_id === world.A));
      for (const days of [0, 15, null]) {
        assert.deepEqual(schedule(world.G, days), [], String(days));
      }
      assert.equal(
        // A one-day window leaves out the slot held two days ahead (its
        // request is not shown without its slot in the window).
        schedule(world.G, 1).some(
          (r) => r.item_id === world.records.A.awaitingHeld.request,
        ),
        false,
      );
      // At most 200 rows (205 more unbooked instant consultations).
      for (let n = 0; n < 205; n += 1) {
        plantConsultation(world.A, { state: "ready", path: "instant" });
      }
      assert.equal(schedule(world.G, 14).length, 200);
      return { rows: rows.length };
    },
  );
  await check(
    "SC-2 the schedule's result columns are exactly the allowlist (no participant identity)",
    () => {
      assert.equal(
        sql(
          "select pg_get_function_result('public.staff_dashboard_schedule(integer)'::regprocedure);",
        ),
        "TABLE(item_kind text, item_id uuid, jurisdiction_id uuid, state text, request_path text, modality text, duration_minutes integer, starts_at timestamp with time zone, ends_at timestamp with time zone, respond_by timestamp with time zone)",
      );
      assert.equal(
        sql(
          "select pg_get_function_result('public.staff_queue_counts()'::regprocedure);",
        ),
        "TABLE(queue text, value bigint, marker_at timestamp with time zone)",
      );
      assert.equal(
        sql(
          "select pg_get_function_result('public.staff_marketplace_counts()'::regprocedure);",
        ),
        "TABLE(jurisdiction_id uuid, listed bigint, available_now bigint, scheduled bigint)",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// MK: marketplace counts
// ---------------------------------------------------------------------------

const directoryCount = (jurisdiction, availability) =>
  Number(
    sql(
      `select count(*) from public.public_attorney_directory('${jurisdiction}', null, '${availability}', 1);`,
    ),
  );

async function marketplaceChecks() {
  await check(
    "MK-1 per listed jurisdiction the counts equal the public directory's (any, instant, scheduled); the waitlisted jurisdiction is excluded; the total counts an attorney listed in two jurisdictions once",
    () => {
      const startedAt = Date.now();
      const rows = marketplace(world.G);
      const elapsed = Date.now() - startedAt;
      const per = rows.filter((r) => r.jurisdiction_id !== null);
      assert.deepEqual(
        per.map((r) => r.jurisdiction_id).sort(),
        [world.A, world.B].sort(),
      );
      for (const row of per) {
        assert.equal(row.listed, directoryCount(row.jurisdiction_id, "any"));
        assert.equal(
          row.available_now,
          directoryCount(row.jurisdiction_id, "instant"),
        );
        assert.equal(
          row.scheduled,
          directoryCount(row.jurisdiction_id, "scheduled"),
        );
      }
      const total = rows.at(-1);
      assert.equal(total.jurisdiction_id, null);
      assert.equal(total.listed, 2);
      assert.equal(total.available_now, 1);
      assert.equal(
        total.listed < per.reduce((sum, r) => sum + r.listed, 0),
        true,
      );
      return { rows, elapsed_ms: elapsed };
    },
  );
}

// ---------------------------------------------------------------------------
// N: who gets nothing, privileges and no writes
// ---------------------------------------------------------------------------

const TABLES = Object.freeze([
  "consultations",
  "consultation_requests",
  "referrals",
  "complaint_cases",
  "reviews",
  "data_requests",
  "reconciliation_exceptions",
  "break_glass_grants",
  "operational_jobs",
  "notifications",
  "audit_events",
  "eligibility_evaluations",
  "bookability_evaluations",
]);

function tableCounts() {
  return Object.fromEntries(
    TABLES.map((t) => [t, Number(sql(`select count(*) from public.${t};`))]),
  );
}

async function negativeChecks() {
  await check(
    "N-1 an aal1 session of the global holder gets nothing from all three reads",
    () => {
      assert.deepEqual(counts(world.G, "aal1"), {});
      assert.deepEqual(schedule(world.G, 14, "aal1"), []);
      assert.deepEqual(marketplace(world.G, "aal1"), []);
    },
  );
  await check(
    "N-2 anon and service_role cannot execute the three reads (42501)",
    () => {
      for (const role of ["anon", "service_role"]) {
        for (const statement of [
          "select count(*) from public.staff_queue_counts();",
          "select count(*) from public.staff_dashboard_schedule(14);",
          "select count(*) from public.staff_marketplace_counts();",
        ]) {
          assert.equal(
            as(role, role === "anon" ? null : world.G.auth, statement, {
              aal: "aal2",
            }),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
    },
  );
  await check(
    "N-3 revoked, expired and resource-scoped grants and an inactive staff profile get nothing",
    () => {
      for (const person of [world.R, world.E, world.X, world.I]) {
        assert.deepEqual(counts(person), {});
        assert.deepEqual(schedule(person, 14), []);
        assert.deepEqual(marketplace(person), []);
      }
    },
  );
  await check(
    "N-4 the reads write nothing: table row counts (audit and evaluation records included) are unchanged after every call",
    () => {
      const before = tableCounts();
      counts(world.G);
      schedule(world.G, 14);
      marketplace(world.G);
      counts(world.SA);
      assert.deepEqual(tableCounts(), before);
    },
  );
  await check(
    "N-5 no scope leak through the totals: the jurisdiction-scoped holder of view_operations gets no marketplace rows",
    () => {
      assert.deepEqual(marketplace(world.SA), []);
    },
  );
}

// ---------------------------------------------------------------------------

async function main() {
  try {
    startCluster();
    applyMigrations();
    seedRecords();
    seedMarketplace();
    seedStaff();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await migrationChecks();
    await countChecks();
    await marketplaceChecks();
    await negativeChecks();
    await scheduleChecks();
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
