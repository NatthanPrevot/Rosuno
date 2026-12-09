// DEV-001 disposable PostgreSQL proof: the attorney's own application
// history (attorney_application_history; pass 11, PASS3 A-APP-5: the
// "Application history" card of the attorney's professional setup).
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-attorney-application-history-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54422). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the hosted
// platform's default privileges, and a no-op public.rls_auto_enable() are
// synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before this migration, and an inventory one migrated exactly
// through it, so the catalog the migration leaves can be compared with the
// catalog before it without any later migration's own objects. The migration
// is pinned by SHA-256.
//
// Preparation mode (before the migration is committed): set
// DEV_001_APPLICATION_HISTORY_REPOSITORY_ROOT to a directory whose
// supabase/migrations holds every committed migration plus the draft; the
// draft must then be the newest file, and its register row is not checked
// (the register is checked when the proof runs in the repository).
//
// Configuration: every policy version is development configuration created by
// the owner role inside this disposable cluster (synthetic payment flows,
// timing keys, engagement parameters, the XTS test currency, the synthetic
// modality and a SYN_* Regulatory Mode), as in the DEV-001 workspace reads
// proof whose fixtures this proof reuses. Every account, Intake, Request,
// payment, provider event, Consultation and capability grant is synthetic
// test data, never a product value. Every application step is made through
// the real commands (the attorney's submission, the staff stage decisions and
// lifecycle changes); only the bound check plants synthetic audit events, as
// the probe says.
//
// Request sessions are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (clients at aal1,
// attorneys and staff at aal2 unless a probe says otherwise); anonymous and
// service_role requests run without a subject. The providers are simulated
// exactly as in the S11 proofs (the probes play the worker and the webhook
// route as service_role).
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

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54422;
const DB = "rosuno_dev001_application_history_proof";
const BASE_DB = "rosuno_dev001_application_history_proof_base";
const INVENTORY_DB = "rosuno_dev001_application_history_proof_inventory";
const PREPARATION_VARIABLE = "DEV_001_APPLICATION_HISTORY_REPOSITORY_ROOT";
const PREPARATION = process.env[PREPARATION_VARIABLE];
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261208020000_dev_001_staff_consultation_lists.sql";
const OWN_MIGRATION = "20261208030000_dev_001_attorney_application_history.sql";
const OWN_SHA256 =
  "3225f0e552ea07a76d75a55b1361bfeb835672672a90dda202f20322eb90b98d";
const OWN_SEQUENCE = 100;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-application-history-proof";
const TMP_PREFIX = "rosuno-dev-001-application-history-db-proof-";

// The one read, its identity arguments and result columns.
const FUNCTION = "attorney_application_history()";
const RESULT =
  "TABLE(occurred_at timestamp with time zone, event_kind text, stage_before text, stage_after text)";
const KEYS = Object.freeze([
  "event_kind",
  "occurred_at",
  "stage_after",
  "stage_before",
]);
const READ_NAMES = Object.freeze(["attorney_application_history"]);

const report = {
  proof:
    "DEV-001 attorney application history disposable local PostgreSQL proof",
  mode: PREPARATION ? "preparation" : "repository",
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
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

// The migration set, its order and (in the repository) its registration.
function applyMigrations() {
  const files = migrationFiles();
  const own = files.indexOf(OWN_MIGRATION);
  assert.ok(own > 0, `${OWN_MIGRATION} is present`);
  assert.equal(
    files[own - 1],
    PREVIOUS_MIGRATION,
    `${OWN_MIGRATION} directly follows ${PREVIOUS_MIGRATION}`,
  );
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION)),
  );
  if (PREPARATION) {
    assert.equal(own, files.length - 1, "the draft is the newest migration");
    report.migrations.registration = `not checked in preparation mode (${PREPARATION_VARIABLE} is set); the register row, the Program reference and every later migration are checked when the proof runs in the repository`;
  } else {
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
    assert.equal(row.sequence, OWN_SEQUENCE);
    assert.deepEqual(row.depends_on, [previous]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    assert.ok(
      typeof row.rollback_plan === "string" && row.rollback_plan !== "",
    );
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
  }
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
    process.stderr.write(`[${LOG_PREFIX}] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[${LOG_PREFIX}] FAIL ${name}\n${error?.stack ?? error}\n`,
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
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', '${accountState}');`,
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
  // Authorization before the decision, capture at the acceptance: captured
  // payments for the dispute events.
  A: {
    flow: FLOW_ALL(BEFORE, "at_attorney_acceptance"),
    scheduling: SCHEDULING({ ...TIMING, ...NEAR }),
  },
  // Authorization at the acceptance: a Request awaits the attorney as soon as
  // it is created (decisions, withdrawals and could_not_proceed).
  D: {
    flow: FLOW_ALL(AT_ACCEPTANCE, "at_attorney_acceptance"),
    scheduling: SCHEDULING({ ...TIMING, ...NEAR }),
  },
  // As D, with a 2-second scheduled response window (expiry).
  E: {
    flow: FLOW_ALL(AT_ACCEPTANCE, "at_attorney_acceptance"),
    scheduling: SCHEDULING({
      ...TIMING,
      ...NEAR,
      scheduled_request_response_window_seconds: 2,
    }),
  },
});

// The synthetic attorneys' availability zone: a whole-hour offset from UTC
// chosen when the proof starts so that local midnight, where one day's
// availability window ends and the next begins, falls about twelve hours from
// now. A Talk Now Request (now to now plus its length) or a slot near now is
// then inside one window whatever the hour the proof runs, and the 30-minute
// slots of nextSlot (UTC whole and half hours) never straddle a window's end.
// (Etc/GMT names invert the sign: Etc/GMT-5 is five hours ahead of UTC.)
const AVAILABILITY_ZONE = (() => {
  const offset = 12 - new Date().getUTCHours();
  return offset === 0
    ? "UTC"
    : offset > 0
      ? `Etc/GMT-${offset}`
      : `Etc/GMT+${-offset}`;
})();

let licenceNumber = 0;

function attorney({ name, jurisdictions = [], profileState = "approved" }) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', ${lit(profileState)}, ${lit(name)}, 7);`,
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

// Another submitted Intake of the same client.
function withIntake(client) {
  const intake = uid();
  sql(
    `insert into public.intakes (id, client_id, state) values ('${intake}', '${client.client}', 'submitted');`,
  );
  return { ...client, intake };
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

function authorize(client, request) {
  const line = asClient(
    client,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') || '|' || coalesce(problem, '') from public.client_authorize_payment(${lit(request)});`,
  );
  const [outcome, payment, problem] = line.split("|");
  return { outcome, payment: payment || null, problem: problem || null, line };
}

function jsonOf(statement) {
  return JSON.parse(sql(statement) || "null");
}

const rowOf = (table, where) =>
  jsonOf(
    `select row_to_json(t)::text from public.${table} t where ${where} limit 1;`,
  );
const requestOf = (id) => rowOf("consultation_requests", `id = '${id}'`);
const consultationOf = (request) =>
  rowOf("consultations", `consultation_request_id = '${request}'`);
const livePaymentOf = (request) =>
  rowOf(
    "payment_transactions",
    `consultation_request_id = '${request}' order by created_at desc`,
  );

function openJob(type, subjectType, subjectId) {
  return (
    sql(
      `select id from public.operational_jobs where job_type = ${lit(type)} and subject_type = ${lit(subjectType)} and subject_id = '${subjectId}' and state in ('pending', 'running', 'escalated');`,
    ) || null
  );
}

// The probe plays the worker: one specific job is claimed as job_claim would
// (one more attempt, a lease), then the service role reads its context and
// records its result, and completes it.
function runJob(type, subjectType, subjectId, resultOf) {
  const job = openJob(type, subjectType, subjectId);
  assert.ok(job, `an open ${type} job for ${subjectId}`);
  sql(
    `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'dev001-proof', attempt_count = attempt_count + 1, available_at = now() + interval '60 seconds' where id = '${job}';`,
  );
  const context = JSON.parse(
    as(
      "service_role",
      null,
      `select row_to_json(c)::text from public.payment_job_context('${job}') c;`,
    ),
  );
  const observation = resultOf(context);
  const outcome =
    observation === null
      ? null
      : as(
          "service_role",
          null,
          `select public.payment_record_operation('${job}', ${lit(observation)}::jsonb);`,
        );
  assert.equal(
    as(
      "service_role",
      null,
      `select public.job_complete('${job}', 'dev001-proof');`,
    ),
    "completed",
  );
  return { job, context, outcome };
}

const obs = (kind, fields = {}) => ({ kind, ...fields });

// The probe plays the webhook route: one authenticated provider event.
function providerEvent(eventType, observation) {
  world.events += 1;
  const id = `evt_synthetic_${world.events}_${uid().slice(0, 8)}`;
  const line = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(id)}, ${lit(eventType)}, now(), ${lit(`sha256:${sha256(id)}`)}, ${lit(observation)}::jsonb);`,
  );
  const [outcome, processing] = line.split("|");
  return { id, outcome, processing, line };
}

const checkoutRef = () =>
  `cs_test_syn${uid().replaceAll("-", "").slice(0, 20)}`;
const paymentRef = () => `pi_syn${uid().replaceAll("-", "").slice(0, 20)}`;

// A Request whose payment is authorized through the real S7 paths (the
// client's authorization, the checkout job and the provider's event), so a
// flow that authorizes before the decision moves it to awaiting_attorney.
function authorizedRequest(options) {
  const scenario = makeRequest(options);
  const created = authorize(scenario.client, scenario.request);
  assert.equal(created.outcome, "created", created.line);
  runJob("payment.checkout", "payment_transaction", created.payment, () =>
    obs("checkout_open", { checkout_reference: checkoutRef() }),
  );
  const reference = paymentRef();
  const total = Number(
    sql(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${scenario.request}';`,
    ),
  );
  const event = providerEvent(
    "payment_intent.amount_capturable_updated",
    obs("authorization_confirmed", {
      payment_transaction_id: created.payment,
      payment_reference: reference,
      amount_minor: total,
      currency_code: "XTS",
    }),
  );
  assert.equal(event.processing, "applied", event.line);
  return { ...scenario, payment: created.payment, reference, total };
}

// A payment taken to captured through the real paths.
function capturedPayment(options) {
  const p = authorizedRequest(options);
  assert.equal(
    sql(`select public.payment_request_capture('${p.payment}');`),
    "capture_requested",
  );
  const done = runJob("payment.capture", "payment_transaction", p.payment, () =>
    obs("capture_confirmed", {
      payment_reference: p.reference,
      amount_minor: p.total,
      currency_code: "XTS",
    }),
  );
  assert.equal(done.outcome, "applied");
  return p;
}

const ACCEPT_SQL = (request) =>
  `select outcome || '|' || coalesce(consultation_id::text, '') || '|' || coalesce(problem, '') from public.attorney_accept_request(${lit(request)});`;

function accept(who, request, options = {}) {
  const [outcome, consultation, problem] = (
    asAttorney(who, ACCEPT_SQL(request), options) ?? ""
  ).split("|");
  return {
    outcome,
    consultation: consultation || null,
    problem: problem || null,
  };
}
const decline = (who, request) =>
  asAttorney(
    who,
    `select outcome from public.attorney_decline_request(${lit(request)});`,
  );
const withdraw = (client, request) =>
  asClient(
    client,
    `select outcome from public.request_withdraw(${lit(request)});`,
  );

// A Consultation accepted through the real S6, S7 and S8 paths.
function acceptedConsultation({
  key = "S",
  requestPath = "scheduled",
  who,
  client = null,
}) {
  const s = authorizedRequest({ key, requestPath, lawyer: who, client });
  const decision = accept(who, s.request);
  assert.equal(decision.outcome, "accepted", JSON.stringify(decision));
  const consultation = consultationOf(s.request);
  assert.ok(consultation, "the acceptance created the Consultation");
  return { ...s, consultation: consultation.id };
}

const clientCancel = (s) =>
  JSON.parse(
    asClient(
      s.client,
      `select row_to_json(x)::text from public.consultation_cancel(${lit(s.consultation)}) x;`,
    ),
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

// Owner fixture with triggers bypassed (the probe says where it is used).
function planted(statement) {
  sql(
    `begin;
     set local session_replication_role = replica;
     ${statement}
     commit;`,
  );
}

const keysOf = (row) => Object.keys(row).sort().join(",");
const API = Object.freeze(["anon", "service_role"]);
// The SQLSTATE of a direct call by anon and by service_role.
const apiRefusals = (statement) =>
  Object.fromEntries(API.map((role) => [role, as(role, null, statement)]));
const clock = () => sql("select clock_timestamp()::text;");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function untilPast(timestamp) {
  const target = new Date(timestamp).getTime() + 300;
  while (Date.now() < target) {
    await sleep(100);
  }
}

function seed() {
  world.staff = newAccount();
  world.mode = newRegulatoryMode("SYN_DEV001_READS");
  world.J = {};
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, PLATFORM);
  for (const [key, config] of Object.entries(JURISDICTIONS)) {
    const id = newJurisdiction(`SYN_DEV001_${key}`);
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
  world.ann = lawyer("Ann Synthetic", "S", "A", "D", "E");
  // A display name discovery_presentable_text refuses (a banned claim).
  world.boast = lawyer("Best Attorney Synthetic", "S", "D");
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  world.verifier = staffWith(["manage_attorney_verification", null]);
  world.ops = staffWith(["manage_consultation_operations", null]);
  world.plainStaff = staffWith();
  world.questionSet = uid();
  sql(
    `insert into public.intake_question_sets (id, version_key, definition, published_at) values ('${world.questionSet}', 'synthetic-dev001-v1', '{"schema": "synthetic"}'::jsonb, now() - interval '2 days');`,
  );
}

// ---------------------------------------------------------------------------
// MIG: the migration, the unchanged catalog, privileges
// ---------------------------------------------------------------------------

// One catalog listing, for the before/after comparison.
const CATALOG_QUERIES = Object.freeze({
  relations:
    "select coalesce(string_agg(relkind::text || ':' || relname, ',' order by relname), '') from pg_class where relnamespace = 'public'::regnamespace;",
  columns:
    "select coalesce(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, ordinal_position), '') from information_schema.columns where table_schema = 'public';",
  constraints:
    "select coalesce(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname), '') from pg_constraint where connamespace = 'public'::regnamespace;",
  indexes:
    "select coalesce(string_agg(indexdef, ',' order by indexname), '') from pg_indexes where schemaname = 'public';",
  triggers:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), ',' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), ',' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, ',' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  policy_types:
    "select coalesce(string_agg(code, ',' order by code), '') from public.policy_types;",
  capability_codes:
    "select coalesce(string_agg(capability_code, ',' order by capability_code), '') from public.capability_definitions;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, ',' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role');",
  default_privileges:
    "select coalesce(string_agg(defaclrole::regrole::text || ':' || defaclobjtype::text || ':' || array_to_string(defaclacl, ';'), ',' order by defaclrole::regrole::text, defaclobjtype), '') from pg_default_acl;",
  // Every function the migration did not create: its definition, privileges
  // and comment are unchanged.
  existing_functions: `select coalesce(string_agg(p.oid::regprocedure::text || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ';'), '') || ':' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')), ',' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p') and p.proname not in (${READ_NAMES.map((n) => `'${n}'`).join(", ")});`,
  functions:
    "select coalesce(string_agg(p.oid::regprocedure::text, '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace;",
});

const executors = (signature) =>
  sql(
    `select coalesce(string_agg(r.rolname, ',' order by r.rolname), '') from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.rolname, 'public.${signature}', 'execute');`,
  );

// The migration's statements outside its one function body and its one
// comment literal, comments and blank lines removed, each folded onto one
// line; and the comment literal.
function statementsOf(text) {
  const body = /as \$function\$[\s\S]*?\$function\$;/g;
  const comment = / is\n  '((?:[^']|'')*)';/g;
  assert.equal(text.match(body)?.length, 1, "exactly one function body");
  assert.equal(text.match(comment)?.length, 1, "exactly one comment literal");
  const literal = comment.exec(text)[1];
  return {
    literal,
    statements: text
      .replace(body, "as <body>;")
      .replace(comment, " is <comment>;")
      .split("\n")
      .filter((l) => !/^\s*--/.test(l))
      .join("\n")
      .split(";")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  };
}

async function migrationChecks() {
  await check(
    "MIG-1 the application history migration directly follows the staff consultation lists migration, its bytes are the pinned bytes, it is registered as sequence 100 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside its function body it holds exactly the creation of the one function, its revocation from public, anon, authenticated and service_role, its grant to authenticated and its comment",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const { literal, statements } = statementsOf(
        fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8"),
      );
      assert.deepEqual(statements, [
        "create function public.attorney_application_history() returns table ( occurred_at timestamptz, event_kind text, stage_before text, stage_after text ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "revoke all on function public.attorney_application_history() from public, anon, authenticated, service_role",
        "grant execute on function public.attorney_application_history() to authenticated",
        "comment on function public.attorney_application_history() is <comment>",
      ]);
      assert.match(
        literal,
        /^DEV-001 attorney application history \(pass 11\): /,
      );
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the migration adds exactly the one function and changes nothing else: every catalog listing (relations, columns with defaults, constraints, indexes, triggers, row policies, types, policy types, capability codes, table grants, default privileges, and every existing function's definition, privileges and comment) equals the catalog before it",
    () => {
      const differences = {};
      for (const [name, query] of Object.entries(CATALOG_QUERIES)) {
        if (name === "functions") {
          continue;
        }
        if (sql(query, BASE_DB) !== sql(query, INVENTORY_DB)) {
          differences[name] = true;
        }
      }
      assert.deepEqual(differences, {});
      const before = new Set(
        sql(CATALOG_QUERIES.functions, BASE_DB).split("|"),
      );
      const added = sql(CATALOG_QUERIES.functions, INVENTORY_DB)
        .split("|")
        .filter((signature) => !before.has(signature));
      assert.deepEqual(added, [FUNCTION]);
      return { added };
    },
  );

  await check(
    "MIG-3 the read is language sql, stable, security definer with search_path exactly pg_catalog, pg_temp, takes no argument (no actor), has exactly its four result columns, is executable by authenticated only (not anon, service_role or public), carries a DEV-001 comment, names every relation by schema and never names the actor, a staff note or a message",
    () => {
      const [definer, config, volatility, language, args, result, comment] =
        sql(
          `select p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.provolatile::text || '|' || l.lanname || '|' || pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || coalesce(obj_description(p.oid, 'pg_proc'), '') from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.${FUNCTION}'::regprocedure;`,
        ).split("|");
      assert.equal(definer, "true");
      assert.equal(config, "search_path=pg_catalog, pg_temp");
      assert.equal(volatility, "s");
      assert.equal(language, "sql");
      assert.equal(args, "");
      assert.equal(result, RESULT);
      assert.match(comment, /^DEV-001 /);
      assert.equal(executors(FUNCTION), "authenticated");
      assert.equal(
        sql(
          `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${FUNCTION}'::regprocedure and a.grantee = 0)::text;`,
        ),
        "false",
      );
      const definition = sql(
        `select pg_get_functiondef('public.${FUNCTION}'::regprocedure);`,
      );
      for (const relation of definition.matchAll(
        /\b(?:from|join)\s+([a-z_."]+)/gi,
      )) {
        if (relation[1] === "me") {
          continue;
        }
        assert.match(relation[1], /^public\./, relation[1]);
      }
      assert.doesNotMatch(
        definition,
        /actor_user_id|actor_type|staff_note|message_to_applicant|reason_code/,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// AUTH and DATA: who is answered, and what
// ---------------------------------------------------------------------------

const READ_SQL =
  "select row_to_json(x)::text from public.attorney_application_history() x;";
const historyOf = (account, options = {}) =>
  rowsJson(account, READ_SQL, options);
const submit = (who) =>
  asAttorney(who, "select public.attorney_submit_application();");
const stage = (staff, who, intent, message, note) =>
  asStaff(
    staff,
    `select public.staff_change_profile_stage(${lit(who.profile)}, ${lit(intent)}, ${message === null ? "null" : lit(message)}, ${note === null ? "null" : lit(note)});`,
  );
const lifecycle = (staff, who, intent, note) =>
  asStaff(
    staff,
    `select public.staff_change_attorney_lifecycle(${lit(who.profile)}, ${lit(intent)}, ${lit(note)});`,
  );
const MESSAGE = "Synthetic message to the applicant SYN-MSG-7731";
const NOTE = "Synthetic staff note SYN-NOTE-4482";
const kindsOf = (rows) =>
  rows.map((row) => `${row.event_kind}:${row.stage_before}>${row.stage_after}`);
const WRITES =
  "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.attorney_profiles) || '|' || (select count(*) from public.notifications);";

async function behaviourChecks() {
  await check(
    "DATA-1 the attorney's own application steps, made through the real commands (submitted, more information requested, submitted again, approved), are answered newest first with exactly their occurrence instants, kinds and the stage before and after each, as the audit events recorded them, and exactly the four columns: never the staff member, the staff note or the message; a step another attorney took is not answered; it writes nothing",
    () => {
      const applicant = attorney({
        name: "Applicant Synthetic",
        jurisdictions: [world.J.S],
        profileState: "applicant",
      });
      const other = attorney({
        name: "Other Synthetic",
        jurisdictions: [world.J.S],
        profileState: "applicant",
      });
      assert.equal(submit(applicant), "applied");
      assert.equal(
        stage(world.verifier, applicant, "request_information", MESSAGE, null),
        "applied",
      );
      assert.equal(submit(applicant), "applied");
      assert.equal(
        stage(world.verifier, applicant, "approve", null, NOTE),
        "applied",
      );
      assert.equal(submit(other), "applied");
      world.applicant = applicant;
      world.other = other;
      const before = sql(WRITES);
      const rows = historyOf(applicant);
      assert.equal(sql(WRITES), before);
      for (const row of rows) {
        assert.equal(keysOf(row), KEYS.join(","));
      }
      assert.deepEqual(kindsOf(rows), [
        "stage_changed:under_review>approved",
        "submitted:applicant>under_review",
        "information_requested:under_review>applicant",
        "submitted:applicant>under_review",
      ]);
      // The instants are the audit events' own, newest first.
      const recorded = sql(
        `select string_agg(to_json(occurred_at)#>>'{}', ',' order by occurred_at desc, id desc) from public.audit_events where resource_type = 'attorney_profile' and resource_id = '${applicant.profile}' and action_code in ('attorney_application_submitted', 'attorney_information_requested', 'attorney_profile_state_changed');`,
      ).split(",");
      assert.deepEqual(
        rows.map((row) => Date.parse(row.occurred_at)),
        recorded.map((at) => Date.parse(at)),
      );
      const text = JSON.stringify(rows);
      for (const secret of [
        MESSAGE,
        NOTE,
        world.verifier.user,
        world.verifier.auth,
        applicant.user,
        other.profile,
      ]) {
        assert.ok(!text.includes(secret), secret);
      }
      assert.deepEqual(kindsOf(historyOf(other)), [
        "submitted:applicant>under_review",
      ]);
      return { steps: rows.length };
    },
  );

  await check(
    "DATA-2 a suspension and a reinstatement are steps of their own (approved>suspended, suspended>approved); while suspended the attorney is answered nothing, and once reinstated the whole history again",
    () => {
      const { applicant } = world;
      assert.equal(
        stage(world.verifier, applicant, "suspend", null, NOTE),
        "applied",
      );
      assert.deepEqual(historyOf(applicant), []);
      assert.equal(
        lifecycle(world.verifier, applicant, "reinstate", NOTE),
        "applied",
      );
      const rows = historyOf(applicant);
      assert.deepEqual(kindsOf(rows).slice(0, 2), [
        "stage_changed:suspended>approved",
        "stage_changed:approved>suspended",
      ]);
      assert.equal(rows.length, 6);
    },
  );

  await check(
    "AUTH-1 only the attorney's own active User at aal2 with an applicant, under-review or approved profile is answered: the same attorney at aal1 or without claims, a removed profile, a client, staff (verification, operations, none) and a request without a subject get nothing; anon and service_role may not execute the read",
    () => {
      const { applicant, other } = world;
      assert.ok(historyOf(applicant).length > 0);
      assert.ok(historyOf(other).length > 0);
      for (const [account, options, label] of [
        [applicant, { aal: "aal1" }, "aal1"],
        [applicant, { aal: null }, "no claims"],
        [world.verifier, {}, "verification staff"],
        [world.ops, {}, "operations staff"],
        [world.plainStaff, {}, "no grant"],
        [newClient(), { aal: "aal1" }, "client"],
      ]) {
        assert.deepEqual(historyOf(account, options), [], label);
      }
      assert.equal(as("authenticated", null, READ_SQL, { aal: null }), "");
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, READ_SQL), "ERROR 42501", role);
      }
      // A removed profile is answered nothing.
      assert.equal(
        lifecycle(world.verifier, applicant, "remove", NOTE),
        "applied",
      );
      assert.deepEqual(historyOf(applicant), []);
    },
  );

  await check(
    "DATA-3 the bound: at most 51 steps, the newest first (the page shows 50 and says older ones exist); other audit events of the profile are never answered (the probe plants synthetic audit events as the owner for this bound only)",
    () => {
      const { other } = world;
      const rows = [];
      for (let n = 0; n < 60; n += 1) {
        rows.push(
          `('${other.user}', 'staff', 'attorney_profile_state_changed', 'attorney_profile', '${other.profile}', '{"profile_state": "under_review"}'::jsonb, '{"profile_state": "under_review"}'::jsonb, now() - interval '${n + 1} minutes')`,
        );
      }
      planted(
        `insert into public.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, before_snapshot, after_snapshot, occurred_at) values ${rows.join(",\n")};
         insert into public.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, before_snapshot, after_snapshot, occurred_at) values ('${other.user}', 'attorney', 'attorney_profile_details_revised', 'attorney_profile', '${other.profile}', null, null, now());`,
      );
      const answered = historyOf(other);
      assert.equal(answered.length, 51);
      const instants = answered.map((row) => Date.parse(row.occurred_at));
      assert.deepEqual(
        instants,
        [...instants].sort((a, b) => b - a),
      );
      assert.equal(answered[0].event_kind, "submitted");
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
    await behaviourChecks();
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
