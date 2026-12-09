// DEV-001 disposable PostgreSQL proof: the cohesive booking flow's reads of
// migration 20261215010000_dev_001_booking_flow_reads (release 6, pass 18b):
// discovery_available_now replaced forward (Available Now also excludes an
// attorney holding a Talk Now), client_referral_response_window and
// client_payment_review_open. Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-pass18b-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54435). The roles anon,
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
// Every account, profile, licence, presence session, intent, referral,
// evaluation, request, consultation, payment attempt and exception is
// synthetic test data, and every policy value (presence window, response
// windows) is development configuration of this cluster only, never a product
// value. The operational records are planted by the owner role with triggers
// bypassed (session_replication_role = replica) from consistent synthetic
// values, since only their reads are under proof; the listed attorneys are
// created through the ordinary relations. Client sessions are modelled as
// PostgREST sets them from a verified JWT (aal1).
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
const PORT = 54435;
const DB = "rosuno_dev001_release6_18b_proof";
const BASE_DB = "rosuno_dev001_release6_18b_proof_base";
const INVENTORY_DB = "rosuno_dev001_release6_18b_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261214010000_dev_001_marketplace_go_live.sql";
const OWN_MIGRATION = "20261215010000_dev_001_booking_flow_reads.sql";
const OWN_SHA256 =
  "a2a0afdfbaab20d01d938e0ff4c79dda2abb8c0175b88d8f11c34c10eeca4829";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof:
    "DEV-001 release 6 pass 18b booking flow reads, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-18b-db-proof-"),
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
    "the booking flow reads migration directly follows the marketplace go-live migration",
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
  assert.equal(row.sequence, 112);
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
  // PS-A7 step 2 (the completeness gate) is applied only by the consultation
  // timing proof: this proof's synthetic jurisdictions are as they were when
  // its commitments were made, before the gate.
  report.migrations.notices = applyMigrationsTo(
    DB,
    files.filter(
      (file) => !file.includes("_ps_a7_timing_configuration_step2_gate"),
    ),
  );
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
    process.stderr.write(`[dev-001-release6-18b-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-release6-18b-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration, people and operational records (test data only)
// ---------------------------------------------------------------------------

const world = { licences: 0, ordinal: 0 };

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

// Synthetic development response windows (never product values).
const INSTANT_WINDOW = 900;
const SCHEDULED_WINDOW = 3600;
const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: INSTANT_WINDOW,
  scheduled_request_response_window_seconds: SCHEDULED_WINDOW,
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 21): an accepted
  // Talk Now not yet started holds Available Now until its window (the
  // configured join window and overrun) closes, so the synthetic world
  // configures them (development values, never product values).
  consultation_join_window_seconds: 600,
  consultation_overrun_seconds: 300,
});

// Owner planting with triggers and deferred checks bypassed (the disposable
// cluster's superuser), from consistent synthetic values: the reads under
// proof only join these rows.
const plant = (statements) =>
  sql(
    `set session_replication_role = replica;\n${statements}\nreset session_replication_role;`,
  );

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
// availability) in the jurisdiction, with an open presence session and a live
// Talk Now intent enabled an hour ago.
function listedAttorney(name, jurisdiction) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 5); ${LIVE(account.user)}`,
  );
  world.licences += 1;
  const licence = uid();
  const evidence = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-18B-LIC-${String(world.licences).padStart(4, "0")}', 'synthetic-active');
     insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
       values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.owner.user}', 'synthetic evidence', 'synthetic lookup', false);
     insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
  );
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    sql(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  const lawyer = { ...account, profile, name, jurisdiction };
  openPresence(lawyer, "1 hour");
  return lawyer;
}

// A new application session with a Talk Now intent enabled the given time ago
// (the attorney signing in and turning Talk Now on).
function openPresence(lawyer, enabledAgo) {
  const session = uid();
  sql(
    `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${lawyer.user}', '${sha256(session)}', now() - interval '${enabledAgo}' - interval '1 minute', now() + interval '3 hours');
     insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
       values ('${lawyer.profile}', '${session}', now() - interval '${enabledAgo}', now() + interval '2 hours');`,
  );
  lawyer.session = session;
  return session;
}

// Sign-out as scheduling_end_session records it: the session ends and its
// intent is revoked.
function signOut(lawyer) {
  sql(
    `update public.instant_availability_intents set revoked_at = now() where application_session_id = '${lawyer.session}' and revoked_at is null;
     update public.application_sessions set ended_at = now() where id = '${lawyer.session}' and ended_at is null;`,
  );
}

function newClient() {
  const account = newAccount();
  const client = uid();
  const intake = uid();
  plant(
    `insert into public.client_profiles (id, user_id) values ('${client}', '${account.user}');
     insert into public.intakes (id, client_id, state) values ('${intake}', '${client}', 'active');`,
  );
  return { ...account, client, intake };
}

// A Referral of the client's own Intake to the attorney, with the bookable
// evaluation that records its request path.
function plantReferral(person, lawyer, jurisdiction, requestPath) {
  const referral = uid();
  world.ordinal += 1;
  plant(
    `insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${person.intake}', '${lawyer.profile}', '${jurisdiction}', ${world.ordinal}, 'client_selected');
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, availability_basis, constraint_results, result)
       values ('${lawyer.profile}', '${uid()}', 'referral', '${referral}', now() - interval '1 minute', now() - interval '1 minute', 'synthetic_video', ${lit({ request_path: requestPath })}::jsonb, '{}'::jsonb, 'bookable');`,
  );
  return referral;
}

function plantRequest(
  person,
  lawyer,
  { state, path, deadline = null, createdAgo = "10 minutes" },
) {
  const referral = plantReferral(person, lawyer, lawyer.jurisdiction, path);
  const request = uid();
  plant(
    `insert into public.consultation_requests (id, intake_id, client_id, selected_attorney_id, referral_id, request_path, referral_policy_version_id, requested_modality, requested_duration_minutes, state, response_deadline_at, accepted_at, created_at)
       values ('${request}', '${person.intake}', '${person.client}', '${lawyer.profile}', '${referral}', '${path}', '${world.referralPolicy}', 'synthetic_video', 30, '${state}', ${deadline === null ? "null" : `now() + interval '${deadline}'`}, ${state === "accepted" ? "now() - interval '1 minute'" : "null"}, now() - interval '${createdAgo}');`,
  );
  return request;
}

function plantConsultation(
  person,
  lawyer,
  { state, path, createdAgo = "1 minute", startedAgo = null, endedAgo = null },
) {
  const request = plantRequest(person, lawyer, {
    state: "accepted",
    path,
    createdAgo,
  });
  const consultation = uid();
  plant(
    `insert into public.consultations (id, consultation_request_id, client_id, attorney_id, request_path, referral_policy_version_id, modality, state, started_at, ended_at, created_at)
       values ('${consultation}', '${request}', '${person.client}', '${lawyer.profile}', '${path}', '${world.referralPolicy}', 'synthetic_video', '${state}', ${startedAgo === null ? "null" : `now() - interval '${startedAgo}'`}, ${endedAgo === null ? "null" : `now() - interval '${endedAgo}'`}, now() - interval '${createdAgo}');`,
  );
  return { request, consultation };
}

// Takes a planted Request or Consultation out of the picture (terminal).
function retireRequest(request) {
  plant(
    `update public.consultation_requests set state = 'expired', expired_at = now() where id = '${request}';`,
  );
}

function retireConsultation(consultation) {
  plant(
    `update public.consultations set state = 'cancelled', ended_at = now() where id = '${consultation}';`,
  );
}

function plantPayment(request) {
  const payment = uid();
  plant(
    `insert into public.payment_transactions (id, fee_calculation_id, consultation_request_id, jurisdiction_id, regulatory_mode_id, referral_policy_version_id, payment_policy_version_id, fee_policy_version_id, payment_flow_policy_version_id, engagement_policy_version_id, cancellation_policy_version_id, refund_policy_version_id, state, currency_code, provider_code)
       values ('${payment}', '${uid()}', '${request}', '${world.A}', '${uid()}', '${world.referralPolicy}', '${uid()}', '${uid()}', '${uid()}', '${uid()}', '${uid()}', '${uid()}', 'pending_authorization', 'XTS', 'synthetic');`,
  );
  return payment;
}

function openException(payment, type) {
  const id = uid();
  plant(
    `insert into public.reconciliation_exceptions (id, source_type, source_id, canonical_type, canonical_id, exception_type, severity, detected_at, status, evidence_reference)
       values ('${id}', 'consultation', '${uid()}', 'payment_transaction', '${payment}', '${type}', 'high', now(), 'open', '{}'::jsonb);`,
  );
  return id;
}

function resolveException(id) {
  plant(
    `update public.reconciliation_exceptions set status = 'resolved', resolved_at = now(), resolution_notes = 'Synthetic resolution' where id = '${id}';`,
  );
}

function seed() {
  world.owner = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  policy("bookability", null, { presence_window_seconds: 600 });
  world.A = newJurisdiction("SYN_18B_A");
  world.U = newJurisdiction("SYN_18B_U");
  policy("eligibility", world.A, ELIGIBILITY);
  policy("scheduling", world.A, SCHEDULING);
  policy("eligibility", world.U, ELIGIBILITY);
  // Jurisdiction U has no scheduling policy: no response window is selected.
  world.referralPolicy = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, version_label, parameters, status, effective_from, development_only)
     values ('${world.referralPolicy}', 'referral', '${world.A}', 'synthetic-referral', '{"outcome_codes": ["synthetic_closed"]}'::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
  world.L = listedAttorney("Synthetic Talk Now Attorney", world.A);
  world.M = listedAttorney("Synthetic Other Attorney", world.A);
  world.C = newClient();
  world.D = newClient();
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const availableNow = (lawyer) =>
  sql(`select public.discovery_available_now('${lawyer.profile}');`);

// Available Now as the public profile shows it to a visitor.
const profileAvailableNow = (lawyer) =>
  rowsAs(
    "anon",
    null,
    `select coalesce(p.available_now::text, 'null') from public.public_attorney_profile('${lawyer.profile}', '${lawyer.jurisdiction}') as p;`,
  );

const presenceObserved = (lawyer) =>
  sql(
    `select pr.observed from public.scheduling_presence('${lawyer.profile}') as pr;`,
  );

function shown(lawyer) {
  const direct = availableNow(lawyer);
  const profile = profileAvailableNow(lawyer);
  assert.deepEqual(profile, [direct === "t" ? "true" : "false"]);
  return direct === "t";
}

const windowOf = (person, referral, role = "authenticated") =>
  rowsAs(
    role,
    person === null ? null : person.auth,
    `select w.referral_id || '|' || w.request_path || '|' || coalesce(w.response_window_seconds::text, 'null') from public.client_referral_response_window(${referral === null ? "null" : `'${referral}'`}) as w;`,
  );

const reviewOf = (person, payment) =>
  rowsAs(
    "authenticated",
    person.auth,
    `select r.payment_transaction_id || '|' || r.review_open from public.client_payment_review_open(${payment === null ? "null" : `'${payment}'`}) as r;`,
  );

function refusedAs(role, sub, statement) {
  const result = psql(
    ["begin;", ...sessionLines(role, sub), statement, "rollback;", ""].join(
      "\n",
    ),
  );
  assert.notEqual(result.status, 0, `expected a refusal: ${statement}`);
  return sqlstateOf(result.stderr);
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
  policy_types:
    "select coalesce(string_agg(code, '|' order by code), '') from public.policy_types;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, '|' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');",
  function_attributes:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || pg_get_function_result(p.oid) || ':' || (select l.lanname from pg_language l where l.oid = p.prolang) || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || p.proowner::regrole::text || ':' || coalesce(array_to_string(p.proacl, ';'), ''), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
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
    "client_payment_review_open(uuid)",
    "client_referral_response_window(uuid)",
  ].sort(),
);
const REPLACED = "discovery_available_now(uuid)";

async function migrationChecks() {
  await check(
    "MIG-1 the booking flow reads migration follows the go-live migration, its bytes are the pinned bytes, it is registered as sequence 112 (the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly the replacement of discovery_available_now, the two new client reads, their revokes and grants to authenticated, and the three comments",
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
        "create or replace function public.discovery_available_now(p_attorney uuid) … as <body>",
        "create function public.client_referral_response_window(p_referral_id uuid) … as <body>",
        "create function public.client_payment_review_open(p_payment_id uuid) … as <body>",
        "revoke all on function public.client_referral_response_window(uuid) from public, anon, authenticated, service_role",
        "grant execute on function public.client_referral_response_window(uuid) to authenticated",
        "revoke all on function public.client_payment_review_open(uuid) from public, anon, authenticated, service_role",
        "grant execute on function public.client_payment_review_open(uuid) to authenticated",
        "comment on function public.discovery_available_now(uuid) is <text>",
        "comment on function public.client_referral_response_window(uuid) is <text>",
        "comment on function public.client_payment_review_open(uuid) is <text>",
      ]);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the two new client reads (sql, stable, security definer, the pinned search_path, owner postgres, EXECUTE for authenticated only, each with its comment) and the new body and comment of discovery_available_now, whose signature, result, language, volatility, security mode, search_path, owner and privileges (none for any API role) are unchanged: no relation, column, constraint, index, trigger, policy, type, view, capability, policy type or table grant changes, and no other function changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "function_attributes") {
          assert.deepEqual(namesOf(delta.added), NEW_FUNCTIONS, name);
          assert.deepEqual(delta.removed, [], name);
        } else if (name.startsWith("function_")) {
          assert.deepEqual(
            namesOf(delta.added),
            [...NEW_FUNCTIONS, REPLACED].sort(),
            name,
          );
          assert.deepEqual(namesOf(delta.removed), [REPLACED], name);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      for (const fn of NEW_FUNCTIONS) {
        assert.equal(
          sql(
            `select (select l.lanname from pg_language l where l.oid = prolang) || ':' || provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || array_to_string(proacl, ';') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
            INVENTORY_DB,
          ),
          "sql:s:true:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres",
          fn,
        );
      }
      assert.equal(
        sql(
          `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || array_to_string(proacl, ';') from pg_proc where oid = 'public.${REPLACED}'::regprocedure;`,
          INVENTORY_DB,
        ),
        "s:false:search_path=pg_catalog, pg_temp:postgres=X/postgres",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          sql(
            `select has_function_privilege('${role}', 'public.${REPLACED}', 'execute');`,
          ),
          "f",
          role,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// AN: Available Now (display only)
// ---------------------------------------------------------------------------

async function availabilityChecks() {
  const L = world.L;
  await check(
    "AN-1 with presence observed and nothing held, the attorney is Available Now, directly and on the public profile a visitor reads",
    () => {
      assert.equal(shown(L), true);
      assert.equal(shown(world.M), true);
    },
  );
  await check(
    "AN-2 an instant Request awaiting the attorney's decision before its response deadline (or with no stored deadline) hides Available Now; once its deadline has passed, and for a scheduled Request awaiting them or a Talk Now awaiting another attorney, it shows again; a Talk Now still in the payment step (created, payment_authorized) before its deadline hides it as well (DEV-001 release 6 staging fixes, CORRECTIONS-SPEC item 21: one Talk Now at a time per attorney, the same rule request creation applies)",
    () => {
      const C = world.C;
      const awaiting = plantRequest(C, L, {
        state: "awaiting_attorney",
        path: "instant",
        deadline: "10 minutes",
      });
      assert.equal(shown(L), false);
      assert.equal(shown(world.M), true);
      plant(
        `update public.consultation_requests set response_deadline_at = null where id = '${awaiting}';`,
      );
      assert.equal(shown(L), false);
      plant(
        `update public.consultation_requests set response_deadline_at = now() - interval '1 second' where id = '${awaiting}';`,
      );
      assert.equal(shown(L), true, "a passed deadline no longer holds");
      retireRequest(awaiting);
      for (const state of ["created", "payment_authorized"]) {
        const request = plantRequest(C, L, {
          state,
          path: "instant",
          deadline: "10 minutes",
        });
        // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 21): an
        // unpaid Talk Now reservation holds the attorney.
        assert.equal(shown(L), false, state);
        retireRequest(request);
        assert.equal(shown(L), true, `${state} retired`);
      }
      const scheduled = plantRequest(C, L, {
        state: "awaiting_attorney",
        path: "scheduled",
        deadline: "1 hour",
      });
      assert.equal(
        shown(L),
        true,
        "a scheduled Request does not hold Talk Now",
      );
      retireRequest(scheduled);
      const other = plantRequest(C, world.M, {
        state: "awaiting_attorney",
        path: "instant",
        deadline: "10 minutes",
      });
      assert.equal(shown(L), true);
      assert.equal(shown(world.M), false);
      retireRequest(other);
      assert.equal(shown(world.M), true);
    },
  );
  await check(
    "AN-3 an accepted instant Consultation not yet started (created or ready) hides Available Now while its window is open, also once the attorney signed out and turned Talk Now on again (DEV-001 release 6 staging fixes, CORRECTIONS-SPEC item 21: until its window closes, instead of until the intent was enabled again); one whose window has closed, an ended one and an unstarted scheduled one do not; a started, unended Consultation still hides it",
    () => {
      const C = world.C;
      for (const state of ["ready", "created"]) {
        const held = plantConsultation(C, L, { state, path: "instant" });
        assert.equal(shown(L), false, state);
        retireConsultation(held.consultation);
        assert.equal(shown(L), true, `${state} retired`);
      }
      // Accepted two hours ago: its window (30 minutes plus the synthetic
      // overrun) has closed, so it can no longer start.
      const stale = plantConsultation(C, L, {
        state: "ready",
        path: "instant",
        createdAgo: "2 hours",
      });
      assert.equal(shown(L), true, "its window has closed");
      retireConsultation(stale.consultation);
      // Accepted under the current intent; sign out; on again.
      const unstarted = plantConsultation(C, L, {
        state: "ready",
        path: "instant",
      });
      assert.equal(shown(L), false);
      signOut(L);
      assert.equal(presenceObserved(L), "f");
      assert.equal(shown(L), false, "signed out: no presence");
      openPresence(L, "0 seconds");
      assert.equal(presenceObserved(L), "t");
      // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 21): turning
      // Talk Now on again no longer frees the attorney while the accepted
      // Talk Now can still start.
      assert.equal(shown(L), false, "Talk Now on again, its window open");
      retireConsultation(unstarted.consultation);
      assert.equal(shown(L), true, "retired");
      const ended = plantConsultation(C, L, {
        state: "completed",
        path: "instant",
        startedAgo: "30 seconds",
        endedAgo: "10 seconds",
      });
      assert.equal(shown(L), true, "ended");
      const scheduled = plantConsultation(C, L, {
        state: "scheduled",
        path: "scheduled",
      });
      assert.equal(shown(L), true, "an unstarted scheduled Consultation");
      retireConsultation(scheduled.consultation);
      const live = plantConsultation(C, L, {
        state: "live",
        path: "instant",
        startedAgo: "1 minute",
      });
      assert.equal(shown(L), false, "in a started, unended Consultation");
      retireConsultation(live.consultation);
      assert.equal(shown(L), true);
      return { ended: ended.consultation !== null };
    },
  );
  await check(
    "AN-4 sign-out (the session ended, the intent revoked), an expired intent and an expired session each clear Available Now; presence is never shown without a live intent on a live session",
    () => {
      signOut(L);
      assert.equal(shown(L), false, "signed out");
      openPresence(L, "0 seconds");
      assert.equal(shown(L), true);
      // Time passing past the intent's expiry (planted: the intent's own
      // guard only moves an expiry forward).
      plant(
        `update public.instant_availability_intents set enabled_at = now() - interval '2 hours', expires_at = now() - interval '1 second' where application_session_id = '${L.session}';`,
      );
      assert.equal(shown(L), false, "expired intent");
      openPresence(L, "0 seconds");
      assert.equal(shown(L), true);
      plant(
        `update public.application_sessions set expires_at = now() - interval '1 second', started_at = now() - interval '2 hours' where id = '${L.session}';`,
      );
      assert.equal(shown(L), false, "expired session");
      openPresence(L, "0 seconds");
      assert.equal(shown(L), true);
    },
  );
  await check(
    "AN-5 the exclusion is display only: while a Talk Now awaits the attorney, S4 presence (which request creation's bookability evaluation reads) is still observed, and nothing is written by the reads",
    () => {
      const before = sql(
        "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.bookability_evaluations) || '|' || (select count(*) from public.consultation_requests);",
      );
      const awaiting = plantRequest(world.C, L, {
        state: "awaiting_attorney",
        path: "instant",
        deadline: "10 minutes",
      });
      const planted = sql(
        "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.bookability_evaluations) || '|' || (select count(*) from public.consultation_requests);",
      );
      assert.equal(shown(L), false);
      assert.equal(presenceObserved(L), "t");
      assert.equal(
        sql(
          "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.bookability_evaluations) || '|' || (select count(*) from public.consultation_requests);",
        ),
        planted,
      );
      retireRequest(awaiting);
      return { before, planted };
    },
  );
}

// ---------------------------------------------------------------------------
// RW: the response window of the client's own Referral
// ---------------------------------------------------------------------------

async function windowChecks() {
  const C = world.C;
  const D = world.D;
  world.instantReferral = plantReferral(C, world.L, world.A, "instant");
  world.scheduledReferral = plantReferral(C, world.L, world.A, "scheduled");
  world.unconfigured = plantReferral(C, world.L, world.U, "instant");
  await check(
    "RW-1 for one of the client's own Referrals the read answers its request path and the response window request creation would give a Request made from it now (the scheduling policy's instant or scheduled window), at aal1 and at aal2",
    () => {
      assert.deepEqual(windowOf(C, world.instantReferral), [
        `${world.instantReferral}|instant|${INSTANT_WINDOW}`,
      ]);
      assert.deepEqual(windowOf(C, world.scheduledReferral), [
        `${world.scheduledReferral}|scheduled|${SCHEDULED_WINDOW}`,
      ]);
      assert.deepEqual(
        rowsAs(
          "authenticated",
          C.auth,
          `select w.response_window_seconds from public.client_referral_response_window('${world.instantReferral}') as w;`,
          { aal: "aal2" },
        ),
        [String(INSTANT_WINDOW)],
      );
    },
  );
  await check(
    "RW-2 without a complete scheduling policy for the Referral's jurisdiction the window is null (never a default)",
    () => {
      assert.deepEqual(windowOf(C, world.unconfigured), [
        `${world.unconfigured}|instant|null`,
      ]);
    },
  );
  await check(
    "RW-3 another client's Referral, an unknown id and a null id answer no row alike; an inactive account answers none; anon and service_role cannot execute it",
    () => {
      assert.deepEqual(windowOf(D, world.instantReferral), []);
      assert.deepEqual(windowOf(C, uid()), []);
      assert.deepEqual(windowOf(C, null), []);
      assert.deepEqual(windowOf({ auth: uid() }, world.instantReferral), []);
      const suspended = newClient();
      const theirs = plantReferral(suspended, world.L, world.A, "instant");
      assert.deepEqual(windowOf(suspended, theirs), [
        `${theirs}|instant|${INSTANT_WINDOW}`,
      ]);
      sql(
        `update public.users set account_state = 'suspended' where id = '${suspended.user}';`,
      );
      assert.deepEqual(windowOf(suspended, theirs), []);
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          refusedAs(
            role,
            role === "anon" ? null : C.auth,
            `select * from public.client_referral_response_window('${world.instantReferral}');`,
          ),
          "42501",
          role,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// RV: whether a payment review of the client's own attempt is open
// ---------------------------------------------------------------------------

async function reviewChecks() {
  const C = world.C;
  const D = world.D;
  const request = plantRequest(C, world.M, {
    state: "accepted",
    path: "scheduled",
  });
  const payment = plantPayment(request);
  const theirRequest = plantRequest(D, world.M, {
    state: "accepted",
    path: "scheduled",
  });
  const theirPayment = plantPayment(theirRequest);
  await check(
    "RV-1 for one of the client's own payment attempts the read answers whether an open cancellation or outcome payment review names it: false with none, true while one is open, false again once it is resolved; another type of exception (capture_failed) or a review of another attempt does not count",
    () => {
      assert.deepEqual(reviewOf(C, payment), [`${payment}|false`]);
      const cancellation = openException(
        payment,
        "cancellation_payment_review",
      );
      assert.deepEqual(reviewOf(C, payment), [`${payment}|true`]);
      resolveException(cancellation);
      assert.deepEqual(reviewOf(C, payment), [`${payment}|false`]);
      const outcome = openException(payment, "outcome_payment_review");
      assert.deepEqual(reviewOf(C, payment), [`${payment}|true`]);
      resolveException(outcome);
      openException(payment, "capture_failed");
      openException(theirPayment, "outcome_payment_review");
      assert.deepEqual(reviewOf(C, payment), [`${payment}|false`]);
      assert.deepEqual(reviewOf(D, theirPayment), [`${theirPayment}|true`]);
    },
  );
  await check(
    "RV-2 another client's attempt, an unknown id and a null id answer no row alike (never the exception or any staff detail: the result has exactly two columns); anon and service_role cannot execute it",
    () => {
      assert.deepEqual(reviewOf(D, payment), []);
      assert.deepEqual(reviewOf(C, theirPayment), []);
      assert.deepEqual(reviewOf(C, uid()), []);
      assert.deepEqual(reviewOf(C, null), []);
      assert.equal(
        sql(
          "select pg_get_function_result('public.client_payment_review_open(uuid)'::regprocedure);",
        ),
        "TABLE(payment_transaction_id uuid, review_open boolean)",
      );
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          refusedAs(
            role,
            role === "anon" ? null : C.auth,
            `select * from public.client_payment_review_open('${payment}');`,
          ),
          "42501",
          role,
        );
      }
    },
  );
}

async function main() {
  try {
    startCluster();
    applyMigrations();
    seed();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await migrationChecks();
    await availabilityChecks();
    await windowChecks();
    await reviewChecks();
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
