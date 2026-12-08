// DEV-001 disposable PostgreSQL proof: the Talk Now (instant) response window
// runs from the moment the Request reaches the attorney (migration
// 20261202010000_dev_001_talk_now_response_window: payment_advance_request and
// consultation_request_integrity replaced forward only). Explicitly invoked
// only:
//
//   node apps/web/tests/dev-001-talk-now-window-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54397). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the
// hosted platform's default privileges, and a no-op public.rls_auto_enable()
// are synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before this migration, and an inventory one migrated exactly
// through it, so the catalog the migration leaves can be compared with the
// catalog before it without any later migration's own objects. The migration
// is pinned by SHA-256.
//
// Configuration: every policy version (eligibility, scheduling, bookability,
// referral, fee, payment, payment_flow, engagement, cancellation, refund) is
// development configuration created by the owner role inside this disposable
// cluster with short synthetic response windows; the values, the XTS test
// currency code, the synthetic_* modality code, the SYN_* Regulatory Mode and
// every account, Request, payment and provider reference are synthetic test
// data, never product values.
//
// The provider is simulated exactly as the MVP-001 S7 proof does: the probes
// play the worker (they claim the payment's checkout job, read
// payment_job_context and record its result through payment_record_operation
// as service_role) and the webhook route (they record the authorization event
// through payment_record_provider_event as service_role). Request sessions
// are modelled as PostgREST sets them from a verified JWT (clients at aal1).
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
const PORT = 54397;
const DB = "rosuno_dev001_talk_now_proof";
const BASE_DB = "rosuno_dev001_talk_now_proof_base";
const INVENTORY_DB = "rosuno_dev001_talk_now_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261201020000_dev_001_session_renewal_observation.sql";
const OWN_MIGRATION = "20261202010000_dev_001_talk_now_response_window.sql";
const OWN_SHA256 =
  "ea669196a4da0f354eed5b96042635e69bc9cb53bcc41aa3c3b4af8b2068644c";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const ADVANCE = "payment_advance_request(payment_transactions)";
const GUARD = "consultation_request_integrity()";

const report = {
  proof:
    "DEV-001 Talk Now response window from the attorney's reach, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-talk-now-db-proof-"),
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
    "the Talk Now window migration directly follows the session renewal migration",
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
  assert.equal(row.sequence, 82);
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
    process.stderr.write(`[dev-001-talk-now-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-talk-now-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration and accounts (test data only; the S7 proof's
// fixtures)
// ---------------------------------------------------------------------------

const world = { ordinals: new Map(), slot: 0, events: 0 };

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

const SCHEDULING = (instantWindow) => ({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: instantWindow,
  scheduled_request_response_window_seconds: 3600,
});

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

const FEE = (validity) => ({
  currency_code: "XTS",
  quote_validity_seconds: validity,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

const BEFORE = "before_attorney_decision";

// The synthetic jurisdictions: the instant response window and the quote
// validity of each (seconds).
const JURISDICTIONS = Object.freeze({
  A: { code: "SYN_TN_A", window: 6, validity: 900 }, // restart and expiry
  Q: { code: "SYN_TN_Q", window: 60, validity: 61 }, // bounded by the quote
  E: { code: "SYN_TN_E", window: 61, validity: 60 }, // the quote ends first
  L: { code: "SYN_TN_L", window: 3, validity: 900 }, // paid too late
  M: { code: "SYN_TN_M", window: 60, validity: 900 }, // guard and scheduled
});

function seed() {
  world.staff = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  world.mode = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${world.mode}', 'SYN_TN_MARKETPLACE', 'Synthetic marketplace', 'synthetic');`,
  );
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, {
    permitted_durations_minutes: [30, 60],
    permitted_modalities: ["synthetic_video"],
  });
  world.J = {};
  for (const [key, spec] of Object.entries(JURISDICTIONS)) {
    const id = newJurisdiction(spec.code);
    world.J[key] = id;
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, SCHEDULING(spec.window));
    policy("referral", id, { outcome_codes: ["synthetic_closed"] });
    policy("fee", id, FEE(spec.validity));
    sql(
      `insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${id}', '${world.mode}', now() - interval '1 day', 'synthetic');`,
    );
    policy(
      "payment_flow",
      id,
      {
        instant: { authorization: BEFORE, capture: "at_attorney_acceptance" },
        scheduled: { authorization: BEFORE, capture: "at_attorney_acceptance" },
      },
      world.mode,
    );
    for (const type of ["payment", "engagement", "cancellation", "refund"]) {
      policy(type, id, {}, world.mode);
    }
  }
  world.ann = attorney("Ann Synthetic", Object.values(world.J));
}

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

function attorney(name, jurisdictions) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licenceNumber += 1;
    const licence = uid();
    const evidence = uid();
    sql(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-TN-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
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

function ownerReferral({ client, jurisdiction, requestPath, lawyer: who }) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (world.ordinals.get(client.intake) ?? 0) + 1;
  world.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  const lawyer = who ?? world.ann;
  sql(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer.profile}', '${jurisdiction}', ${ordinal}, 'client_selected');
     ${bookingMatterSql(client.intake, lawyer.profile, jurisdiction)}
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer.profile}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer.profile}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer.profile}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer.profile}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

const DAY_MS = 86400000;
function nextSlot() {
  const n = world.slot;
  world.slot += 1;
  const midnight = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  return new Date(midnight + 2 * DAY_MS + n * 60 * 60000).toISOString();
}

const asClient = (client, statement) =>
  as("authenticated", client.auth, statement);

// A real Request created through request_create by a new client. DEV-001
// release 6 staging fixes (CORRECTIONS-SPEC item 21: one Talk Now at a time per
// attorney): each Talk Now goes to an attorney of its own, listed in every
// jurisdiction as Ann is; a scheduled Request still goes to Ann.
function newRequest(key, requestPath = "instant") {
  const client = newClient();
  const jurisdiction = world.J[key];
  world.talkNowLawyers = (world.talkNowLawyers ?? 0) + 1;
  const lawyer =
    requestPath === "instant"
      ? attorney(
          `Talk Now Synthetic ${world.talkNowLawyers}`,
          Object.values(world.J),
        )
      : world.ann;
  const referral = ownerReferral({ client, jurisdiction, requestPath, lawyer });
  const slot = requestPath === "scheduled" ? nextSlot() : null;
  const line = asClient(
    client,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
  );
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return { client, referral, request, requestPath, key };
}

const requestOf = (id) =>
  JSON.parse(
    sql(
      `select row_to_json(r)::text from public.consultation_requests r where id = '${id}';`,
    ),
  );

const paymentOf = (id) =>
  JSON.parse(
    sql(
      `select row_to_json(p)::text from public.payment_transactions p where id = '${id}';`,
    ),
  );

const totalOf = (request) =>
  Number(
    sql(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${request}';`,
    ),
  );

const quoteOf = (request) =>
  sql(
    `select to_json(quote_valid_until)::text from public.fee_calculations where consultation_request_id = '${request}';`,
  ).replaceAll('"', "");

function openJob(type, subjectId) {
  return (
    sql(
      `select id from public.operational_jobs where job_type = ${lit(type)} and subject_type = 'payment_transaction' and subject_id = '${subjectId}' and state in ('pending', 'running', 'escalated');`,
    ) || null
  );
}

// The probe plays the worker for the payment's checkout job.
function openCheckout(payment) {
  const job = openJob("payment.checkout", payment);
  assert.ok(job, `an open checkout job for ${payment}`);
  sql(
    `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'talk-now-proof', attempt_count = attempt_count + 1, available_at = now() + interval '60 seconds' where id = '${job}';`,
  );
  const checkout = `cs_test_syn${uid().replaceAll("-", "").slice(0, 20)}`;
  assert.equal(
    as(
      "service_role",
      null,
      `select public.payment_record_operation('${job}', ${lit({ kind: "checkout_open", checkout_reference: checkout })}::jsonb);`,
    ),
    "applied",
  );
  assert.equal(
    as(
      "service_role",
      null,
      `select public.job_complete('${job}', 'talk-now-proof');`,
    ),
    "completed",
  );
  return checkout;
}

// The client's authorization and the checkout job: a payment pending its
// authorization on the provider's hosted page.
function pendingPayment(scenario) {
  const line = asClient(
    scenario.client,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(scenario.request)});`,
  );
  const [outcome, payment] = line.split("|");
  assert.equal(outcome, "created", line);
  openCheckout(payment);
  return payment;
}

// The probe plays the webhook route: the provider's authorization event.
function confirmAuthorization(scenario, payment) {
  world.events += 1;
  const id = `evt_synthetic_tn_${world.events}_${uid().slice(0, 8)}`;
  const observation = {
    kind: "authorization_confirmed",
    payment_transaction_id: payment,
    payment_reference: `pi_syn${uid().replaceAll("-", "").slice(0, 20)}`,
    amount_minor: totalOf(scenario.request),
    currency_code: "XTS",
  };
  const line = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(id)}, 'payment_intent.amount_capturable_updated', now(), ${lit(`sha256:${sha256(id)}`)}, ${lit(observation)}::jsonb);`,
  );
  const [outcome, processing] = line.split("|");
  assert.equal(outcome, "recorded", line);
  return processing;
}

const authorizedAuditOf = (request) =>
  JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('before', before_snapshot, 'after', after_snapshot) order by occurred_at), '[]'::json)::text from public.audit_events where resource_id = '${request}' and action_code = 'consultation_request.payment_authorized';`,
    ),
  );

const windowOf = (key) => JURISDICTIONS[key].window * 1000;

// ---------------------------------------------------------------------------
// MIG: the migration, the catalog it leaves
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
  // Every function's identity, attributes and privileges (the body and the
  // comment are compared separately).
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

async function migrationChecks() {
  await check(
    "MIG-1 the Talk Now window migration directly follows the session renewal migration, its bytes are the pinned bytes, it is registered as sequence 82 (depends on the session renewal migration, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly one create or replace of payment_advance_request and of consultation_request_integrity with their unchanged signatures, results, languages, volatilities, security modes and search_paths, and the two functions' comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 2);
      const outside = text
        .replace(body, "as <body>;")
        .replace(/'(?:[^']|'')*'/g, "<text>")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      assert.deepEqual(outside, [
        "create or replace function public.payment_advance_request(p_payment public.payment_transactions) returns boolean language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as <body>",
        "create or replace function public.consultation_request_integrity() returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as <body>",
        "comment on function public.payment_advance_request(public.payment_transactions) is <text>",
        "comment on function public.consultation_request_integrity() is <text>",
      ]);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only in the bodies and comments of payment_advance_request and consultation_request_integrity: no relation, column, constraint, index, trigger, policy, type, view, capability code or table grant changes, every function keeps its identity, result, volatility, security mode, configuration, owner and privileges, and no other function body or comment changes; both stay executable by no API role",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "function_bodies" || name === "function_comments") {
          assert.deepEqual(namesOf(delta.added), [ADVANCE, GUARD].sort(), name);
          assert.deepEqual(namesOf(delta.removed), namesOf(delta.added), name);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      for (const fn of [GUARD, ADVANCE]) {
        assert.equal(
          sql(
            `select coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn.replace("(payment_transactions)", "(public.payment_transactions)")}'::regprocedure;`,
          ),
          "postgres=X/postgres",
          fn,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// TN: the restart, its bounds and the unchanged expiry
// ---------------------------------------------------------------------------

async function restartChecks() {
  await check(
    "TN-1 an instant Request reaches the attorney when its payment authorization is confirmed, and its response deadline restarts then: the confirmation instant plus the policy's instant window (later than the creation deadline, never more than the window after the payment's recorded authorization), the client read and the attorney's decide-by instant answer the new deadline, and the move's audit event records the deadline before and after",
    async () => {
      const s = newRequest("A");
      const created = requestOf(s.request);
      assert.equal(created.state, "created");
      assert.equal(
        ms(created.response_deadline_at) - ms(created.created_at) >=
          windowOf("A"),
        true,
      );
      const payment = pendingPayment(s);
      // The client spends two seconds on the provider's hosted page.
      await delay(2000);
      assert.equal(confirmAuthorization(s, payment), "applied");
      const after = requestOf(s.request);
      const paid = paymentOf(payment);
      assert.equal(paid.state, "authorized");
      assert.equal(after.state, "awaiting_attorney");
      const authorizedAt = ms(paid.authorized_at);
      const deadline = ms(after.response_deadline_at);
      assert.ok(deadline > ms(created.response_deadline_at), "later");
      assert.ok(deadline - authorizedAt >= windowOf("A"), "a full window");
      assert.ok(deadline - authorizedAt < windowOf("A") + 1000, "not beyond");
      assert.equal(
        ms(
          asClient(
            s.client,
            `select to_json(response_deadline_at)::text from public.client_request('${s.request}');`,
          ).replaceAll('"', ""),
        ),
        deadline,
      );
      assert.equal(
        ms(
          sql(
            `select to_json(public.decision_deadline('${s.request}'))::text;`,
          ).replaceAll('"', ""),
        ),
        deadline,
      );
      const audit = authorizedAuditOf(s.request);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].before.state, "created");
      assert.equal(audit[0].after.state, "awaiting_attorney");
      assert.equal(audit[0].after.payment_transaction_id, payment);
      assert.equal(
        ms(audit[0].before.response_deadline_at),
        ms(created.response_deadline_at),
      );
      assert.equal(ms(audit[0].after.response_deadline_at), deadline);
      world.restarted = { ...s, payment, created, deadline };
      return {
        creation_window_ms:
          ms(created.response_deadline_at) - ms(created.created_at),
        from_authorization_ms: deadline - authorizedAt,
      };
    },
  );
  await check(
    "TN-2 expiry stays consistent with the existing reads and sweep: after the creation deadline has passed but before the restarted one, the Request is not due and the request expiry sweep leaves it awaiting the attorney; once the restarted deadline passes it is due and the sweep expires it",
    async () => {
      const r = world.restarted;
      const wait = ms(r.created.response_deadline_at) + 300 - Date.now();
      if (wait > 0) {
        await delay(wait);
      }
      assert.ok(Date.now() < r.deadline - 300, "still inside the new window");
      assert.equal(
        sql(`select public.request_expired_due('${r.request}')::text;`),
        "false",
      );
      sql("select public.request_expiry_sweep();");
      assert.equal(requestOf(r.request).state, "awaiting_attorney");
      await delay(r.deadline + 400 - Date.now());
      assert.equal(
        sql(`select public.request_expired_due('${r.request}')::text;`),
        "true",
      );
      sql("select public.request_expiry_sweep();");
      const expired = requestOf(r.request);
      assert.equal(expired.state, "expired");
      assert.equal(ms(expired.response_deadline_at), r.deadline);
    },
  );
  await check(
    "TN-3 the restarted deadline is bounded by the quote validity: a quote that ends before the confirmation instant plus the window makes the quote's end the deadline",
    async () => {
      const s = newRequest("Q");
      const created = requestOf(s.request);
      const payment = pendingPayment(s);
      await delay(2000);
      assert.equal(confirmAuthorization(s, payment), "applied");
      const after = requestOf(s.request);
      assert.equal(after.state, "awaiting_attorney");
      assert.ok(
        ms(after.response_deadline_at) > ms(created.response_deadline_at),
      );
      assert.equal(ms(after.response_deadline_at), ms(quoteOf(s.request)));
    },
  );
  await check(
    "TN-4 the deadline never moves earlier: when the quote validity ends before the creation deadline, the confirmation keeps the stored deadline (the quote still ends the Request first)",
    async () => {
      const s = newRequest("E");
      const created = requestOf(s.request);
      assert.ok(ms(quoteOf(s.request)) <= ms(created.response_deadline_at));
      const payment = pendingPayment(s);
      await delay(1200);
      assert.equal(confirmAuthorization(s, payment), "applied");
      const after = requestOf(s.request);
      assert.equal(after.state, "awaiting_attorney");
      assert.equal(after.response_deadline_at, created.response_deadline_at);
      const audit = authorizedAuditOf(s.request);
      assert.equal(
        audit[0].after.response_deadline_at,
        audit[0].before.response_deadline_at,
      );
    },
  );
  await check(
    "TN-5 a payment completed after the creation deadline is never confirmed onto a live Request: the Request is expired first (the observation's lock order) with its deadline unchanged, it never reaches the attorney and no move is audited",
    async () => {
      const s = newRequest("L");
      const created = requestOf(s.request);
      const payment = pendingPayment(s);
      await delay(ms(created.response_deadline_at) + 500 - Date.now());
      confirmAuthorization(s, payment);
      const after = requestOf(s.request);
      assert.equal(after.state, "expired");
      assert.equal(after.response_deadline_at, created.response_deadline_at);
      assert.deepEqual(authorizedAuditOf(s.request), []);
      assert.notEqual(paymentOf(payment).state, "authorized");
    },
  );
  await check(
    "TN-6 the scheduled path is unchanged: a scheduled Request reaches the attorney on its confirmed authorization with its creation deadline, and the audit event records the same deadline before and after",
    async () => {
      const s = newRequest("M", "scheduled");
      const created = requestOf(s.request);
      assert.equal(created.state, "slot_held");
      const payment = pendingPayment(s);
      await delay(1200);
      assert.equal(confirmAuthorization(s, payment), "applied");
      const after = requestOf(s.request);
      assert.equal(after.state, "awaiting_attorney");
      assert.equal(after.response_deadline_at, created.response_deadline_at);
      const audit = authorizedAuditOf(s.request);
      assert.equal(audit[0].before.state, "slot_held");
      assert.equal(
        audit[0].after.response_deadline_at,
        audit[0].before.response_deadline_at,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// GUARD: the integrity trigger admits exactly the one restart
// ---------------------------------------------------------------------------

const FIXED = "a consultation request response deadline is fixed once set";

// The owner plants the payment's confirmed authorization (as the payment
// engine records it) inside the probe's own transaction.
const plantAuthorized = (scenario, payment) =>
  `update public.payment_transactions set state = 'authorized', authorized_at = clock_timestamp(), amount_authorized_minor = ${totalOf(scenario.request)} where id = '${payment}';`;

async function guardChecks() {
  await check(
    "GUARD-1 a stored deadline still never moves outside the restart: not while created, not while payment_authorized without the move, not while awaiting the attorney, not on the scheduled path (even with an authorized payment), and not in the move without an authorized payment",
    async () => {
      const created = newRequest("M");
      for (const script of [
        `update public.consultation_requests set response_deadline_at = response_deadline_at + interval '1 second' where id = '${created.request}';`,
        `update public.consultation_requests set state = 'payment_authorized' where id = '${created.request}';
         update public.consultation_requests set response_deadline_at = response_deadline_at + interval '1 second' where id = '${created.request}';`,
        `update public.consultation_requests set state = 'payment_authorized' where id = '${created.request}';
         update public.consultation_requests set state = 'awaiting_attorney', response_deadline_at = response_deadline_at + interval '1 second' where id = '${created.request}';`,
      ]) {
        assert.deepEqual(refused(script), {
          sqlstate: "55000",
          message: FIXED,
        });
      }
      const scheduled = newRequest("M", "scheduled");
      const payment = pendingPayment(scheduled);
      assert.deepEqual(
        refused(
          `${plantAuthorized(scheduled, payment)}
           update public.consultation_requests set state = 'awaiting_attorney', response_deadline_at = response_deadline_at + interval '1 second' where id = '${scheduled.request}';`,
        ),
        { sqlstate: "55000", message: FIXED },
      );
      const s = newRequest("M");
      const awaiting = pendingPayment(s);
      await delay(1100);
      assert.equal(confirmAuthorization(s, awaiting), "applied");
      assert.equal(requestOf(s.request).state, "awaiting_attorney");
      assert.deepEqual(
        refused(
          `update public.consultation_requests set response_deadline_at = response_deadline_at + interval '1 second' where id = '${s.request}';`,
        ),
        { sqlstate: "55000", message: FIXED },
      );
    },
  );
  await check(
    "GUARD-2 in the move itself, with an authorized payment, the deadline may only move later and to at most now plus the policy's instant window: beyond the window and earlier are refused, inside the window is accepted",
    async () => {
      const s = newRequest("M");
      const payment = pendingPayment(s);
      await delay(1100);
      const move = (deadline) =>
        `${plantAuthorized(s, payment)}
         update public.consultation_requests set state = 'payment_authorized' where id = '${s.request}';
         update public.consultation_requests set state = 'awaiting_attorney', response_deadline_at = ${deadline} where id = '${s.request}';`;
      assert.deepEqual(
        refused(
          move("clock_timestamp() + interval '60 seconds 500 milliseconds'"),
        ),
        { sqlstate: "55000", message: FIXED },
      );
      assert.deepEqual(
        refused(move("response_deadline_at - interval '1 second'")),
        { sqlstate: "55000", message: FIXED },
      );
      acceptedThenRolledBack(
        move("clock_timestamp() + interval '59 seconds 500 milliseconds'"),
      );
      // Nothing was kept.
      assert.equal(requestOf(s.request).state, "created");
      assert.equal(paymentOf(payment).state, "pending_authorization");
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
    seed();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await migrationChecks();
    await restartChecks();
    await guardChecks();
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
