// DEV-001 disposable PostgreSQL proof: the staff consultation lists
// (staff_consultations and staff_open_requests; pass 11, PASS3 S-CONS-1 and
// S-CONS-2: the Closed tab and the Requests awaiting the attorney's response
// on the staff Bookings & consultations page). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-staff-consultation-lists-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54421). The roles anon,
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
// DEV_001_STAFF_CONSULTATION_LISTS_REPOSITORY_ROOT to a directory whose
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
// test data, never a product value. Every Request and Consultation is made
// through the real paths; nothing is planted.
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
const PORT = 54421;
const DB = "rosuno_dev001_consultation_lists_proof";
const BASE_DB = "rosuno_dev001_consultation_lists_proof_base";
const INVENTORY_DB = "rosuno_dev001_consultation_lists_proof_inventory";
const PREPARATION_VARIABLE = "DEV_001_STAFF_CONSULTATION_LISTS_REPOSITORY_ROOT";
const PREPARATION = process.env[PREPARATION_VARIABLE];
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261208010000_dev_001_staff_consultation_payment.sql";
const OWN_MIGRATION = "20261208020000_dev_001_staff_consultation_lists.sql";
const OWN_SHA256 =
  "d8f3284de892253481509115a110d09bb748cde72b153e15cb07555f92364a1c";
const OWN_SEQUENCE = 99;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-consultation-lists-proof";
const TMP_PREFIX = "rosuno-dev-001-consultation-lists-db-proof-";

// The two reads, their identity arguments and result columns.
const LIST = "staff_consultations(text,integer)";
const OPEN = "staff_open_requests(integer)";
const FUNCTIONS = Object.freeze([LIST, OPEN]);
const LIST_ARGS = "p_state text, p_offset integer";
const OPEN_ARGS = "p_offset integer";
const LIST_RESULT =
  "TABLE(consultation_id uuid, jurisdiction_id uuid, state text, outcome_code text, request_path text, duration_minutes integer, booking_starts_at timestamp with time zone, booking_ends_at timestamp with time zone, started_at timestamp with time zone, ended_at timestamp with time zone, attorney_joined boolean, client_joined boolean, both_present boolean, payment_state text)";
const OPEN_RESULT =
  "TABLE(request_id uuid, referral_id uuid, jurisdiction_id uuid, request_path text, requested_modality text, duration_minutes integer, slot_start_at timestamp with time zone, slot_end_at timestamp with time zone, created_at timestamp with time zone, response_deadline_at timestamp with time zone, decide_by timestamp with time zone, expired_due boolean)";
const LIST_KEYS = Object.freeze([
  "attorney_joined",
  "booking_ends_at",
  "booking_starts_at",
  "both_present",
  "client_joined",
  "consultation_id",
  "duration_minutes",
  "ended_at",
  "jurisdiction_id",
  "outcome_code",
  "payment_state",
  "request_path",
  "started_at",
  "state",
]);
const OPEN_KEYS = Object.freeze([
  "created_at",
  "decide_by",
  "duration_minutes",
  "expired_due",
  "jurisdiction_id",
  "referral_id",
  "request_id",
  "request_path",
  "requested_modality",
  "response_deadline_at",
  "slot_end_at",
  "slot_start_at",
]);
const READ_NAMES = Object.freeze([
  "staff_consultations",
  "staff_open_requests",
]);

const report = {
  proof: "DEV-001 staff consultation lists disposable local PostgreSQL proof",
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
  world.ops = staffWith(["manage_consultation_operations", null]);
  world.opsA = staffWith(["manage_consultation_operations", world.J.A]);
  world.referral = staffWith(["view_referral_operations", null]);
  world.referralD = staffWith(["view_referral_operations", world.J.D]);
  world.finance = staffWith(["manage_financial_operations", null]);
  world.compliance = staffWith(["manage_compliance_reviews", null]);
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

// The migration's statements outside its two function bodies and its two
// comment literals, comments and blank lines removed, each folded onto one
// line; and the comment literals.
function statementsOf(text) {
  const body = /as \$function\$[\s\S]*?\$function\$;/g;
  const comment = / is\n  '((?:[^']|'')*)';/g;
  assert.equal(text.match(body)?.length, 2, "exactly two function bodies");
  assert.equal(text.match(comment)?.length, 2, "exactly two comment literals");
  const literals = [...text.matchAll(comment)].map((m) => m[1]);
  return {
    literals,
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
    "MIG-1 the staff consultation lists migration directly follows the staff consultation payment migration, its bytes are the pinned bytes, it is registered as sequence 99 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside its function bodies it holds exactly the creation of the two functions, their revocation from public, anon, authenticated and service_role, their grant to authenticated and their comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const { literals, statements } = statementsOf(
        fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8"),
      );
      assert.deepEqual(statements, [
        "create function public.staff_consultations(p_state text, p_offset integer) returns table ( consultation_id uuid, jurisdiction_id uuid, state text, outcome_code text, request_path text, duration_minutes integer, booking_starts_at timestamptz, booking_ends_at timestamptz, started_at timestamptz, ended_at timestamptz, attorney_joined boolean, client_joined boolean, both_present boolean, payment_state text ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "create function public.staff_open_requests(p_offset integer) returns table ( request_id uuid, referral_id uuid, jurisdiction_id uuid, request_path text, requested_modality text, duration_minutes integer, slot_start_at timestamptz, slot_end_at timestamptz, created_at timestamptz, response_deadline_at timestamptz, decide_by timestamptz, expired_due boolean ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "revoke all on function public.staff_consultations(text, integer) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_consultations(text, integer) to authenticated",
        "revoke all on function public.staff_open_requests(integer) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_open_requests(integer) to authenticated",
        "comment on function public.staff_consultations(text, integer) is <comment>",
        "comment on function public.staff_open_requests(integer) is <comment>",
      ]);
      for (const literal of literals) {
        assert.match(
          literal,
          /^DEV-001 staff consultation lists \(pass 11\): /,
        );
      }
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the migration adds exactly the two functions and changes nothing else: every catalog listing (relations, columns with defaults, constraints, indexes, triggers, row policies, types, policy types, capability codes, table grants, default privileges, and every existing function's definition, privileges and comment) equals the catalog before it",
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
      assert.deepEqual(added, [LIST, OPEN]);
      return { added };
    },
  );

  await check(
    "MIG-3 each read is language sql, stable, security definer with search_path exactly pg_catalog, pg_temp, takes exactly its arguments (no actor), has exactly its result columns, is executable by authenticated only (not anon, service_role or public), carries a DEV-001 comment, and names every relation by schema",
    () => {
      for (const [fn, expectedArgs, expectedResult] of [
        [LIST, LIST_ARGS, LIST_RESULT],
        [OPEN, OPEN_ARGS, OPEN_RESULT],
      ]) {
        const [definer, config, volatility, language, args, result, comment] =
          sql(
            `select p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.provolatile::text || '|' || l.lanname || '|' || pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || coalesce(obj_description(p.oid, 'pg_proc'), '') from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.${fn}'::regprocedure;`,
          ).split("|");
        assert.equal(definer, "true", fn);
        assert.equal(config, "search_path=pg_catalog, pg_temp", fn);
        assert.equal(volatility, "s", fn);
        assert.equal(language, "sql", fn);
        assert.equal(args, expectedArgs, fn);
        assert.equal(result, expectedResult, fn);
        assert.match(comment, /^DEV-001 /, fn);
        assert.equal(executors(fn), "authenticated", fn);
        assert.equal(
          sql(
            `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${fn}'::regprocedure and a.grantee = 0)::text;`,
          ),
          "false",
          fn,
        );
        const definition = sql(
          `select pg_get_functiondef('public.${fn}'::regprocedure);`,
        );
        for (const relation of definition.matchAll(
          /\b(?:from|join)\s+([a-z_."]+)/gi,
        )) {
          if (relation[1] === "page" || relation[1] === "lateral") {
            continue;
          }
          assert.match(relation[1], /^public\./, `${fn}: ${relation[1]}`);
        }
        assert.doesNotMatch(definition, /auth\.uid\(\)|current_user/, fn);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// AUTH and DATA: who is answered, and what
// ---------------------------------------------------------------------------

const LIST_SQL = (state, offset = 0) =>
  `select row_to_json(x)::text from public.staff_consultations(${state === null ? "null::text" : lit(state)}, ${offset === null ? "null::integer" : offset}) x;`;
const OPEN_SQL = (offset = 0) =>
  `select row_to_json(x)::text from public.staff_open_requests(${offset === null ? "null::integer" : offset}) x;`;
const listFor = (account, state, options = {}, offset = 0) =>
  rowsJson(account, LIST_SQL(state, offset), options);
const openFor = (account, options = {}, offset = 0) =>
  rowsJson(account, OPEN_SQL(offset), options);
const idsOf = (rows, key) => rows.map((row) => row[key]);
const WRITES =
  "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.consultation_requests) || '|' || (select count(*) from public.consultations) || '|' || (select count(*) from public.payment_transactions) || '|' || (select count(*) from public.operational_jobs);";

async function behaviourChecks() {
  await check(
    "DATA-1 for operations staff at aal2 the Consultation list answers each state group exactly: a cancelled Consultation (client and attorney cancellations) is in 'closed' with its outcome, end and latest payment state, and in no other group; an accepted scheduled one is in 'upcoming', a started Talk Now one in 'live', and none in another group; every row equals what staff_consultation answers for the same Consultation (state, outcome, path, length, Booking times, start and end, attendance facts, payment state) and carries exactly the fourteen columns, none of them a participant's identity; closed is newest end first and upcoming earliest booked start first; it writes nothing",
    () => {
      const upcoming = [1, 2].map(() =>
        acceptedConsultation({
          key: "S",
          requestPath: "scheduled",
          who: world.ann,
        }),
      );
      const closed = [1, 2].map(() =>
        acceptedConsultation({
          key: "S",
          requestPath: "scheduled",
          who: world.ann,
        }),
      );
      // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 21: an
      // attorney holds one Talk Now at a time): another attorney's, so Ann
      // can still receive the Talk Now of DATA-2.
      const instant = acceptedConsultation({
        key: "A",
        requestPath: "instant",
        who: lawyer("Cora Synthetic", "A"),
      });
      // A Talk Now Consultation the attorney starts (live).
      const live = acceptedConsultation({
        key: "S",
        requestPath: "instant",
        who: world.boast,
      });
      const started = JSON.parse(
        asAttorney(
          world.boast,
          `select row_to_json(x)::text from public.consultation_start(${lit(live.consultation)}) x;`,
        ),
      );
      assert.equal(started.outcome, "started", JSON.stringify(started));
      // The first cancelled by its client, then the second by its attorney.
      assert.equal(clientCancel(closed[0]).outcome, "cancelled");
      const attorneyCancel = JSON.parse(
        asAttorney(
          world.ann,
          `select row_to_json(x)::text from public.consultation_cancel(${lit(closed[1].consultation)}) x;`,
        ),
      );
      assert.equal(attorneyCancel.outcome, "cancelled");
      world.list = { upcoming, closed, instant, live };
      const before = sql(WRITES);
      const groups = Object.fromEntries(
        ["upcoming", "live", "closed"].map((state) => [
          state,
          listFor(world.ops, state),
        ]),
      );
      for (const rows of Object.values(groups)) {
        for (const row of rows) {
          assert.equal(keysOf(row), LIST_KEYS.join(","));
        }
      }
      const ids = (state) => idsOf(groups[state], "consultation_id");
      for (const s of closed) {
        assert.ok(ids("closed").includes(s.consultation), "closed");
        assert.ok(!ids("upcoming").includes(s.consultation));
        assert.ok(!ids("live").includes(s.consultation));
      }
      assert.ok(ids("live").includes(live.consultation), "live");
      assert.ok(!ids("upcoming").includes(live.consultation));
      assert.ok(!ids("closed").includes(live.consultation));
      for (const s of [...upcoming, instant]) {
        assert.ok(ids("upcoming").includes(s.consultation), "upcoming");
        assert.ok(!ids("closed").includes(s.consultation));
        assert.ok(!ids("live").includes(s.consultation));
      }
      // Closed: newest end first; upcoming: earliest booked start first.
      const closedOrder = ids("closed").filter((id) =>
        closed.some((s) => s.consultation === id),
      );
      assert.deepEqual(closedOrder, [
        closed[1].consultation,
        closed[0].consultation,
      ]);
      const upcomingOrder = ids("upcoming").filter((id) =>
        upcoming.some((s) => s.consultation === id),
      );
      assert.deepEqual(upcomingOrder, [
        upcoming[0].consultation,
        upcoming[1].consultation,
      ]);
      const outcomes = Object.fromEntries(
        groups.closed.map((row) => [row.consultation_id, row.outcome_code]),
      );
      assert.equal(outcomes[closed[0].consultation], "client_cancelled");
      assert.equal(outcomes[closed[1].consultation], "attorney_cancelled");
      // Each row as staff_consultation answers it.
      for (const row of [
        ...groups.closed,
        ...groups.upcoming,
        ...groups.live,
      ]) {
        const [record] = rowsJson(
          world.ops,
          `select row_to_json(x)::text from public.staff_consultation(${lit(row.consultation_id)}::uuid) x;`,
        );
        for (const key of [
          "jurisdiction_id",
          "state",
          "outcome_code",
          "request_path",
          "duration_minutes",
          "booking_starts_at",
          "booking_ends_at",
          "started_at",
          "ended_at",
          "attorney_joined",
          "client_joined",
          "both_present",
          "payment_state",
        ]) {
          assert.deepEqual(
            row[key],
            record[key],
            `${row.consultation_id} ${key}`,
          );
        }
      }
      for (const row of groups.closed) {
        assert.ok(row.ended_at !== null && row.outcome_code !== null);
      }
      for (const row of groups.live) {
        assert.ok(row.started_at !== null && row.ended_at === null);
      }
      assert.equal(sql(WRITES), before);
      return {
        upcoming: groups.upcoming.length,
        live: groups.live.length,
        closed: groups.closed.length,
      };
    },
  );

  await check(
    "DATA-2 for referral operations staff at aal2 the open Request list answers exactly the Requests awaiting the attorney's decision, soonest decision deadline first, each with its Referral, jurisdiction, path, modality, duration, held slot, creation instant and response and decision deadlines equal to what the attorney's own queue (attorney_requests) answers, and exactly the twelve columns, none of them a participant's identity; a Request not yet offered to the attorney is not answered, and one is gone once accepted or declined; a Request past its response deadline that the sweep has not yet expired is answered with expired_due true; it writes nothing",
    async () => {
      const waiting = makeRequest({ key: "D", requestPath: "scheduled" });
      // A Talk Now Request reaches the attorney once its payment is
      // authorized (S: authorization before the decision); one in D is
      // still being created and has not reached the attorney.
      const instantWaiting = authorizedRequest({
        key: "S",
        requestPath: "instant",
        lawyer: world.ann,
      });
      // Another attorney's (CORRECTIONS-SPEC item 21: Ann already holds the
      // Talk Now above).
      const notYet = makeRequest({
        key: "D",
        requestPath: "instant",
        lawyer: lawyer("Dee Synthetic", "D"),
      });
      assert.equal(requestOf(notYet.request).state, "created");
      const declined = makeRequest({ key: "D", requestPath: "scheduled" });
      assert.equal(decline(world.ann, declined.request), "declined");
      const accepted = makeRequest({ key: "D", requestPath: "scheduled" });
      assert.equal(accept(world.ann, accepted.request).outcome, "accepted");
      const late = makeRequest({ key: "E", requestPath: "scheduled" });
      await untilPast(requestOf(late.request).response_deadline_at);
      world.open = { waiting, instantWaiting, late };
      const before = sql(WRITES);
      const rows = openFor(world.referral);
      for (const row of rows) {
        assert.equal(keysOf(row), OPEN_KEYS.join(","));
      }
      const ids = idsOf(rows, "request_id");
      for (const s of [waiting, instantWaiting, late]) {
        assert.ok(ids.includes(s.request), s.request);
      }
      for (const s of [declined, accepted, notYet]) {
        assert.ok(!ids.includes(s.request), s.request);
      }
      // Every answered Request is awaiting the attorney.
      for (const row of rows) {
        assert.equal(requestOf(row.request_id).state, "awaiting_attorney");
      }
      // The attorney's own queue answers the same facts.
      const queue = Object.fromEntries(
        rowsJson(
          world.ann,
          "select row_to_json(x)::text from public.attorney_requests() x;",
        ).map((row) => [row.request_id, row]),
      );
      for (const row of rows) {
        const own = queue[row.request_id];
        assert.ok(own, row.request_id);
        for (const key of [
          "request_path",
          "requested_modality",
          "duration_minutes",
          "slot_start_at",
          "slot_end_at",
          "created_at",
          "response_deadline_at",
          "decide_by",
          "expired_due",
        ]) {
          assert.deepEqual(row[key], own[key], `${row.request_id} ${key}`);
        }
        assert.equal(row.referral_id, requestOf(row.request_id).referral_id);
      }
      const byId = Object.fromEntries(rows.map((row) => [row.request_id, row]));
      assert.equal(byId[late.request].expired_due, true);
      assert.equal(byId[waiting.request].expired_due, false);
      assert.equal(byId[instantWaiting.request].slot_start_at, null);
      assert.notEqual(byId[waiting.request].slot_start_at, null);
      // Soonest decision deadline first (nulls last).
      const deadlines = rows.map((row) => row.decide_by);
      const sorted = [...deadlines].sort((a, b) =>
        a === null ? 1 : b === null ? -1 : Date.parse(a) - Date.parse(b),
      );
      assert.deepEqual(deadlines, sorted);
      assert.equal(sql(WRITES), before);
      return { open: rows.length };
    },
  );

  await check(
    "AUTH-1 the Consultation list answers only holders of manage_consultation_operations at aal2, and a jurisdiction-scoped holder only that jurisdiction's Consultations; the same holder at aal1 or without claims, referral operations, finance, compliance and plain staff, the participants and a request without a subject get nothing; anon and service_role may not execute it",
    () => {
      const { upcoming, closed, instant } = world.list;
      const scoped = [
        ...listFor(world.opsA, "upcoming"),
        ...listFor(world.opsA, "closed"),
      ];
      assert.ok(
        scoped.some((row) => row.consultation_id === instant.consultation),
      );
      for (const row of scoped) {
        assert.equal(row.jurisdiction_id, world.J.A);
      }
      for (const s of [...upcoming, ...closed]) {
        assert.ok(
          !scoped.some((row) => row.consultation_id === s.consultation),
        );
      }
      for (const [account, options, label] of [
        [world.ops, { aal: "aal1" }, "aal1"],
        [world.ops, { aal: null }, "no claims"],
        [world.referral, {}, "referral operations"],
        [world.finance, {}, "finance"],
        [world.compliance, {}, "compliance"],
        [world.plainStaff, {}, "no grant"],
        [closed[0].client, { aal: "aal1" }, "client"],
        [closed[0].client, {}, "client aal2"],
        [world.ann, {}, "attorney"],
      ]) {
        for (const state of ["upcoming", "live", "closed"]) {
          assert.deepEqual(
            listFor(account, state, options),
            [],
            `${label} ${state}`,
          );
        }
      }
      assert.equal(
        as("authenticated", null, LIST_SQL("closed"), { aal: null }),
        "",
      );
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, LIST_SQL("closed")), "ERROR 42501", role);
      }
    },
  );

  await check(
    "AUTH-2 the open Request list answers only holders of view_referral_operations at aal2, and a jurisdiction-scoped holder only that jurisdiction's Requests; the same holder at aal1 or without claims, consultation operations, finance, compliance and plain staff, the participants and a request without a subject get nothing; anon and service_role may not execute it",
    () => {
      const { waiting, late } = world.open;
      assert.ok(openFor(world.referral).length > 0);
      // Scoped to jurisdiction D: its waiting Requests, not E's.
      const scoped = openFor(world.referralD);
      assert.ok(scoped.some((row) => row.request_id === waiting.request));
      assert.ok(!scoped.some((row) => row.request_id === late.request));
      for (const row of scoped) {
        assert.equal(row.jurisdiction_id, world.J.D);
      }
      for (const [account, options, label] of [
        [world.referral, { aal: "aal1" }, "aal1"],
        [world.referral, { aal: null }, "no claims"],
        [world.ops, {}, "consultation operations"],
        [world.opsA, {}, "scoped consultation operations"],
        [world.finance, {}, "finance"],
        [world.compliance, {}, "compliance"],
        [world.plainStaff, {}, "no grant"],
        [waiting.client, { aal: "aal1" }, "client"],
        [world.ann, {}, "attorney"],
      ]) {
        assert.deepEqual(openFor(account, options), [], label);
      }
      assert.equal(as("authenticated", null, OPEN_SQL(), { aal: null }), "");
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, OPEN_SQL()), "ERROR 42501", role);
      }
    },
  );

  await check(
    "DATA-3 the bounds: an unknown or null state, and an offset that is null, negative or above 100000, answer nothing instead of an error; a page holds at most 26 rows and the offset pages the same order",
    () => {
      for (const state of ["other", "", "CLOSED", null]) {
        assert.deepEqual(listFor(world.ops, state), [], String(state));
      }
      for (const offset of [null, -1, 100001]) {
        assert.deepEqual(
          listFor(world.ops, "closed", {}, offset),
          [],
          String(offset),
        );
        assert.deepEqual(
          openFor(world.referral, {}, offset),
          [],
          String(offset),
        );
      }
      const all = listFor(world.ops, "upcoming");
      assert.ok(all.length <= 26);
      assert.deepEqual(listFor(world.ops, "upcoming", {}, 1), all.slice(1));
      const open = openFor(world.referral);
      assert.ok(open.length <= 26);
      assert.deepEqual(openFor(world.referral, {}, 1), open.slice(1));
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
