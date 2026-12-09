// DEV-001 disposable PostgreSQL proof: the application and withdrawal
// notifications of migration 20261205010000_dev_001_application_notifications
// (pass 7): application_submitted, application_information_requested,
// application_status_changed and request_withdrawn. Explicitly invoked only:
//
//   node apps/web/tests/dev-001-application-notifications-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54405). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the hosted
// platform's default privileges, and a no-op public.rls_auto_enable() are
// synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before this migration, and an inventory one migrated exactly
// through it, so the catalog the migration leaves can be compared with the
// catalog before it. The migration is pinned by SHA-256.
//
// Configuration: every policy version is development configuration created by
// the owner role inside this disposable cluster (synthetic payment flows,
// timing keys, engagement parameters, the XTS test currency, the synthetic
// modality and a SYN_* Regulatory Mode), as in the S11 proofs. Every account,
// profile, licence, Intake, Referral, Request, staff grant and Notification
// is synthetic test data, never a product value.
//
// Request sessions are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (clients at aal1,
// attorneys and staff at aal2 unless a probe says otherwise).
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
import { bookingMatterSql } from "./booking-matter-fixture.mjs";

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
const PORT = 54405;
const DB = "rosuno_dev001_application_notifications_proof";
const BASE_DB = "rosuno_dev001_application_notifications_proof_base";
const INVENTORY_DB = "rosuno_dev001_application_notifications_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261204020000_dev_001_staff_dashboard_reads.sql";
const OWN_MIGRATION = "20261205010000_dev_001_application_notifications.sql";
const OWN_SHA256 =
  "774ff1ce73e934e24660f3fbfdc9bd8de03c90e2a75e2bc3b5fa8891038519a5";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof:
    "DEV-001 application and withdrawal notifications, disposable local PostgreSQL proof",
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

// The session lines of one request: a role, an optional JWT subject, and the
// JWT claims. With a subject, the claims default to an aal2 session; aal
// "aal1" models a session before MFA step-up and aal null a request without
// claims.
function sessionLines(role, sub, { aal = "aal2" } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
    );
    if (aal !== null) {
      lines.push(
        `select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub, role, aal }))}, true) is not null;`,
      );
    }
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

// All output lines of one request statement (for row-returning reads).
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

function rowsJson(account, statement, options = {}) {
  return rowsAs("authenticated", account.auth, statement, options).map((r) =>
    JSON.parse(r),
  );
}

const uid = () => randomUUID();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const fixtureFor = (db) => `
create database ${db} template template0 encoding 'UTF8' locale 'C';
\\connect ${db}
create schema auth;
create table auth.users (id uuid primary key, email text);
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
    path.join(
      os.tmpdir(),
      "rosuno-dev-001-application-notifications-db-proof-",
    ),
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
// the DEV-001 migration.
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
    "the application notifications migration directly follows the staff dashboard reads migration",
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
  assert.equal(row.sequence, 91);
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
    process.stderr.write(
      `[dev-001-application-notifications-proof] PASS ${name}\n`,
    );
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-application-notifications-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic seed and call helpers (the S11 proofs' own fixtures)
// ---------------------------------------------------------------------------

const world = { ordinals: new Map(), slot: 0, events: 0, lawyers: 0 };

function newAccount(accountState = "active") {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', '${accountState}');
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

function newRegulatoryMode(code) {
  const id = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic');`,
  );
  return id;
}

function mapMode(jurisdiction, mode) {
  sql(
    `insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${jurisdiction}', '${mode}', now() - interval '1 day', 'synthetic');`,
  );
}

// Development configuration created by the owner role in this disposable
// database only: test values, never product values.
function policy(type, jurisdiction, parameters, mode = null) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', ${lit(type)}, ${lit(jurisdiction)}, ${lit(mode)}, ${lit(`synthetic-${type}-${id.slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
  return id;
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

const SCHEDULING = (overrides = {}) => ({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: 900,
  scheduled_request_response_window_seconds: 3600,
  ...overrides,
});

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

// A synthetic jurisdiction-scope Fee Policy (test values; XTS is the ISO
// 4217 testing code).
const FEE = () => ({
  currency_code: "XTS",
  quote_validity_seconds: 900,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

const PLATFORM = Object.freeze({
  permitted_durations_minutes: [30, 60],
  permitted_modalities: ["synthetic_video"],
});

// The synthetic payment_flow and engagement parameters (test configuration
// only; G-1 to G-5 stay configuration).
const FLOW_ALL = (authorization, capture) => ({
  instant: { authorization, capture },
  scheduled: { authorization, capture },
});
const BEFORE = "before_attorney_decision";
const AT_ACCEPTANCE = "at_attorney_acceptance";
const ENGAGEMENT = Object.freeze({
  consultation_creation: "attorney_acceptance",
  engagement_effective: "at_consultation_start",
  post_consultation_message_window_seconds: 3600,
});
const TIMING = Object.freeze({
  consultation_join_window_seconds: 600,
  consultation_overrun_seconds: 300,
});
// Near-term scheduled slots are allowed in these synthetic jurisdictions.
const NEAR = Object.freeze({
  minimum_notice_seconds: 0,
  hold_pre_slot_interval_seconds: 0,
});

// The synthetic jurisdictions (test values only).
const JURISDICTIONS = Object.freeze({
  // Authorization before the decision, capture at the consultation start (the
  // S11 proofs' standard flow): accepted Consultations with their payments.
  S: {
    flow: FLOW_ALL(BEFORE, "at_consultation_start"),
    scheduling: SCHEDULING({ ...TIMING, ...NEAR }),
  },
  // Authorization at the acceptance: a Request awaits the attorney as soon as
  // it is created (decisions, withdrawals and could_not_proceed).
  D: {
    flow: FLOW_ALL(AT_ACCEPTANCE, "at_attorney_acceptance"),
    scheduling: SCHEDULING({ ...TIMING, ...NEAR }),
  },
});

let licenceNumber = 0;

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

function attorney({ name, jurisdictions = [], profileState = "approved" }) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', ${lit(profileState)}, ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licenceNumber += 1;
    const licence = uid();
    const evidence = uid();
    sql(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-DEV001-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    sql(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  const session = uid();
  sql(
    `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
     insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
       values ('${profile}', '${session}', now(), now() + interval '2 hours');
     insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS');`,
  );
  return { ...account, profile, name };
}

// A new approved attorney licensed in the given jurisdictions (by key).
function lawyer(name, ...keys) {
  world.lawyers += 1;
  return attorney({
    name: name ?? `Synthetic Attorney ${world.lawyers}`,
    jurisdictions: keys.map((key) => world.J[key]),
  });
}

function newClient() {
  const account = newAccount();
  const client = uid();
  const intake = uid();
  sql(
    `insert into public.client_profiles (id, user_id) values ('${client}', '${account.user}');
     insert into public.intakes (id, client_id, state) values ('${intake}', '${client}', 'submitted');`,
  );
  return { ...account, client, intake };
}

function ownerReferral({ client, lawyer: who, jurisdiction, requestPath }) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (world.ordinals.get(client.intake) ?? 0) + 1;
  world.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  sql(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${who.profile}', '${jurisdiction}', ${ordinal}, 'client_selected');
     ${bookingMatterSql(client.intake, who.profile, jurisdiction)}
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${who.profile}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${who.profile}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${who.profile}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${who.profile}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

const DAY_MS = 86400000;
// The next free 30-minute slot of the synthetic attorneys (each scheduled
// Request holds its own), from the day after tomorrow on.
function nextSlot() {
  const n = world.slot;
  world.slot += 1;
  const midnight = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  return new Date(
    midnight + (2 + Math.floor(n / 40)) * DAY_MS + (n % 40) * 30 * 60000,
  ).toISOString();
}

const AAL1 = Object.freeze({ aal: "aal1" });
const asClient = (client, statement) =>
  as("authenticated", client.auth, statement, AAL1);
const asAttorney = (who, statement, options = {}) =>
  as("authenticated", who.auth, statement, options);
const asStaff = asAttorney;

// A real Request through request_create, for a given or new client, from a
// new owner-fixture Referral.
function makeRequest({
  key,
  requestPath = "scheduled",
  lawyer: who = world.ann,
  client = null,
}) {
  const owner = client ?? newClient();
  const jurisdiction = world.J[key];
  const referral = ownerReferral({
    client: owner,
    lawyer: who,
    jurisdiction,
    requestPath,
  });
  const slot = requestPath === "scheduled" ? nextSlot() : null;
  const line = asClient(
    owner,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
  );
  const [outcome, request, problem] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return {
    client: owner,
    referral,
    request,
    problem,
    requestPath,
    lawyer: who,
  };
}

function jsonOf(statement) {
  return JSON.parse(sql(statement) || "null");
}

const rowOf = (table, where) =>
  jsonOf(
    `select row_to_json(t)::text from public.${table} t where ${where} limit 1;`,
  );
const requestOf = (id) => rowOf("consultation_requests", `id = '${id}'`);
const withdraw = (client, request) =>
  asClient(
    client,
    `select outcome from public.request_withdraw(${lit(request)});`,
  );

// A staff member (an active Staff Profile) holding the given capability
// grants: [capability, jurisdiction id or null for a global grant].
function staffWith(...grants) {
  const account = newAccount();
  sql(
    [
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
      ...grants.map(
        ([capability, jurisdiction]) =>
          `insert into public.capability_grants (user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at) values ('${account.user}', '${capability}', '${world.grantor.user}', ${lit(jurisdiction)}, now() - interval '1 day');`,
      ),
    ].join("\n"),
  );
  return account;
}

function seed() {
  world.staff = newAccount();
  world.mode = newRegulatoryMode("SYN_DEV001_NOTIFY");
  world.J = {};
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, PLATFORM);
  for (const [key, config] of Object.entries(JURISDICTIONS)) {
    const id = newJurisdiction(`SYN_DEV001_N${key}`);
    world.J[key] = id;
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, config.scheduling);
    policy("referral", id, { outcome_codes: ["synthetic_closed"] });
    policy("fee", id, FEE());
    mapMode(id, world.mode);
    policy("payment_flow", id, config.flow, world.mode);
    for (const type of ["payment", "cancellation", "refund"]) {
      policy(type, id, {}, world.mode);
    }
    policy("engagement", id, ENGAGEMENT, world.mode);
  }
  world.ann = lawyer("Ann Synthetic", "S", "D");
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  world.verifier = staffWith(["manage_attorney_verification", null]);
  world.plainStaff = staffWith();
}

// ---------------------------------------------------------------------------
// The applicant, the counts and the Notifications (synthetic)
// ---------------------------------------------------------------------------

// A new attorney applicant (an applicant-stage profile with one licence).
function applicant(name) {
  const account = newAccount();
  const profile = uid();
  licenceNumber += 1;
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'applicant', ${lit(name)}, 3); ${LIVE(account.user)}
     insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${uid()}', '${profile}', '${world.J.D}', 'SYN-DEV001-NOTIFY-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
     update auth.users set email = 'synthetic.applicant.${licenceNumber}@synthetic.invalid' where id = '${account.auth}';`,
  );
  return { ...account, profile, name };
}

const submit = (who) =>
  asAttorney(who, "select public.attorney_submit_application();");
const stage = (staff, who, intent, message, note) =>
  asStaff(
    staff,
    `select public.staff_change_profile_stage(${lit(who.profile)}::uuid, ${lit(intent)}::text, ${lit(message)}::text, ${lit(note)}::text);`,
  );
const lifecycle = (staff, who, intent, note) =>
  asStaff(
    staff,
    `select public.staff_change_attorney_lifecycle(${lit(who.profile)}::uuid, ${lit(intent)}::text, ${lit(note)}::text);`,
  );
const profileState = (who) =>
  sql(
    `select profile_state from public.attorney_profiles where id = '${who.profile}';`,
  );

// The row count of every public table (owner read).
const COUNTS = `select json_object_agg(t.table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint)::text from information_schema.tables as t where t.table_schema = 'public' and t.table_type = 'BASE TABLE';`;
const DELIVERY_JOBS =
  "select count(*) from public.operational_jobs where job_type = 'notification.deliver';";
function snapshot() {
  return {
    tables: JSON.parse(sql(COUNTS)),
    deliveryJobs: Number(sql(DELIVERY_JOBS)),
  };
}
// The tables whose row count changed, with the change.
function delta(before, after) {
  const changed = {};
  for (const [table, count] of Object.entries(after.tables)) {
    if (count !== before.tables[table]) {
      changed[table] = count - before.tables[table];
    }
  }
  if (after.deliveryJobs !== before.deliveryJobs) {
    changed["operational_jobs:notification.deliver"] =
      after.deliveryJobs - before.deliveryJobs;
  }
  return changed;
}
function measured(action) {
  const before = snapshot();
  const outcome = action();
  return { outcome, changed: delta(before, snapshot()) };
}
// What one emission adds: an in-app and an email Notification, and the email's
// one delivery job.
const ONE_EMISSION = Object.freeze({
  notifications: 2,
  operational_jobs: 1,
  "operational_jobs:notification.deliver": 1,
});

// The Notifications of one type for one recipient, oldest first, with the
// database's own link and recipient role and the delivery jobs of each.
function notes(user, type) {
  return JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('channel', n.channel, 'state', n.state, 'event_type', n.source_event_type, 'source', n.source_event_id, 'link', public.notification_link_path(n), 'role', public.notification_recipient_role(n), 'jobs', (select count(*) from public.operational_jobs as j where j.job_type = 'notification.deliver' and j.subject_type = 'notification' and j.subject_id = n.id)) order by n.created_at, n.channel), '[]')::text from public.notifications as n where n.recipient_user_id = '${user}' and n.notification_type = ${lit(type)};`,
    ),
  );
}
// The audit events of one profile with one action code, oldest first.
const auditIds = (who, action) =>
  sql(
    `select coalesce(string_agg(a.id::text, ',' order by a.occurred_at, a.id), '') from public.audit_events as a where a.resource_type = 'attorney_profile' and a.resource_id = '${who.profile}' and a.action_code = ${lit(action)};`,
  )
    .split(",")
    .filter(Boolean);

// One emission's pair: the in-app (delivered, no job) and the email (pending,
// one job) Notification of one source, both with the expected link and role.
function assertPair(pair, source, eventType, link) {
  assert.equal(pair.length, 2, JSON.stringify(pair));
  const [email, inApp] = [...pair].sort((a, b) =>
    a.channel.localeCompare(b.channel),
  );
  assert.deepEqual(
    { ...inApp },
    {
      channel: "in_app",
      state: "delivered",
      event_type: eventType,
      source,
      link,
      role: "attorney",
      jobs: 0,
    },
  );
  assert.deepEqual(
    { ...email },
    {
      channel: "email",
      state: "pending",
      event_type: eventType,
      source,
      link,
      role: "attorney",
      jobs: 1,
    },
  );
}
const bySource = (rows, source) => rows.filter((r) => r.source === source);

// ---------------------------------------------------------------------------
// MIG: the migration, the catalog it leaves, the replaced bodies
// ---------------------------------------------------------------------------

const CATALOG_QUERIES = Object.freeze({
  relations:
    "select coalesce(string_agg(relkind::text || ':' || relname, ',' order by relname), '') from pg_class where relnamespace = 'public'::regnamespace;",
  columns:
    "select coalesce(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, ordinal_position), '') from information_schema.columns where table_schema = 'public';",
  indexes:
    "select coalesce(string_agg(indexdef, ',' order by indexname), '') from pg_indexes where schemaname = 'public';",
  triggers:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), ',' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), ',' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, ',' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  views:
    "select coalesce(string_agg(viewname || ':' || md5(definition), ',' order by viewname), '') from pg_views where schemaname = 'public';",
  policy_types:
    "select coalesce(string_agg(code, ',' order by code), '') from public.policy_types;",
  capability_codes:
    "select coalesce(string_agg(capability_code, ',' order by capability_code), '') from public.capability_definitions;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, ',' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role');",
  default_privileges:
    "select coalesce(string_agg(defaclrole::regrole::text || ':' || defaclobjtype::text || ':' || array_to_string(defaclacl, ';'), ',' order by defaclrole::regrole::text, defaclobjtype), '') from pg_default_acl;",
  functions:
    "select coalesce(string_agg(p.oid::regprocedure::text, '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace;",
});

// One line per function: its signature, then everything but the body (the
// attributes) and the body's digest.
const FUNCTION_LINES =
  "select coalesce(string_agg(p.oid::regprocedure::text || '#' || p.prosecdef::text || ':' || p.provolatile::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || l.lanname || ':' || pg_get_function_result(p.oid) || ':' || pg_get_userbyid(p.proowner) || ':' || coalesce(array_to_string(p.proacl, ';'), '') || ':' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')) || '#' || md5(p.prosrc), '\n' order by p.oid::regprocedure::text), '') from pg_proc p join pg_language l on l.oid = p.prolang where p.pronamespace = 'public'::regnamespace;";
const CONSTRAINTS =
  "select coalesce(string_agg(conrelid::regclass::text || '.' || conname || '=' || pg_get_constraintdef(oid), '\n' order by conrelid::regclass::text, conname), '') from pg_constraint where connamespace = 'public'::regnamespace;";

const REPLACED = Object.freeze(
  [
    "attorney_submit_application()",
    "notification_link_path(notifications)",
    "notification_recipient_role(notifications)",
    "notification_types()",
    "request_withdraw(uuid)",
    "staff_change_attorney_lifecycle(uuid,text,text)",
    "staff_change_profile_stage(uuid,text,text,text)",
  ].sort(),
);
// The commands among them, each with exactly one emission added.
const EMITTING = Object.freeze([
  "attorney_submit_application()",
  "request_withdraw(uuid)",
  "staff_change_attorney_lifecycle(uuid,text,text)",
  "staff_change_profile_stage(uuid,text,text,text)",
]);

function functionMap(db) {
  return new Map(
    sql(FUNCTION_LINES, db)
      .split("\n")
      .map((line) => {
        const [signature, attributes, body] = line.split("#");
        return [signature.replaceAll(", ", ","), { attributes, body }];
      }),
  );
}

function bodyOf(signature, db) {
  return Buffer.from(
    sql(
      `select encode(convert_to(prosrc, 'UTF8'), 'base64') from pg_proc where oid = 'public.${signature}'::regprocedure;`,
      db,
    ).replace(/\s+/g, ""),
    "base64",
  ).toString("utf8");
}

// The lines the replacement added, when the earlier body is a subsequence of
// the new one (an audit insert's closing line may carry the new returning
// clause); null when any earlier line is changed, moved or missing.
function addedLines(before, after) {
  const old = before.split("\n");
  const fresh = after
    .replace(/\n {2}\)\n {2}returning id into v_event;/g, "\n  );")
    .split("\n");
  const added = [];
  let i = 0;
  for (const line of fresh) {
    if (i < old.length && line === old[i]) {
      i += 1;
    } else {
      added.push(line);
    }
  }
  return i === old.length ? added : null;
}

async function migrationChecks() {
  await check(
    "MIG-1 the application notifications migration directly follows the staff dashboard reads migration, its bytes are the pinned bytes, it is registered as sequence 91 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, and it applies without notices",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the notifications type check (v3 -> v4, every earlier pair kept) and the bodies of the seven replaced functions: no relation, column, index, trigger, row policy, type, view, policy type, capability code, table grant, default privilege or function is added or removed, and every replaced function keeps its signature, security mode, volatility, settings, language, result, owner, privileges and comment",
    () => {
      const differences = {};
      for (const [name, query] of Object.entries(CATALOG_QUERIES)) {
        if (sql(query, BASE_DB) !== sql(query, INVENTORY_DB)) {
          differences[name] = true;
        }
      }
      assert.deepEqual(differences, {});
      const before = sql(CONSTRAINTS, BASE_DB).split("\n");
      const after = sql(CONSTRAINTS, INVENTORY_DB).split("\n");
      const removed = before.filter((line) => !after.includes(line));
      const added = after.filter((line) => !before.includes(line));
      assert.equal(removed.length, 1);
      assert.equal(added.length, 1);
      assert.match(removed[0], /^notifications\.notifications_type_v3_check=/);
      assert.match(added[0], /^notifications\.notifications_type_v4_check=/);
      const pairs = (def) =>
        [
          ...def.matchAll(
            /notification_type = '([a-z_]+)'::text\) AND \(source_event_type = '([a-z_.]+)'::text/g,
          ),
        ].map((m) => `${m[1]}=${m[2]}`);
      const v3 = pairs(removed[0]);
      const v4 = pairs(added[0]);
      assert.equal(v3.length, 14);
      assert.deepEqual(
        v4.filter((pair) => !v3.includes(pair)),
        [
          "request_withdrawn=consultation_request.withdrawn",
          "application_submitted=attorney_profile.application_submitted",
          "application_information_requested=attorney_profile.information_requested",
          "application_status_changed=attorney_profile.stage_changed",
        ],
      );
      assert.deepEqual(
        v4.filter((pair) => v3.includes(pair)),
        v3,
      );
      const base = functionMap(BASE_DB);
      const inventory = functionMap(INVENTORY_DB);
      assert.deepEqual([...inventory.keys()], [...base.keys()]);
      const changed = [];
      for (const [signature, now] of inventory) {
        const was = base.get(signature);
        assert.equal(now.attributes, was.attributes, signature);
        if (now.body !== was.body) {
          changed.push(signature);
        }
      }
      assert.deepEqual(changed.sort(), [...REPLACED]);
      return { constraint: "v3 -> v4", replaced: changed };
    },
  );

  await check(
    "MIG-3 each replaced body is its earlier body byte-for-byte with lines only added (the audit insert's returning clause aside): the commands add their variable, the source capture and exactly one notification_emit; the vocabulary functions add the four types' list entries, recipient rules and links and emit nothing",
    () => {
      const detail = {};
      for (const signature of REPLACED) {
        const added = addedLines(
          bodyOf(signature, BASE_DB),
          bodyOf(signature, INVENTORY_DB),
        );
        assert.ok(added !== null, `${signature}: an earlier line changed`);
        assert.ok(added.length > 0, signature);
        const emits = added.filter((l) =>
          l.includes("perform public.notification_emit("),
        ).length;
        assert.equal(emits, EMITTING.includes(signature) ? 1 : 0, signature);
        detail[signature] = added.length;
      }
      // The vocabulary list gains exactly the four types, before the
      // practice-area types.
      assert.equal(
        sql("select array_to_string(public.notification_types(), ',');"),
        [
          "request_awaiting_decision",
          "request_accepted",
          "request_declined",
          "request_expired",
          "consultation_ready",
          "message_received",
          "document_shared",
          "consultation_cancelled",
          "consultation_outcome_recorded",
          "review_available",
          "complaint_received",
          "request_withdrawn",
          "application_submitted",
          "application_information_requested",
          "application_status_changed",
          "practice_area_information_requested",
          "practice_area_request_decided",
          "practice_area_status_changed",
          // DEV-001 release 6 staging fixes (F18,
          // 20261220080000_dev_001_refund_notification): appended later.
          "refund_confirmed",
          // DEV-001 release 6 staging fixes (P4,
          // 20261221060000_dev_001_p4_reminders_and_payment_review): appended
          // later.
          "consultation_reminder",
          "payment_review_opened",
          // DEV-001 release 6 staging fixes (P2,
          // 20261222050000_dev_001_p2_consultation_timing_reads_notifications):
          // appended later.
          "consultation_joinable",
          "consultation_flagged",
          "consultation_started",
          // DEV-001 release 6 staging fixes (P3,
          // 20261224030000_dev_001_p3_time_change_notifications): appended
          // later.
          "time_change_requested",
          "time_change_accepted",
          "time_change_not_accepted",
          "time_change_withdrawn",
        ].join(","),
      );
      return detail;
    },
  );
}

// ---------------------------------------------------------------------------
// N: emission, recipient, link, no duplicate, nothing else
// ---------------------------------------------------------------------------

async function notificationChecks() {
  const p = applicant("Synthetic Applicant One");
  world.p = p;

  await check(
    "N-1 a submitted application writes exactly one application_submitted emission to the applicant (in-app delivered, email pending with one delivery job), sourced from the submission's own audit event and linked to the application status page; the change itself is as before (under_review, one attorney_application_submitted audit event) and nothing else is written; a repeated submission is locked and writes nothing",
    () => {
      const first = measured(() => submit(p));
      assert.equal(first.outcome, "applied");
      assert.equal(profileState(p), "under_review");
      assert.deepEqual(first.changed, { audit_events: 1, ...ONE_EMISSION });
      const [event] = auditIds(p, "attorney_application_submitted");
      assert.equal(
        sql(
          `select before_snapshot::text || '|' || after_snapshot::text || '|' || actor_type from public.audit_events where id = '${event}';`,
        ),
        '{"profile_state": "applicant"}|{"profile_state": "under_review"}|attorney',
      );
      assertPair(
        notes(p.user, "application_submitted"),
        event,
        "attorney_profile.application_submitted",
        "/attorney/application",
      );
      const again = measured(() => submit(p));
      assert.equal(again.outcome, "locked");
      assert.deepEqual(again.changed, {});
      return { event };
    },
  );

  await check(
    "N-2 a staff request for more information writes one application_information_requested emission to the applicant, linked to the application status page and sourced from the request's audit event (which still carries the message); a repeat is locked and writes nothing; each later round (resubmission, a second request) is a new emission of its own event, never a duplicate",
    () => {
      const message = "Synthetic: please add the synthetic certificate.";
      const asked = measured(() =>
        stage(world.verifier, p, "request_information", message, null),
      );
      assert.equal(asked.outcome, "applied");
      assert.equal(profileState(p), "applicant");
      assert.deepEqual(asked.changed, { audit_events: 1, ...ONE_EMISSION });
      const [event] = auditIds(p, "attorney_information_requested");
      assert.equal(
        sql(
          `select after_snapshot ->> 'message_to_applicant' from public.audit_events where id = '${event}';`,
        ),
        message,
      );
      assertPair(
        notes(p.user, "application_information_requested"),
        event,
        "attorney_profile.information_requested",
        "/attorney/application",
      );
      const repeat = measured(() =>
        stage(world.verifier, p, "request_information", message, null),
      );
      assert.equal(repeat.outcome, "locked");
      assert.deepEqual(repeat.changed, {});
      // A second round.
      assert.equal(submit(p), "applied");
      assert.equal(
        stage(world.verifier, p, "request_information", message, null),
        "applied",
      );
      assert.equal(submit(p), "applied");
      const submissions = auditIds(p, "attorney_application_submitted");
      const requests = auditIds(p, "attorney_information_requested");
      assert.equal(submissions.length, 3);
      assert.equal(requests.length, 2);
      const submitted = notes(p.user, "application_submitted");
      const informed = notes(p.user, "application_information_requested");
      assert.equal(submitted.length, 6);
      assert.equal(informed.length, 4);
      for (const id of submissions) {
        assertPair(
          bySource(submitted, id),
          id,
          "attorney_profile.application_submitted",
          "/attorney/application",
        );
      }
      for (const id of requests) {
        assertPair(
          bySource(informed, id),
          id,
          "attorney_profile.information_requested",
          "/attorney/application",
        );
      }
      return { submissions: submissions.length, requests: requests.length };
    },
  );

  await check(
    "N-3 each staff stage decision writes one application_status_changed emission sourced from its audit event: approval and reinstatement link the Overview, suspension and removal the application status page; a repeated decision is locked and writes nothing; the stages move exactly as before",
    () => {
      const steps = [
        [
          "approve",
          () =>
            stage(
              world.verifier,
              p,
              "approve",
              null,
              "Synthetic approval note.",
            ),
          "approved",
          "/attorney/dashboard",
        ],
        [
          "approve again",
          () =>
            stage(
              world.verifier,
              p,
              "approve",
              null,
              "Synthetic approval note.",
            ),
          null,
          null,
        ],
        [
          "suspend",
          () =>
            stage(
              world.verifier,
              p,
              "suspend",
              null,
              "Synthetic suspension note.",
            ),
          "suspended",
          "/attorney/application",
        ],
        [
          "reinstate",
          () =>
            lifecycle(
              world.verifier,
              p,
              "reinstate",
              "Synthetic reinstatement note.",
            ),
          "approved",
          "/attorney/dashboard",
        ],
        [
          "remove",
          () =>
            lifecycle(world.verifier, p, "remove", "Synthetic removal note."),
          "removed",
          "/attorney/application",
        ],
        [
          "remove again",
          () =>
            lifecycle(world.verifier, p, "remove", "Synthetic removal note."),
          null,
          null,
        ],
      ];
      const seen = [];
      for (const [name, action, stageAfter, link] of steps) {
        const before = auditIds(p, "attorney_profile_state_changed");
        const result = measured(action);
        if (stageAfter === null) {
          assert.equal(result.outcome, "locked", name);
          assert.deepEqual(result.changed, {}, name);
          continue;
        }
        assert.equal(result.outcome, "applied", name);
        assert.equal(profileState(p), stageAfter, name);
        assert.deepEqual(
          result.changed,
          { audit_events: 1, ...ONE_EMISSION },
          name,
        );
        const event = auditIds(p, "attorney_profile_state_changed").find(
          (id) => !before.includes(id),
        );
        assert.equal(
          sql(
            `select after_snapshot ->> 'profile_state' from public.audit_events where id = '${event}';`,
          ),
          stageAfter,
          name,
        );
        assertPair(
          bySource(notes(p.user, "application_status_changed"), event),
          event,
          "attorney_profile.stage_changed",
          link,
        );
        // Hosted E2E r116 R3: while the profile is suspended, the attorney's
        // own center at aal2 answers the suspension Notification first (the
        // page the suspension email links to reads it), and nothing at aal1.
        if (stageAfter === "suspended") {
          const own = rowsAs(
            "authenticated",
            p.auth,
            "select notification_type || '=' || coalesce(link_path, 'null') from public.notification_center();",
          );
          assert.equal(
            own[0],
            "application_status_changed=/attorney/application",
            name,
          );
          assert.deepEqual(
            rowsAs(
              "authenticated",
              p.auth,
              "select notification_type from public.notification_center();",
              { aal: "aal1" },
            ),
            [],
            name,
          );
        }
        seen.push(`${name}:${link}`);
      }
      assert.equal(notes(p.user, "application_status_changed").length, 8);
      return seen;
    },
  );

  await check(
    "N-4 refused calls write nothing: an invalid intent or an over-long note, a caller without the verification capability, a client and an anonymous caller change no row and emit nothing",
    () => {
      const q = applicant("Synthetic Applicant Two");
      assert.equal(submit(q), "applied");
      const client = newClient();
      const cases = {
        invalid_intent: () => stage(world.verifier, q, "deny", null, "x"),
        overlong_note: () =>
          stage(world.verifier, q, "approve", null, "x".repeat(501)),
        no_capability: () =>
          stage(world.plainStaff, q, "approve", null, "Synthetic note."),
        client: () =>
          as(
            "authenticated",
            client.auth,
            `select public.staff_change_profile_stage('${q.profile}'::uuid, 'approve', null, 'Synthetic note.');`,
          ),
        lifecycle_invalid: () => lifecycle(world.verifier, q, "remove", null),
        anonymous_submit: () =>
          as("anon", null, "select public.attorney_submit_application();"),
      };
      const outcomes = {};
      for (const [name, action] of Object.entries(cases)) {
        const result = measured(action);
        outcomes[name] = result.outcome;
        assert.deepEqual(result.changed, {}, name);
      }
      assert.deepEqual(outcomes, {
        invalid_intent: "invalid",
        overlong_note: "invalid",
        no_capability: "denied",
        client: "denied",
        lifecycle_invalid: "invalid",
        anonymous_submit: "ERROR 42501",
      });
      assert.equal(profileState(q), "under_review");
      return outcomes;
    },
  );

  await check(
    "N-5 a Request that had reached the attorney (awaiting the attorney's decision) and is withdrawn by the client writes one request_withdrawn emission to that attorney, linked to the attorney's own Request page; the client receives none; a Request that had not reached the attorney emits nothing; the two withdrawals otherwise write exactly the same rows; a repeated withdrawal writes nothing",
    () => {
      const reached = makeRequest({ key: "D" });
      assert.equal(requestOf(reached.request).state, "awaiting_attorney");
      // Authorization before the decision: held, not yet offered.
      const unreached = makeRequest({ key: "S" });
      assert.equal(requestOf(unreached.request).state, "slot_held");
      assert.equal(
        sql(
          `select public.decision_request_offered('${unreached.request}')::text || '|' || public.decision_request_offered('${reached.request}')::text;`,
        ),
        "false|true",
      );
      const a = measured(() => withdraw(reached.client, reached.request));
      assert.equal(a.outcome, "withdrawn");
      const b = measured(() => withdraw(unreached.client, unreached.request));
      assert.equal(b.outcome, "withdrawn");
      assert.equal(requestOf(reached.request).state, "cancelled");
      assert.equal(requestOf(unreached.request).state, "cancelled");
      const rest = (changed) =>
        Object.fromEntries(
          Object.entries(changed).filter(
            ([table]) =>
              ![
                "notifications",
                "operational_jobs:notification.deliver",
              ].includes(table),
          ),
        );
      // The emission's delivery job is one more operational job.
      const withoutJob = { ...rest(a.changed) };
      withoutJob.operational_jobs = (withoutJob.operational_jobs ?? 0) - 1;
      if (withoutJob.operational_jobs === 0) {
        delete withoutJob.operational_jobs;
      }
      assert.deepEqual(withoutJob, rest(b.changed));
      assert.equal(a.changed.notifications, 2);
      assert.equal(a.changed["operational_jobs:notification.deliver"], 1);
      assert.equal(b.changed.notifications ?? 0, 0);
      const toAttorney = notes(world.ann.user, "request_withdrawn");
      assertPair(
        toAttorney,
        reached.request,
        "consultation_request.withdrawn",
        `/attorney/requests/${reached.request}`,
      );
      assert.deepEqual(notes(reached.client.user, "request_withdrawn"), []);
      assert.deepEqual(notes(unreached.client.user, "request_withdrawn"), []);
      const again = measured(() => withdraw(reached.client, reached.request));
      assert.equal(again.outcome, "not_withdrawable");
      assert.deepEqual(again.changed, {});
      return { reached: a.changed, unreached: b.changed };
    },
  );

  await check(
    "N-6 recipients: only the attorney of the event is its recipient (another user as recipient of the same event answers no role and no link), each attorney's notification center lists exactly their own new Notifications with the database's links, and the vocabulary refuses a new type with another source event",
    () => {
      const other = world.ann.user;
      for (const type of [
        "application_submitted",
        "application_information_requested",
        "application_status_changed",
      ]) {
        assert.equal(
          sql(
            `select coalesce(public.notification_recipient_role(jsonb_populate_record(n, jsonb_build_object('recipient_user_id', '${other}'))), 'null') || '|' || coalesce(public.notification_link_path(jsonb_populate_record(n, jsonb_build_object('recipient_user_id', '${other}'))), 'null') from public.notifications n where n.recipient_user_id = '${world.p.user}' and n.notification_type = ${lit(type)} limit 1;`,
          ),
          "null|null",
          type,
        );
      }
      assert.equal(
        sql(
          `select coalesce(public.notification_recipient_role(jsonb_populate_record(n, jsonb_build_object('recipient_user_id', '${world.p.user}'))), 'null') from public.notifications n where n.recipient_user_id = '${other}' and n.notification_type = 'request_withdrawn' limit 1;`,
        ),
        "null",
      );
      // The center at aal2 (a removed attorney's account still reads its own).
      const center = rowsAs(
        "authenticated",
        world.p.auth,
        "select notification_type || '=' || coalesce(link_path, 'null') from public.notification_center() order by created_at, notification_id;",
      );
      assert.equal(center.length, 3 + 2 + 4);
      assert.ok(
        center.every((line) =>
          /^application_(submitted|information_requested)=\/attorney\/application$|^application_status_changed=\/attorney\/(application|dashboard)$/.test(
            line,
          ),
        ),
        center.join("\n"),
      );
      const annCenter = rowsAs(
        "authenticated",
        world.ann.auth,
        "select notification_type || '=' || coalesce(link_path, 'null') from public.notification_center() where notification_type like 'application%' or notification_type = 'request_withdrawn';",
      );
      assert.equal(annCenter.length, 1);
      assert.match(annCenter[0], /^request_withdrawn=\/attorney\/requests\//);
      for (const [type, source] of [
        ["request_withdrawn", "consultation.ready"],
        ["application_submitted", "attorney_profile.stage_changed"],
        ["application_status_changed", "consultation_request.withdrawn"],
      ]) {
        const result = psql(
          `begin; insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, sent_at, delivered_at) values ('${world.p.user}', '${type}', '${source}', '${uid()}', 'in_app', 'delivered', now(), now()); rollback;`,
        );
        assert.notEqual(result.status, 0, type);
        assert.equal(sqlstateOf(result.stderr), "23514", type);
      }
      return { center: center.length };
    },
  );

  await check(
    "N-7 the delivery job of an application email reads the applicant's own notification center (the attorney center path) and the type; the email template carries no outcome",
    () => {
      const job = sql(
        `select j.id from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id where j.job_type = 'notification.deliver' and n.recipient_user_id = '${world.p.user}' and n.notification_type = 'application_status_changed' order by n.created_at desc limit 1;`,
      );
      sql(
        `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'dev001-proof', attempt_count = attempt_count + 1, available_at = now() + interval '60 seconds' where id = '${job}';`,
      );
      const context = JSON.parse(
        as(
          "service_role",
          null,
          `select json_build_object('outcome', c.outcome, 'type', c.notification_type, 'center', c.center_path, 'address', c.recipient_address is not null)::text from public.notification_job_context('${job}') c;`,
        ),
      );
      assert.deepEqual(context, {
        outcome: "act",
        type: "application_status_changed",
        center: "/attorney/notifications",
        address: true,
      });
      return context;
    },
  );

  await check(
    "N-8 a notification problem never fails or changes the change itself: with every notification insert refused (a temporary owner constraint, rolled back), a submission still commits its stage and audit event, and the missing Notification is audited as notification.not_created with what operations need to emit it again",
    () => {
      const r = applicant("Synthetic Applicant Three");
      const result = psql(
        [
          "begin;",
          "alter table public.notifications add constraint dev001_proof_refuse_all check (false) not valid;",
          ...sessionLines("authenticated", r.auth),
          "select public.attorney_submit_application();",
          "reset role;",
          `select profile_state from public.attorney_profiles where id = '${r.profile}';`,
          `select count(*) from public.audit_events where resource_id = '${r.profile}' and action_code = 'attorney_application_submitted';`,
          `select after_snapshot ->> 'notification_type' || '|' || (after_snapshot ->> 'source_event_type') || '|' || (after_snapshot ->> 'channel') || '|' || (after_snapshot ->> 'recipient_user_id') from public.audit_events where action_code = 'notification.not_created' and after_snapshot ->> 'recipient_user_id' = '${r.user}';`,
          `select count(*) from public.notifications where recipient_user_id = '${r.user}';`,
          "rollback;",
        ].join("\n"),
      );
      assert.equal(result.status, 0, result.stderr);
      const lines = result.stdout
        .trim()
        .split("\n")
        .filter((line) => line !== "t" && line !== "");
      assert.deepEqual(lines, [
        "applied",
        "under_review",
        "1",
        `application_submitted|attorney_profile.application_submitted|in_app|${r.user}`,
        "0",
      ]);
      return lines;
    },
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  try {
    startCluster();
    applyMigrations();
    sql("select public.record_deployment_environment('development', null);");
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    seed();
    await migrationChecks();
    await notificationChecks();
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
