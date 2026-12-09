// DEV-001 disposable PostgreSQL proof: release 6, pass 17b (the owner's
// directive of 2026-12-01: the booking panel offers the reference
// calendar, date and available-time selection from real authorized data;
// decision register row 39: the exact selection stays consistent through
// the booking journey, never silently substituted; "distinguish public
// listing eligibility from actual consultation booking readiness"):
// migration 20261212010000_dev_001_public_booking_starts, the public
// booking start times (public_attorney_booking_starts), the first bookable
// start as the directory card's next opening (public_directory_card_details
// replaced forward; hosted E2E r119 D4), the starts beyond the Review's old
// bound of 20 that request creation accepts (hosted E2E r119 D1), and the
// directory card's published-review rating (public_directory_card_ratings).
//
// DEV-001 release 6, pass 17b2 (decision register row 39: if availability
// changes, notify and require a new selection; the migration corrected in
// place before it was published or applied anywhere): the bookable starts
// apply every refusal of request creation that does not depend on the client
// (checked here start by start against request_create itself, each call in a
// transaction rolled back): the Hold rule where the pre-slot interval exceeds
// the minimum notice (too_late), the pending Hold cap (cap_reached) and the
// jurisdiction's referral policy and scheduled response window
// (policy_unavailable); the directory's scheduled availability is a bookable
// start (discovery_presented_set_filtered replaced forward); and the card's
// facts carry the approved practice areas with the specializations held.
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54433). The roles anon,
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
// Every account, profile, licence, availability rule, blackout, offer,
// Intake, Referral, Request, Consultation, review and policy version is
// synthetic test data created by the owner role in this disposable cluster
// (the planted Consultation and reviews of the rating checks with triggers
// bypassed, from consistent synthetic values). Request sessions are modelled
// as PostgREST sets them from a verified JWT (clients at aal1).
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
const PORT = 54433;
const DB = "rosuno_dev001_release6_proof";
const BASE_DB = "rosuno_dev001_release6_proof_base";
const INVENTORY_DB = "rosuno_dev001_release6_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261211010000_dev_001_same_number_licence_correction.sql";
const OWN_MIGRATION = "20261212010000_dev_001_public_booking_starts.sql";
const OWN_SHA256 =
  "8515dc1a5b3b204ff281c59d302c3a1ac4c9deb423624a11b8448661709135aa";
const OWN_SEQUENCE = 108;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-release6-proof";

const report = {
  proof:
    "DEV-001 release 6 public booking starts, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-db-proof-"),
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
    "the public booking starts migration directly follows the same-number licence correction",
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
  assert.equal(row.sequence, OWN_SEQUENCE);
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
// Synthetic configuration, attorneys and clients (test data only)
// ---------------------------------------------------------------------------

const world = { ordinal: 0 };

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
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', ${lit(type)}, ${lit(jurisdiction)}, null, ${lit(`synthetic-${type}-${id.slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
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

const NOTICE_SECONDS = 3600;
const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: NOTICE_SECONDS,
  instant_request_response_window_seconds: 900,
  scheduled_request_response_window_seconds: 3600,
});

// DEV-001 release 6 (pass 17b2): H's Hold pre-slot interval (3 hours)
// exceeds its minimum notice (1 hour), so the Hold of a start inside the
// first 3 hours would expire at once (too_late); K's pending Hold cap is 1;
// P has no scheduled response window (policy_unavailable).
const PRE_SLOT_SECONDS = 10800;
const SCHEDULING_H = Object.freeze({
  ...SCHEDULING,
  hold_pre_slot_interval_seconds: PRE_SLOT_SECONDS,
});
const SCHEDULING_K = Object.freeze({ ...SCHEDULING, pending_hold_cap: 1 });
const SCHEDULING_P = Object.freeze(
  Object.fromEntries(
    Object.entries(SCHEDULING).filter(
      ([key]) => key !== "scheduled_request_response_window_seconds",
    ),
  ),
);

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

const FEE = Object.freeze({
  currency_code: "XTS",
  quote_validity_seconds: 900,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

const VIDEO = "synthetic_video";
const AUDIO = "synthetic_audio";
const PLATFORM = Object.freeze({
  permitted_durations_minutes: [30, 60, 90],
  permitted_modalities: [VIDEO, AUDIO],
});

let licenceNumber = 0;

function licence(profile, jurisdiction, status = "synthetic-active") {
  licenceNumber += 1;
  const id = uid();
  const evidence = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${id}', '${profile}', '${jurisdiction}', 'SYN-R6-LIC-${String(licenceNumber).padStart(4, "0")}', ${lit(status)});
     insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
       values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
     insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${id}');`,
  );
}

// One synthetic attorney: an approved profile, a licence with fresh evidence
// in each jurisdiction, the given recurring daily rules (UTC, every ISO
// weekday) and the given offers ({ modality, duration, price }).
function attorney({
  name,
  jurisdictions,
  rules = [],
  offers = [],
  status = "synthetic-active",
}) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licence(profile, jurisdiction, status);
  }
  for (const [from, to] of rules) {
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      sql(
        `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
         values ('${profile}', 'recurring', 'UTC', ${weekday}, '${from}', '${to}', current_date - 7, true);`,
      );
    }
  }
  for (const o of offers) {
    sql(
      `insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', ${lit(o.modality)}, ${o.duration}, ${o.price}, 'XTS');`,
    );
  }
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

// Owner planting with triggers and deferred checks bypassed (the disposable
// cluster's superuser), from consistent synthetic values: the rating reads
// only join these rows.
const plant = (statements) =>
  sql(
    `set session_replication_role = replica;\n${statements}\nreset session_replication_role;`,
  );

function seed() {
  world.staff = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, PLATFORM);
  // A: fully configured. C: fully configured, then restricted (closed).
  world.A = newJurisdiction("SYN_R6_A");
  world.C = newJurisdiction("SYN_R6_C");
  world.referralPolicy = {};
  for (const id of [world.A, world.C]) {
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, SCHEDULING);
    world.referralPolicy[id] = policy("referral", id, {
      outcome_codes: ["synthetic_closed"],
    });
    policy("fee", id, FEE);
  }
  // Ada: three offered windows a day (08-10, 11-13 and 14-18, the last made
  // of the touching rules 14-16, 16-17 and 17-18), so more than 20 windows
  // and far more than 20 starts in the horizon, and 60-minute slots that
  // would span two rules (15:30, 16:30) are not bookable.
  world.ada = attorney({
    name: "Ada Synthetic",
    jurisdictions: [world.A],
    rules: [
      ["08:00", "10:00"],
      ["11:00", "13:00"],
      ["14:00", "16:00"],
      ["16:00", "17:00"],
      ["17:00", "18:00"],
    ],
    offers: [
      { modality: VIDEO, duration: 30, price: 5000 },
      { modality: AUDIO, duration: 60, price: 12000 },
    ],
  });
  // Gil: one 60-minute start a day (fewer than 20 in the horizon).
  world.gil = attorney({
    name: "Gil Synthetic",
    jurisdictions: [world.A],
    rules: [["09:00", "10:00"]],
    offers: [{ modality: VIDEO, duration: 60, price: 9000 }],
  });
  // Bo: listed, offers, no availability at all.
  world.bo = attorney({
    name: "Bo Synthetic",
    jurisdictions: [world.A],
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
  });
  // Fay: listed, all-day availability, no offer.
  world.fay = attorney({
    name: "Fay Synthetic",
    jurisdictions: [world.A],
    rules: [["00:00", "24:00"]],
  });
  // Cy: licensed only in C (restricted below).
  world.cy = attorney({
    name: "Cy Synthetic",
    jurisdictions: [world.C],
    rules: [["00:00", "24:00"]],
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
  });
  // Di: licensed in A with a status that does not qualify (ineligible).
  world.di = attorney({
    name: "Di Synthetic",
    jurisdictions: [world.A],
    rules: [["00:00", "24:00"]],
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
    status: "synthetic-lapsed",
  });
  // Ed: listed, then suspended (unlisted).
  world.ed = attorney({
    name: "Ed Synthetic",
    jurisdictions: [world.A],
    rules: [["00:00", "24:00"]],
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
  });
  sql(
    `update public.attorney_profiles set profile_state = 'suspended' where id = '${world.ed.profile}';`,
  );
  sql(
    `update public.jurisdictions set lifecycle_state = 'restricted' where id = '${world.C}';`,
  );
  world.client = newClient();
  // DEV-001 release 6 (pass 17b2): H (the Hold rule), K (the Hold cap), P
  // (no scheduled response window) and Q (no referral policy), each with
  // one listed attorney available all day with a video 30 offer.
  world.H = newJurisdiction("SYN_R6_H");
  world.K = newJurisdiction("SYN_R6_K");
  world.P = newJurisdiction("SYN_R6_P");
  world.Q = newJurisdiction("SYN_R6_Q");
  for (const [id, scheduling, referral] of [
    [world.H, SCHEDULING_H, true],
    [world.K, SCHEDULING_K, true],
    [world.P, SCHEDULING_P, true],
    [world.Q, SCHEDULING, false],
  ]) {
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, scheduling);
    if (referral) {
      world.referralPolicy[id] = policy("referral", id, {
        outcome_codes: ["synthetic_closed"],
      });
    }
    policy("fee", id, FEE);
  }
  const allDay = (name, jurisdiction) =>
    attorney({
      name,
      jurisdictions: [jurisdiction],
      rules: [["00:00", "24:00"]],
      offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
    });
  world.hal = allDay("Hal Synthetic", world.H);
  world.kai = allDay("Kai Synthetic", world.K);
  world.pia = allDay("Pia Synthetic", world.P);
  world.quin = allDay("Quin Synthetic", world.Q);
  // The card's focus: Ada holds two practice areas in A, one current
  // (Housing: an approved and a selected-without-approval specialization
  // held; one selected that needs approval, one denied and one inactive not
  // held) and one whose membership has ended (Debt); Gil holds none.
  world.housing = uid();
  world.debt = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${world.housing}', 'syn_r6_housing', 'Synthetic Housing', true), ('${world.debt}', 'syn_r6_debt', 'Synthetic Debt', true);
     insert into public.practice_area_authorisations (id, attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from)
       values (gen_random_uuid(), '${world.ada.profile}', '${world.A}', '${world.housing}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');
     insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from, effective_until)
       values ('${world.ada.profile}', '${world.A}', '${world.debt}', 'authorised', now() - interval '9 days', now() - interval '8 days', now() - interval '8 days', now() - interval '1 day');`,
  );
  const membership = sql(
    `select id from public.practice_area_authorisations where attorney_id = '${world.ada.profile}' and practice_area_id = '${world.housing}';`,
  );
  const debtMembership = sql(
    `select id from public.practice_area_authorisations where attorney_id = '${world.ada.profile}' and practice_area_id = '${world.debt}';`,
  );
  const subcategory = (area, code, name, active, approval) => {
    const id = uid();
    plant(
      `insert into public.practice_area_subcategories (id, practice_area_id, code, name, active, approval_required) values ('${id}', '${area}', '${code}', ${lit(name)}, ${active}, ${approval});`,
    );
    return id;
  };
  const held = (authorisation, sub, state) =>
    plant(
      `insert into public.attorney_practice_subcategories (authorisation_id, subcategory_id, state) values ('${authorisation}', '${sub}', '${state}');`,
    );
  held(
    membership,
    subcategory(world.housing, "syn_repairs", "Synthetic repairs", true, false),
    "selected",
  );
  held(
    membership,
    subcategory(
      world.housing,
      "syn_deposits",
      "Synthetic deposits",
      true,
      true,
    ),
    "approved",
  );
  held(
    membership,
    subcategory(
      world.housing,
      "syn_evictions",
      "Synthetic evictions",
      true,
      true,
    ),
    "selected",
  );
  held(
    membership,
    subcategory(world.housing, "syn_leases", "Synthetic leases", true, false),
    "denied",
  );
  held(
    membership,
    subcategory(
      world.housing,
      "syn_retired",
      "Synthetic retired",
      false,
      false,
    ),
    "approved",
  );
  held(
    debtMembership,
    subcategory(
      world.debt,
      "syn_collections",
      "Synthetic collections",
      true,
      false,
    ),
    "approved",
  );
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const PUBLIC_STARTS = (lawyer, jurisdiction, modality, duration, from, to) =>
  `public.public_attorney_booking_starts(${lit(lawyer)}, ${lit(jurisdiction)}, ${lit(modality)}, ${duration === null ? "null" : duration}, ${from}, ${to})`;

const HORIZON = Object.freeze({
  from: "clock_timestamp() - interval '1 day'",
  to: "clock_timestamp() + interval '15 days'",
});

// The starts of one call as a JSON list of ISO instants (or an error).
function startsAs(role, sub, call) {
  const line = as(
    role,
    sub,
    `select coalesce(json_agg(json_build_object('s', to_char(s.slot_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'e', to_char(s.slot_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by s.slot_start)::text, '[]') from ${call} s;`,
  );
  if (line.startsWith("ERROR")) {
    return line;
  }
  return JSON.parse(line);
}

function publicStarts(lawyer, modality, duration, options = {}) {
  return startsAs(
    options.role ?? "anon",
    options.sub ?? null,
    PUBLIC_STARTS(
      lawyer.profile ?? lawyer,
      options.jurisdiction ?? world.A,
      modality,
      duration,
      options.from ?? HORIZON.from,
      options.to ?? HORIZON.to,
    ),
  );
}

function cardDetails(jurisdiction, ids) {
  const line = as(
    "anon",
    null,
    `select coalesce(json_agg(row_to_json(c))::text, '[]') from public.public_directory_card_details(${lit(jurisdiction)}, array[${ids.map((id) => `${lit(id)}::uuid`).join(", ")}]::uuid[]) c;`,
  );
  return JSON.parse(line);
}

function ratings(jurisdiction, idsExpression, role = "anon") {
  const line = as(
    role,
    role === "anon" ? null : world.client.auth,
    `select coalesce(json_agg(row_to_json(r))::text, '[]') from public.public_directory_card_ratings(${lit(jurisdiction)}, ${idsExpression}) r;`,
  );
  return line.startsWith("ERROR") ? line : JSON.parse(line);
}

const ids = (list) =>
  `array[${list.map((id) => (id === null ? "null" : `${lit(id)}::uuid`)).join(", ")}]::uuid[]`;

const EVIDENCE = Object.freeze([
  "slot_holds",
  "bookability_evaluations",
  "eligibility_evaluations",
  "consultation_requests",
  "referrals",
  "audit_events",
]);

function evidenceCounts() {
  return Object.fromEntries(
    EVIDENCE.map((table) => [
      table,
      Number(sql(`select count(*) from public.${table};`)),
    ]),
  );
}

function nowMs() {
  return Number(
    sql("select (extract(epoch from clock_timestamp()) * 1000)::bigint;"),
  );
}

const onGrid = (iso) => Date.parse(iso) % 1800000 === 0;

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

const STATEMENTS = Object.freeze([
  "create or replace function public.scheduling_offered_windows( p_attorney uuid, p_jurisdiction uuid, p_limit integer ) … as <body>",
  "create function public.booking_slot_starts( p_attorney uuid, p_jurisdiction uuid, p_duration_minutes integer, p_from timestamptz, p_to timestamptz, p_limit integer ) … as <body>",
  "create function public.booking_first_start( p_attorney uuid, p_jurisdiction uuid, p_platform jsonb, p_currency text, p_now timestamptz ) … as <body>",
  "create function public.public_attorney_booking_starts( p_attorney_id uuid, p_jurisdiction_id uuid, p_modality text, p_duration_minutes integer, p_from timestamptz, p_to timestamptz ) … as <body>",
  "create function public.public_directory_card_ratings(p_jurisdiction_id uuid, p_attorney_ids uuid[]) … as <body>",
  "create function public.client_referral_booking(p_referral_id uuid) … as <body>",
  // DEV-001 release 6 (pass 17b2): the card facts gain a result column (focus).
  "drop function public.public_directory_card_details(uuid, uuid[])",
  "create function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[]) … as <body>",
  // DEV-001 release 6 (pass 17b2): scheduled availability is a bookable start.
  "create or replace function public.discovery_presented_set_filtered( p_jurisdiction uuid, p_practice_area uuid, p_availability text, p_referral uuid, p_modality text, p_duration_minutes integer, p_max_listed_price_minor bigint ) … as <body>",
  "revoke all on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) from public, anon, authenticated, service_role",
  "revoke all on function public.booking_first_start(uuid, uuid, jsonb, text, timestamptz) from public, anon, authenticated, service_role",
  "revoke all on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz) from public, anon, authenticated, service_role",
  "grant execute on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz) to anon, authenticated",
  "revoke all on function public.public_directory_card_ratings(uuid, uuid[]) from public, anon, authenticated, service_role",
  "grant execute on function public.public_directory_card_ratings(uuid, uuid[]) to anon, authenticated",
  "revoke all on function public.client_referral_booking(uuid) from public, anon, authenticated, service_role",
  "grant execute on function public.client_referral_booking(uuid) to authenticated",
  "revoke all on function public.public_directory_card_details(uuid, uuid[]) from public, anon, authenticated, service_role",
  "grant execute on function public.public_directory_card_details(uuid, uuid[]) to anon, authenticated",
  "comment on function public.scheduling_offered_windows(uuid, uuid, integer) is <text>",
  "comment on function public.booking_slot_starts(uuid, uuid, integer, timestamptz, timestamptz, integer) is <text>",
  "comment on function public.booking_first_start(uuid, uuid, jsonb, text, timestamptz) is <text>",
  "comment on function public.public_attorney_booking_starts(uuid, uuid, text, integer, timestamptz, timestamptz) is <text>",
  "comment on function public.public_directory_card_ratings(uuid, uuid[]) is <text>",
  "comment on function public.client_referral_booking(uuid) is <text>",
  "comment on function public.public_directory_card_details(uuid, uuid[]) is <text>",
  "comment on function public.discovery_presented_set_filtered(uuid, uuid, text, uuid, text, integer, bigint) is <text>",
]);

const NEW_FUNCTIONS = Object.freeze(
  [
    "booking_first_start(uuid,uuid,jsonb,text,timestamp with time zone)",
    "booking_slot_starts(uuid,uuid,integer,timestamp with time zone,timestamp with time zone,integer)",
    "client_referral_booking(uuid)",
    "public_attorney_booking_starts(uuid,uuid,text,integer,timestamp with time zone,timestamp with time zone)",
    "public_directory_card_ratings(uuid,uuid[])",
  ].sort(),
);
const REPLACED_FUNCTIONS = Object.freeze(
  [
    "discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint)",
    "public_directory_card_details(uuid,uuid[])",
    "scheduling_offered_windows(uuid,uuid,integer)",
  ].sort(),
);
// DEV-001 release 6 (pass 17b2): dropped and created again with one more
// result column, so its attributes (the result among them) change too.
const RESHAPED_FUNCTIONS = Object.freeze([
  "public_directory_card_details(uuid,uuid[])",
]);
const PROPERTIES = (fn) =>
  sql(
    `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
    INVENTORY_DB,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the public booking starts migration follows the same-number licence correction, its bytes are the pinned bytes, it is registered as sequence 108 (the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly the two forward replacements (scheduling_offered_windows, discovery_presented_set_filtered), the five function creations, the card facts' drop and creation, their revokes and grants, and their comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 8);
      const outside = text
        .replace(body, "as <body>;")
        .replace(/'(?:[^']|'')*'/g, "<text>")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .map((s) => s.replace(/ returns [\s\S]* as <body>$/, " … as <body>"));
      assert.deepEqual(outside, STATEMENTS);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the five new functions (the two internal helpers executable by no API role, security invoker; the two public reads stable definers executable by anon and authenticated only; the client's Referral read a stable definer executable by authenticated only), the three replaced bodies and comments (scheduling_offered_windows, discovery_presented_set_filtered, public_directory_card_details), whose signatures, volatility, security mode, search_path, owner and privileges are unchanged, and whose results are unchanged but for the card facts' one added column (focus jsonb); no relation, column, constraint, index, trigger, policy, type, view, capability, policy type or table grant changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "function_bodies" || name === "function_comments") {
          assert.deepEqual(
            namesOf(delta.added),
            [...NEW_FUNCTIONS, ...REPLACED_FUNCTIONS].sort(),
            name,
          );
          assert.deepEqual(namesOf(delta.removed), REPLACED_FUNCTIONS, name);
        } else if (name === "function_attributes") {
          assert.deepEqual(
            namesOf(delta.added),
            [...NEW_FUNCTIONS, ...RESHAPED_FUNCTIONS].sort(),
            name,
          );
          assert.deepEqual(namesOf(delta.removed), RESHAPED_FUNCTIONS, name);
          // The one result change: the added column.
          const result = (entries) =>
            entries
              .find((entry) => entry.startsWith(RESHAPED_FUNCTIONS[0]))
              .split(":")[1];
          assert.equal(
            result(delta.removed),
            "TABLE(attorney_id uuid, next_window_start timestamp with time zone, offers jsonb)",
          );
          assert.equal(
            result(delta.added),
            "TABLE(attorney_id uuid, next_window_start timestamp with time zone, offers jsonb, focus jsonb)",
          );
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      const config = "search_path=pg_catalog, pg_temp";
      assert.equal(
        PROPERTIES(
          "booking_slot_starts(uuid,uuid,integer,timestamp with time zone,timestamp with time zone,integer)",
        ),
        `s:false:${config};jit=off:postgres:postgres=X/postgres`,
      );
      assert.equal(
        PROPERTIES(
          "booking_first_start(uuid,uuid,jsonb,text,timestamp with time zone)",
        ),
        `s:false:${config};jit=off:postgres:postgres=X/postgres`,
      );
      assert.equal(
        PROPERTIES(
          "public_attorney_booking_starts(uuid,uuid,text,integer,timestamp with time zone,timestamp with time zone)",
        ),
        `s:true:${config};jit=off:postgres:postgres=X/postgres;anon=X/postgres;authenticated=X/postgres`,
      );
      assert.equal(
        PROPERTIES("public_directory_card_ratings(uuid,uuid[])"),
        `s:true:${config}:postgres:postgres=X/postgres;anon=X/postgres;authenticated=X/postgres`,
      );
      assert.equal(
        PROPERTIES("client_referral_booking(uuid)"),
        `s:true:${config}:postgres:postgres=X/postgres;authenticated=X/postgres`,
      );
      assert.equal(
        PROPERTIES("public_directory_card_details(uuid,uuid[])"),
        `s:true:${config}:postgres:postgres=X/postgres;anon=X/postgres;authenticated=X/postgres`,
      );
      assert.equal(
        PROPERTIES("scheduling_offered_windows(uuid,uuid,integer)"),
        `s:false:${config}:postgres:postgres=X/postgres`,
      );
      assert.equal(
        PROPERTIES(
          "discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint)",
        ),
        `s:false:${config}:postgres:postgres=X/postgres`,
      );
      return {
        added: NEW_FUNCTIONS,
        replaced: REPLACED_FUNCTIONS,
        reshaped: RESHAPED_FUNCTIONS,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// BS: the public booking starts
// ---------------------------------------------------------------------------

// The client's scheduled Referral of Ada (the presented set re-derived).
function adaReferral() {
  if (world.referral === undefined) {
    // DEV-001 release 6 staging fixes (D-B): a matching legal matter.
    // Ada's own matter is in her approved Housing area (her card is pinned).
    sql(
      bookingMatterSql(
        world.client.intake,
        world.ada.profile,
        world.A,
        world.housing,
      ),
    );
    const line = as(
      "authenticated",
      world.client.auth,
      `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create_filtered(${lit(world.client.intake)}, ${lit(world.ada.profile)}, ${lit(world.A)}, null, 'scheduled', 'any', 1, null, null, null);`,
    );
    const [outcome, referral] = line.split("|");
    assert.equal(outcome, "created", line);
    world.referral = referral;
  }
  return world.referral;
}

// request_slot_starts and the public read in one statement as the client
// (one snapshot, instants a few microseconds apart).
function sideBySide(lawyer, referral, modality, duration) {
  const iso = (column) =>
    `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
  const line = as(
    "authenticated",
    world.client.auth,
    `select json_build_object(
       'request', (select coalesce(json_agg(json_build_object('s', ${iso("r.slot_start")}, 'e', ${iso("r.slot_end")}) order by r.slot_start), '[]') from public.request_slot_starts(${lit(referral)}, ${lit(modality)}, ${duration}) r),
       'public', (select coalesce(json_agg(json_build_object('s', ${iso("p.slot_start")}, 'e', ${iso("p.slot_end")}) order by p.slot_start), '[]') from ${PUBLIC_STARTS(lawyer.profile, world.A, modality, duration, HORIZON.from, HORIZON.to)} p)
     )::text;`,
  );
  return JSON.parse(line);
}

async function startChecks() {
  await check(
    "BS-1 equality with request_slot_starts: for the same attorney, jurisdiction and offer (Ada video 30, Ada audio 60), the public read's first starts are exactly request_slot_starts' starts and ends (its bound of 20), and where request_slot_starts answers fewer than 20 (Gil video 60, one start a day) the public read over the whole horizon is exactly request_slot_starts' answer; the internal booking_slot_starts with a bound of 20 over the whole horizon is request_slot_starts again",
    () => {
      const referral = adaReferral();
      const detail = {};
      for (const [modality, duration] of [
        [VIDEO, 30],
        [AUDIO, 60],
      ]) {
        const both = sideBySide(world.ada, referral, modality, duration);
        assert.equal(both.request.length, 20, `${modality} ${duration}`);
        assert.ok(both.public.length > 20, `${modality} ${duration}`);
        assert.deepEqual(both.public.slice(0, 20), both.request);
        detail[`ada_${duration}`] = {
          request: both.request.length,
          public: both.public.length,
        };
      }
      // Gil, with a Referral of his own.
      const gilClient = newClient();
      // DEV-001 release 6 staging fixes (D-B): a matching legal matter.
      sql(bookingMatterSql(gilClient.intake, world.gil.profile, world.A));
      const line = as(
        "authenticated",
        gilClient.auth,
        `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create_filtered(${lit(gilClient.intake)}, ${lit(world.gil.profile)}, ${lit(world.A)}, null, 'scheduled', 'any', 1, null, null, null);`,
      );
      const [outcome, gilReferral] = line.split("|");
      assert.equal(outcome, "created", line);
      const iso = (column) =>
        `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
      const gil = JSON.parse(
        as(
          "authenticated",
          gilClient.auth,
          `select json_build_object(
             'request', (select coalesce(json_agg(${iso("r.slot_start")} order by r.slot_start), '[]') from public.request_slot_starts(${lit(gilReferral)}, ${lit(VIDEO)}, 60) r),
             'public', (select coalesce(json_agg(${iso("p.slot_start")} order by p.slot_start), '[]') from ${PUBLIC_STARTS(world.gil.profile, world.A, VIDEO, 60, HORIZON.from, HORIZON.to)} p)
           )::text;`,
        ),
      );
      assert.ok(gil.request.length >= 12 && gil.request.length < 20);
      assert.deepEqual(gil.public, gil.request);
      assert.ok(gil.public.every((s) => s.endsWith("T09:00:00Z")));
      detail.gil_60 = gil.public.length;
      // The internal helper, bounded to 20, is request_slot_starts.
      const internal = JSON.parse(
        sql(
          `select json_build_object(
             'request', (select coalesce(json_agg(r.slot_start order by r.slot_start), '[]') from (select r.slot_start from public.booking_slot_starts('${world.ada.profile}', '${world.A}', 30, '-infinity', 'infinity', 20) r) r),
             'expected', (select coalesce(json_agg(s order by s), '[]') from (select g.s from (select (x ->> 's')::timestamptz as s from json_array_elements(${lit(JSON.stringify(sideBySide(world.ada, referral, VIDEO, 30).request))}::json) x) g) z(s))
           )::text;`,
        ),
      );
      assert.equal(internal.request.length, 20);
      assert.deepEqual(
        internal.request.map((s) => Date.parse(s)),
        internal.expected.map((s) => Date.parse(s)),
      );
      return detail;
    },
  );
  await check(
    "BS-2 the starts beyond request_slot_starts' bound: Ada's video-30 starts cover the whole 14-day horizon (at least ten distinct days), each on the UTC half-hour grid, at or after now plus the minimum notice and before now plus 14 days, strictly increasing, each ending exactly 30 minutes later inside one availability rule; the 60-minute starts never span two touching rules (no 15:30 or 16:30 start, while 14:00, 15:00, 16:00 and 17:00 are offered); a blackout removes exactly the starts it overlaps",
    () => {
      const now = nowMs();
      const video = publicStarts(world.ada, VIDEO, 30);
      assert.ok(video.length > 100, String(video.length));
      const days = new Set(video.map((x) => x.s.slice(0, 10)));
      assert.ok(days.size >= 10, String(days.size));
      for (const [index, x] of video.entries()) {
        assert.ok(onGrid(x.s), x.s);
        assert.ok(Date.parse(x.s) >= now - 60000 + NOTICE_SECONDS * 1000, x.s);
        assert.ok(Date.parse(x.s) < now + 14 * 86400000 + 60000, x.s);
        assert.equal(Date.parse(x.e) - Date.parse(x.s), 30 * 60000, x.s);
        if (index > 0) {
          assert.ok(Date.parse(x.s) > Date.parse(video[index - 1].s), x.s);
        }
        const minute =
          Number(x.s.slice(11, 13)) * 60 + Number(x.s.slice(14, 16));
        assert.ok(
          (minute >= 480 && minute + 30 <= 600) ||
            (minute >= 660 && minute + 30 <= 780) ||
            (minute >= 840 && minute + 30 <= 1080),
          x.s,
        );
      }
      const audio = publicStarts(world.ada, AUDIO, 60);
      const clock = new Set(audio.map((x) => x.s.slice(11, 16)));
      for (const offered of ["14:00", "15:00", "16:00", "17:00"]) {
        assert.ok(clock.has(offered), offered);
      }
      for (const refused of ["15:30", "16:30", "09:30", "12:30", "13:00"]) {
        assert.ok(!clock.has(refused), refused);
      }
      // A blackout on the fifth day 08:00-08:30 UTC.
      const day = [...days].sort()[5];
      const blackout = `${day}T08:00:00Z`;
      assert.ok(video.some((x) => x.s === blackout));
      sql(
        `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${world.ada.profile}', '${blackout}', '${day}T08:30:00Z', 'synthetic');`,
      );
      const after = publicStarts(world.ada, VIDEO, 30);
      assert.deepEqual(
        after.map((x) => x.s),
        video.map((x) => x.s).filter((s) => s !== blackout),
      );
      const audioAfter = publicStarts(world.ada, AUDIO, 60);
      assert.ok(!audioAfter.some((x) => x.s === blackout));
      return { video: video.length, days: days.size, audio: audio.length };
    },
  );
  await check(
    "BS-3 request creation accepts a start beyond the old bound of 20 (hosted E2E r119 D1): the client's request_create for Ada's 25th public video-30 start answers slot_held, and afterwards neither the public read nor request_slot_starts offers that start or any audio-60 start overlapping it (the Hold), while the earlier and later starts stay",
    () => {
      const referral = adaReferral();
      const video = publicStarts(world.ada, VIDEO, 30);
      const chosen = video[24].s;
      const line = as(
        "authenticated",
        world.client.auth,
        `select outcome || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, 'scheduled', ${lit(VIDEO)}, 30, ${lit(chosen)}, null);`,
      );
      assert.equal(line.split("|")[0], "created", line);
      assert.equal(
        sql(
          `select state from public.consultation_requests where referral_id = '${referral}';`,
        ),
        "slot_held",
      );
      const after = publicStarts(world.ada, VIDEO, 30);
      assert.ok(!after.some((x) => x.s === chosen));
      assert.deepEqual(
        after.map((x) => x.s),
        video.map((x) => x.s).filter((s) => s !== chosen),
      );
      const audio = publicStarts(world.ada, AUDIO, 60);
      const held = Date.parse(chosen);
      assert.ok(
        !audio.some(
          (x) => Date.parse(x.s) < held + 1800000 && Date.parse(x.e) > held,
        ),
      );
      return { chosen, index: 24 };
    },
  );
  await check(
    "BS-4 refusals answer no row alike: an unlisted (suspended) attorney, an ineligible one (a licence status that does not qualify), an attorney licensed only in a restricted (closed) jurisdiction, an unknown id, a jurisdiction the attorney is not listed in, an offer that is not priced (a type or length Ada does not offer, an attorney with no offer), a listed attorney with no availability; while the same calls for Ada's offers answer starts",
    () => {
      const none = (lawyer, modality, duration, options = {}) => {
        const answer = publicStarts(lawyer, modality, duration, options);
        assert.deepEqual(
          answer,
          [],
          JSON.stringify({ lawyer, modality, duration, options }),
        );
      };
      none(world.ed, VIDEO, 30);
      none(world.di, VIDEO, 30);
      none(world.cy, VIDEO, 30, { jurisdiction: world.C });
      none(world.cy, VIDEO, 30);
      none(uid(), VIDEO, 30);
      none(world.ada, VIDEO, 30, { jurisdiction: world.C });
      none(world.ada, VIDEO, 60);
      none(world.ada, AUDIO, 30);
      none(world.ada, "synthetic_chat", 30);
      none(world.fay, VIDEO, 30);
      none(world.bo, VIDEO, 30);
      assert.ok(publicStarts(world.ada, VIDEO, 30).length > 0);
      assert.ok(publicStarts(world.ada, AUDIO, 60).length > 0);
      // Ineligible and closed although each has availability and an offer.
      assert.equal(
        sql(
          `select public.discovery_attorney_listed('${world.di.profile}', '${world.A}')::text || '|' || public.discovery_attorney_listed('${world.cy.profile}', '${world.C}')::text || '|' || public.jurisdiction_marketplace_closed('${world.C}')::text;`,
        ),
        "false|false|true",
      );
    },
  );
  await check(
    "BS-5 malformed arguments and bounds answer no row: a null attorney, jurisdiction, modality, length or range end, a malformed modality, a length of 0 or 1441, an empty or reversed range, an infinite end, a range longer than 32 days (exactly 32 days is accepted); the range is [from, to): a start equal to from is included and one equal to to excluded; the internal helper's bound is 1 to 1000",
    () => {
      const empty = (call) =>
        assert.deepEqual(startsAs("anon", null, call), [], call);
      const A = world.A;
      const ada = world.ada.profile;
      const from = HORIZON.from;
      const to = HORIZON.to;
      empty(PUBLIC_STARTS(null, A, VIDEO, 30, from, to));
      empty(PUBLIC_STARTS(ada, null, VIDEO, 30, from, to));
      empty(PUBLIC_STARTS(ada, A, null, 30, from, to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, null, from, to));
      empty(PUBLIC_STARTS(ada, A, "Synthetic_Video", 30, from, to));
      empty(PUBLIC_STARTS(ada, A, "v", 30, from, to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 0, from, to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 1441, from, to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, "null", to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, from, "null"));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, to, from));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, from, from));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, "'-infinity'", to));
      empty(PUBLIC_STARTS(ada, A, VIDEO, 30, from, "'infinity'"));
      empty(
        PUBLIC_STARTS(
          ada,
          A,
          VIDEO,
          30,
          "clock_timestamp()",
          "clock_timestamp() + interval '32 days 1 second'",
        ),
      );
      const month = startsAs(
        "anon",
        null,
        PUBLIC_STARTS(
          ada,
          A,
          VIDEO,
          30,
          "date_trunc('hour', clock_timestamp())",
          "date_trunc('hour', clock_timestamp()) + interval '32 days'",
        ),
      );
      assert.ok(month.length > 100);
      const all = publicStarts(world.ada, VIDEO, 30);
      const pick = all[40];
      const at = (iso) => `${lit(iso)}::timestamptz`;
      assert.deepEqual(
        startsAs(
          "anon",
          null,
          PUBLIC_STARTS(
            ada,
            A,
            VIDEO,
            30,
            at(pick.s),
            `${at(pick.s)} + interval '1 minute'`,
          ),
        ),
        [pick],
      );
      assert.deepEqual(
        startsAs(
          "anon",
          null,
          PUBLIC_STARTS(
            ada,
            A,
            VIDEO,
            30,
            `${at(pick.s)} - interval '1 minute'`,
            at(pick.s),
          ),
        ),
        [],
      );
      assert.deepEqual(
        startsAs(
          "anon",
          null,
          PUBLIC_STARTS(ada, A, VIDEO, 30, at(all[10].s), at(all[20].s)),
        ),
        all.slice(10, 20),
      );
      const bounded = (limit) =>
        sql(
          `select count(*) from public.booking_slot_starts('${ada}', '${A}', 30, '-infinity', 'infinity', ${limit});`,
        );
      assert.equal(bounded(5), "5");
      assert.equal(bounded(0), "0");
      assert.equal(bounded(1001), "0");
      assert.equal(bounded(1000), String(all.length));
    },
  );
  await check(
    "BS-6 the read holds and persists nothing: a batch of public reads (anon and authenticated, every attorney of the fixture) leaves the Holds, Bookability and Eligibility Evaluations, Requests, Referrals and audit events unchanged",
    () => {
      const before = evidenceCounts();
      for (const lawyer of [
        world.ada,
        world.gil,
        world.bo,
        world.fay,
        world.cy,
        world.di,
        world.ed,
      ]) {
        publicStarts(lawyer, VIDEO, 30);
        publicStarts(lawyer, VIDEO, 60, {
          role: "authenticated",
          sub: world.client.auth,
        });
      }
      cardDetails(world.A, [world.ada.profile, world.gil.profile]);
      ratings(world.A, ids([world.ada.profile]));
      assert.deepEqual(evidenceCounts(), before);
      return before;
    },
  );
  await check(
    "BS-7 privileges: anon and authenticated may call public_attorney_booking_starts and public_directory_card_ratings and answer the same rows; service_role may not (42501); no API role may call booking_slot_starts, booking_first_start or scheduling_offered_windows (42501)",
    () => {
      const anonRows = publicStarts(world.ada, VIDEO, 30);
      const signedRows = publicStarts(world.ada, VIDEO, 30, {
        role: "authenticated",
        sub: world.client.auth,
      });
      assert.deepEqual(signedRows, anonRows);
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from ${PUBLIC_STARTS(world.ada.profile, world.A, VIDEO, 30, HORIZON.from, HORIZON.to)};`,
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from public.public_directory_card_ratings('${world.A}', ${ids([world.ada.profile])});`,
        ),
        "ERROR 42501",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const statement of [
          `select count(*) from public.booking_slot_starts('${world.ada.profile}', '${world.A}', 30, '-infinity', 'infinity', 5);`,
          `select public.booking_first_start('${world.ada.profile}', '${world.A}', '{}'::jsonb, 'XTS', clock_timestamp());`,
          `select count(*) from public.scheduling_offered_windows('${world.ada.profile}', '${world.A}', 5);`,
        ]) {
          assert.equal(
            as(
              role,
              role === "authenticated" ? world.client.auth : null,
              statement,
            ),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
    },
  );
}

// ---------------------------------------------------------------------------
// RC: request creation's own refusals (DEV-001 release 6, pass 17b2)
// ---------------------------------------------------------------------------

// A fresh client's scheduled Referral of the attorney in the jurisdiction.
function freshReferral(lawyer, jurisdiction) {
  const client = newClient();
  // DEV-001 release 6 staging fixes (D-B): a matching legal matter.
  // Ada's own matter is in her approved Housing area (her card is pinned).
  sql(
    bookingMatterSql(
      client.intake,
      lawyer.profile,
      jurisdiction,
      lawyer === world.ada && jurisdiction === world.A ? world.housing : null,
    ),
  );
  const line = as(
    "authenticated",
    client.auth,
    `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create_filtered(${lit(client.intake)}, ${lit(lawyer.profile)}, ${lit(jurisdiction)}, null, 'scheduled', 'any', 1, null, null, null);`,
  );
  const [outcome, referral] = line.split("|");
  assert.equal(outcome, "created", line);
  return { client, referral };
}

const ISO = (column) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// request_slot_starts of the client's own Referral (its first 20 starts).
function requestStarts(client, referral, modality, duration) {
  return JSON.parse(
    as(
      "authenticated",
      client.auth,
      `select coalesce(json_agg(${ISO("r.slot_start")} order by r.slot_start), '[]')::text from public.request_slot_starts(${lit(referral)}, ${lit(modality)}, ${duration}) r;`,
    ),
  );
}

// Request creation's own verdict on each start, as the client: each
// request_create in its own transaction, rolled back (nothing persists).
// Answers [{ s, outcome, problem, at }] with the server's clock at the call.
function verdicts(client, referral, modality, duration, starts) {
  const script = [];
  for (const start of starts) {
    script.push(
      "begin;",
      ...sessionLines("authenticated", client.auth),
      `select 'V|' || ${lit(start)} || '|' || c.outcome || '|' || coalesce(c.problem, '') || '|' || (extract(epoch from clock_timestamp()) * 1000)::bigint from public.request_create(${lit(referral)}, 'scheduled', ${lit(modality)}, ${duration}, ${lit(start)}, null) c;`,
      "rollback;",
    );
  }
  const result = psql(`${script.join("\n")}\n`);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout
    .split("\n")
    .filter((line) => line.startsWith("V|"))
    .map((line) => {
      const [, start, outcome, problem, at] = line.split("|");
      return { s: start, outcome, problem, at: Number(at) };
    });
}

function offeredWindowCount(lawyer, jurisdiction) {
  return Number(
    sql(
      `select count(*) from public.scheduling_offered_windows('${lawyer.profile}', '${jurisdiction}', 1000);`,
    ),
  );
}

function directoryIds(jurisdiction, availability, wrapper = false) {
  const call = wrapper
    ? `public.public_attorney_directory(${lit(jurisdiction)}, null, ${lit(availability)}, 1)`
    : `public.public_attorney_directory_filtered(${lit(jurisdiction)}, null, ${lit(availability)}, 1, null, null, null)`;
  return JSON.parse(
    as(
      "anon",
      null,
      `select coalesce(json_agg(json_build_object('id', d.attorney_id, 'scheduled', d.has_scheduled_availability) order by d.display_position), '[]')::text from ${call} d;`,
    ),
  );
}

async function refusalChecks() {
  await check(
    "RC-1 equality with request creation where the Hold pre-slot interval (3 hours) exceeds the minimum notice (1 hour): of request_slot_starts' 20 starts (which apply only the notice) request_create (each call rolled back) refuses exactly those whose start minus the pre-slot interval is not after now with too_late and accepts every other (created); the public read over the same range answers exactly the accepted starts (a start within a minute of the boundary is left out of the comparison), so its first start lies more than 3 hours ahead; the directory card's next opening is that first start; a start the public read offers is then actually held by request_create (slot_held)",
    () => {
      const { client, referral } = freshReferral(world.hal, world.H);
      const offered = requestStarts(client, referral, VIDEO, 30);
      assert.equal(offered.length, 20);
      const before = evidenceCounts();
      const verdict = verdicts(client, referral, VIDEO, 30, offered);
      assert.deepEqual(evidenceCounts(), before);
      assert.equal(verdict.length, 20);
      const near = (v) =>
        Math.abs(Date.parse(v.s) - PRE_SLOT_SECONDS * 1000 - v.at) < 60000;
      for (const v of verdict) {
        if (near(v)) {
          continue;
        }
        const late = Date.parse(v.s) - PRE_SLOT_SECONDS * 1000 <= v.at;
        assert.equal(
          v.outcome,
          late ? "too_late" : "created",
          JSON.stringify(v),
        );
      }
      const refused = verdict.filter((v) => v.outcome === "too_late");
      const accepted = verdict.filter((v) => v.outcome === "created");
      assert.ok(refused.length >= 3, String(refused.length));
      assert.ok(accepted.length >= 10, String(accepted.length));
      assert.equal(refused.length + accepted.length, 20);
      const range = publicStarts(world.hal, VIDEO, 30, {
        jurisdiction: world.H,
        from: `${lit(offered[0])}::timestamptz`,
        to: `${lit(offered[19])}::timestamptz + interval '1 second'`,
      }).map((x) => x.s);
      const settled = (list) =>
        list.filter((start) => !verdict.some((v) => v.s === start && near(v)));
      assert.deepEqual(settled(range), settled(accepted.map((v) => v.s)));
      for (const v of refused) {
        assert.ok(!range.includes(v.s), v.s);
      }
      const now = nowMs();
      const all = publicStarts(world.hal, VIDEO, 30, { jurisdiction: world.H });
      assert.ok(Date.parse(all[0].s) - PRE_SLOT_SECONDS * 1000 > now - 60000);
      assert.ok(Date.parse(all[0].s) > Date.parse(offered[0]));
      const [card] = cardDetails(world.H, [world.hal.profile]);
      assert.equal(Date.parse(card.next_window_start), Date.parse(all[0].s));
      // A listed start (the second, half an hour clear of the boundary) is
      // held for real.
      const line = as(
        "authenticated",
        client.auth,
        `select outcome || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, 'scheduled', ${lit(VIDEO)}, 30, ${lit(all[1].s)}, null);`,
      );
      assert.equal(line, "created|", line);
      return {
        refused: refused.map((v) => v.s),
        first_public: all[0].s,
        accepted: accepted.length,
      };
    },
  );
  await check(
    "RC-2 equality with request creation in the ordinary jurisdiction (pre-slot interval 5 minutes, notice 1 hour): request_create (rolled back) accepts every one of request_slot_starts' 20 starts of Gil, and they are exactly the public read's starts over the same range",
    () => {
      const { client, referral } = freshReferral(world.gil, world.A);
      const offered = requestStarts(client, referral, VIDEO, 60);
      assert.ok(offered.length >= 12, String(offered.length));
      const verdict = verdicts(client, referral, VIDEO, 60, offered);
      assert.deepEqual(
        verdict.map((v) => v.outcome),
        offered.map(() => "created"),
      );
      const range = publicStarts(world.gil, VIDEO, 60, {
        from: `${lit(offered[0])}::timestamptz`,
        to: `${lit(offered.at(-1))}::timestamptz + interval '1 second'`,
      }).map((x) => x.s);
      assert.deepEqual(range, offered);
      return offered.length;
    },
  );
  await check(
    "RC-3 the pending Hold cap (1 in K): while Kai holds no Hold the public read, the card and the directory's scheduled filter offer his starts and request_create (rolled back) accepts them; once one Request holds a start, the public read answers no start, the card no next opening and the scheduled filter leaves him out (the any filter keeps him, not scheduled), while request_slot_starts still lists starts that request_create refuses with cap_reached; when that Request is withdrawn (its Hold released) the same starts are offered again",
    () => {
      const first = freshReferral(world.kai, world.K);
      const second = freshReferral(world.kai, world.K);
      const open = publicStarts(world.kai, VIDEO, 30, {
        jurisdiction: world.K,
      });
      assert.ok(open.length > 100);
      assert.notEqual(
        cardDetails(world.K, [world.kai.profile])[0].next_window_start,
        null,
      );
      assert.deepEqual(directoryIds(world.K, "scheduled"), [
        { id: world.kai.profile, scheduled: true },
      ]);
      const offered = requestStarts(second.client, second.referral, VIDEO, 30);
      assert.deepEqual(
        verdicts(
          second.client,
          second.referral,
          VIDEO,
          30,
          offered.slice(0, 3),
        ).map((v) => v.outcome),
        ["created", "created", "created"],
      );
      const made = as(
        "authenticated",
        first.client.auth,
        `select outcome || '|' || coalesce(request_id::text, '') from public.request_create(${lit(first.referral)}, 'scheduled', ${lit(VIDEO)}, 30, ${lit(open[2].s)}, null);`,
      );
      const [outcome, request] = made.split("|");
      assert.equal(outcome, "created", made);
      assert.deepEqual(
        publicStarts(world.kai, VIDEO, 30, { jurisdiction: world.K }),
        [],
      );
      assert.equal(
        cardDetails(world.K, [world.kai.profile])[0].next_window_start,
        null,
      );
      assert.deepEqual(directoryIds(world.K, "scheduled"), []);
      assert.deepEqual(directoryIds(world.K, "any"), [
        { id: world.kai.profile, scheduled: false },
      ]);
      const still = requestStarts(second.client, second.referral, VIDEO, 30);
      assert.ok(still.length > 0);
      assert.deepEqual(
        verdicts(
          second.client,
          second.referral,
          VIDEO,
          30,
          still.slice(5, 7),
        ).map((v) => v.outcome),
        ["cap_reached", "cap_reached"],
      );
      assert.equal(
        as(
          "authenticated",
          first.client.auth,
          `select outcome from public.request_withdraw(${lit(request)});`,
        ),
        "withdrawn",
      );
      const again = publicStarts(world.kai, VIDEO, 30, {
        jurisdiction: world.K,
      });
      assert.ok(again.length > 100);
      assert.ok(again.some((x) => x.s === open[2].s));
      assert.deepEqual(directoryIds(world.K, "scheduled"), [
        { id: world.kai.profile, scheduled: true },
      ]);
      return { open: open.length, again: again.length };
    },
  );
  await check(
    "RC-4 the jurisdiction's request policies: in P (no scheduled response window) and Q (no referral policy) the listed attorney has offered windows and a priced offer, yet the public read answers no start, the card no next opening and the directory no scheduled availability (both filters agree); in P request_create (rolled back) refuses request_slot_starts' starts with policy_unavailable",
    () => {
      for (const [lawyer, jurisdiction] of [
        [world.pia, world.P],
        [world.quin, world.Q],
      ]) {
        assert.ok(offeredWindowCount(lawyer, jurisdiction) > 0);
        assert.deepEqual(publicStarts(lawyer, VIDEO, 30, { jurisdiction }), []);
        const [card] = cardDetails(jurisdiction, [lawyer.profile]);
        assert.equal(card.next_window_start, null);
        assert.equal(card.offers.length, 1);
        assert.deepEqual(directoryIds(jurisdiction, "any"), [
          { id: lawyer.profile, scheduled: false },
        ]);
        assert.deepEqual(directoryIds(jurisdiction, "scheduled"), []);
      }
      const { client, referral } = freshReferral(world.pia, world.P);
      const offered = requestStarts(client, referral, VIDEO, 30);
      assert.ok(offered.length > 0);
      assert.deepEqual(
        verdicts(client, referral, VIDEO, 30, offered.slice(0, 2)).map(
          (v) => v.outcome,
        ),
        ["policy_unavailable", "policy_unavailable"],
      );
    },
  );
  await check(
    "RC-5 the directory's scheduled availability is a bookable start (item 2): for every attorney listed in A, has_scheduled_availability equals whether the card has a next opening and whether the public read answers a start for the shortest offer; the scheduled filter lists exactly those (Ada and Gil), leaving out Fay (available all day, offered windows, no offer) and Bo (an offer, no availability); public_attorney_directory (the wrapper) answers the same",
    () => {
      const any = directoryIds(world.A, "any");
      const listed = [world.ada, world.gil, world.bo, world.fay];
      assert.deepEqual(
        any.map((row) => row.id).sort(),
        listed.map((lawyer) => lawyer.profile).sort(),
      );
      const cards = new Map(
        cardDetails(
          world.A,
          listed.map((lawyer) => lawyer.profile),
        ).map((c) => [c.attorney_id, c]),
      );
      for (const row of any) {
        const card = cards.get(row.id);
        const shortest = [...card.offers].sort(
          (x, y) => x.duration_minutes - y.duration_minutes,
        )[0];
        const starts =
          shortest === undefined
            ? []
            : publicStarts(
                row.id,
                shortest.modality,
                shortest.duration_minutes,
              );
        assert.equal(row.scheduled, card.next_window_start !== null, row.id);
        assert.equal(row.scheduled, starts.length > 0, row.id);
      }
      assert.ok(offeredWindowCount(world.fay, world.A) > 0);
      const scheduled = directoryIds(world.A, "scheduled");
      assert.deepEqual(
        scheduled.map((row) => row.id).sort(),
        [world.ada.profile, world.gil.profile].sort(),
      );
      assert.ok(scheduled.every((row) => row.scheduled));
      assert.deepEqual(directoryIds(world.A, "scheduled", true), scheduled);
      assert.deepEqual(directoryIds(world.A, "any", true), any);
      return { any: any.length, scheduled: scheduled.length };
    },
  );
}

// ---------------------------------------------------------------------------
// CRB: the client's own Referral's attorney and jurisdiction
// ---------------------------------------------------------------------------

async function referralChecks() {
  await check(
    "CRB-1 client_referral_booking: the client's own Referral answers exactly one row (the Referral, Ada's profile, the jurisdiction, the scheduled path and whether a Request can be made from it: false once its Request exists); another client's Referral, an unknown id and a null id answer no row; anon and service_role may not call it (42501); it writes nothing",
    () => {
      const referral = adaReferral();
      const before = evidenceCounts();
      const read = (sub, id) =>
        as(
          "authenticated",
          sub,
          `select coalesce(json_agg(row_to_json(b))::text, '[]') from public.client_referral_booking(${id === null ? "null" : lit(id)}) b;`,
        );
      assert.deepEqual(JSON.parse(read(world.client.auth, referral)), [
        {
          referral_id: referral,
          attorney_id: world.ada.profile,
          jurisdiction_id: world.A,
          request_path: "scheduled",
          requestable: false,
        },
      ]);
      const other = newClient();
      assert.deepEqual(JSON.parse(read(other.auth, referral)), []);
      assert.deepEqual(JSON.parse(read(world.client.auth, uid())), []);
      assert.deepEqual(JSON.parse(read(world.client.auth, null)), []);
      // A fresh Referral of the other client's own: requestable.
      // DEV-001 release 6 staging fixes (D-B): a matching legal matter.
      sql(bookingMatterSql(other.intake, world.gil.profile, world.A));
      const line = as(
        "authenticated",
        other.auth,
        `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create_filtered(${lit(other.intake)}, ${lit(world.gil.profile)}, ${lit(world.A)}, null, 'scheduled', 'any', 1, null, null, null);`,
      );
      const [outcome, fresh] = line.split("|");
      assert.equal(outcome, "created", line);
      const freshRows = JSON.parse(read(other.auth, fresh));
      assert.equal(freshRows.length, 1);
      assert.equal(freshRows[0].attorney_id, world.gil.profile);
      assert.equal(freshRows[0].requestable, true);
      assert.equal(freshRows[0].request_path, "scheduled");
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          as(
            role,
            null,
            `select count(*) from public.client_referral_booking(${lit(referral)});`,
          ),
          "ERROR 42501",
          role,
        );
      }
      const after = evidenceCounts();
      assert.equal(after.referrals, before.referrals + 1);
      assert.deepEqual(
        {
          ...after,
          referrals: 0,
          audit_events: 0,
          eligibility_evaluations: 0,
          bookability_evaluations: 0,
        },
        {
          ...before,
          referrals: 0,
          audit_events: 0,
          eligibility_evaluations: 0,
          bookability_evaluations: 0,
        },
      );
    },
  );
}

// ---------------------------------------------------------------------------
// CARD: the next opening and the rating
// ---------------------------------------------------------------------------

async function cardChecks() {
  await check(
    "CARD-1 the directory card's next opening is the first bookable start (hosted E2E r119 D4): for Ada it is the first public start of her shortest offer (video 30) and for Gil of his only offer (video 60), each on the half-hour grid and at or after now plus the notice; a listed attorney with no availability (Bo) or no offer (Fay) has none (null); the offers are unchanged",
    () => {
      const now = nowMs();
      const cards = cardDetails(world.A, [
        world.ada.profile,
        world.gil.profile,
        world.bo.profile,
        world.fay.profile,
        world.ed.profile,
      ]);
      assert.deepEqual(
        cards.map((c) => c.attorney_id),
        [
          world.ada.profile,
          world.gil.profile,
          world.bo.profile,
          world.fay.profile,
        ],
      );
      const [ada, gil, bo, fay] = cards;
      assert.equal(
        Date.parse(ada.next_window_start),
        Date.parse(publicStarts(world.ada, VIDEO, 30)[0].s),
      );
      assert.equal(
        Date.parse(gil.next_window_start),
        Date.parse(publicStarts(world.gil, VIDEO, 60)[0].s),
      );
      for (const card of [ada, gil]) {
        assert.ok(onGrid(new Date(card.next_window_start).toISOString()));
        assert.ok(
          Date.parse(card.next_window_start) >=
            now - 60000 + NOTICE_SECONDS * 1000,
        );
      }
      assert.equal(bo.next_window_start, null);
      assert.equal(fay.next_window_start, null);
      assert.deepEqual(
        ada.offers.map(
          (o) => `${o.modality}|${o.duration_minutes}|${o.listed_price_minor}`,
        ),
        [`${AUDIO}|60|12000`, `${VIDEO}|30|5000`],
      );
      assert.deepEqual(fay.offers, []);
      return { ada: ada.next_window_start, gil: gil.next_window_start };
    },
  );
  await check(
    "CARD-2 the card rating: with two published reviews (5 and 4) and one submitted review of Ada, the rating read answers exactly one row for Ada (count 2, average 4.50), equal to public_attorney_reviews' count and average; an attorney without a published review, an unlisted one and an unknown id are omitted; another jurisdiction answers nothing; malformed id lists (none, more than 20, a duplicate, a null entry) and a null jurisdiction answer nothing; authenticated reads the same",
    () => {
      const referral = uid();
      const request = uid();
      const consultation = uid();
      const second = uid();
      const secondRequest = uid();
      const secondReferral = uid();
      const third = uid();
      const thirdRequest = uid();
      const thirdReferral = uid();
      const policyId = world.referralPolicy[world.A];
      const rows = [
        [referral, request, consultation, 5, "published"],
        [secondReferral, secondRequest, second, 4, "published"],
        [thirdReferral, thirdRequest, third, 3, "submitted"],
      ];
      for (const [ref, req, con, rating, reviewState] of rows) {
        world.ordinal += 1;
        plant(
          `insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${ref}', '${world.client.intake}', '${world.ada.profile}', '${world.A}', ${100 + world.ordinal}, 'client_selected');
           insert into public.consultation_requests (id, intake_id, client_id, selected_attorney_id, referral_id, request_path, referral_policy_version_id, requested_modality, requested_duration_minutes, state, accepted_at, created_at)
             values ('${req}', '${world.client.intake}', '${world.client.client}', '${world.ada.profile}', '${ref}', 'instant', '${policyId}', '${VIDEO}', 30, 'accepted', now() - interval '5 days', now() - interval '6 days');
           insert into public.consultations (id, consultation_request_id, client_id, attorney_id, request_path, referral_policy_version_id, modality, state, started_at, ended_at, created_at)
             values ('${con}', '${req}', '${world.client.client}', '${world.ada.profile}', 'instant', '${policyId}', '${VIDEO}', 'completed', now() - interval '4 days', now() - interval '4 days', now() - interval '5 days');
           insert into public.reviews (consultation_id, client_id, rating, state, submitted_at, published_at, moderated_at) values ('${con}', '${world.client.client}', ${rating}, '${reviewState}', now() - interval '3 days', ${reviewState === "published" ? "now() - interval '2 days'" : "null"}, ${reviewState === "published" ? "now() - interval '2 days'" : "null"});`,
        );
      }
      const answer = ratings(
        world.A,
        ids([world.gil.profile, world.ada.profile, world.ed.profile, uid()]),
      );
      assert.deepEqual(answer, [
        {
          attorney_id: world.ada.profile,
          review_count: 2,
          average_rating: 4.5,
        },
      ]);
      const reference = JSON.parse(
        as(
          "anon",
          null,
          `select json_build_object('count', max(review_count), 'average', max(average_rating), 'rows', count(*))::text from public.public_attorney_reviews('${world.ada.profile}');`,
        ),
      );
      assert.deepEqual(reference, { count: 2, average: 4.5, rows: 2 });
      assert.deepEqual(
        ratings(world.A, ids([world.ada.profile]), "authenticated"),
        answer,
      );
      assert.deepEqual(ratings(world.C, ids([world.ada.profile])), []);
      assert.deepEqual(ratings(world.A, "array[]::uuid[]"), []);
      assert.deepEqual(
        ratings(world.A, ids(Array.from({ length: 21 }, () => uid()))),
        [],
      );
      assert.deepEqual(
        ratings(world.A, ids([world.ada.profile, world.ada.profile])),
        [],
      );
      assert.deepEqual(ratings(world.A, ids([world.ada.profile, null])), []);
      assert.deepEqual(ratings(null, ids([world.ada.profile])), []);
      assert.deepEqual(ratings(world.A, "null::uuid[]"), []);
      return answer;
    },
  );
  await check(
    "CARD-3 the card's focus (DEV-001 release 6, pass 17b2): Ada's card answers exactly her current approved practice area in A with the specializations held (an approved one and a selected one needing no approval, by name; not one selected that needs approval, a denied one or an inactive one), not the area whose membership ended, exactly as public_attorney_practice_areas answers them; Bo's focus (no approved area) is empty; anon and authenticated read the same; nothing is written",
    () => {
      const before = evidenceCounts();
      // DEV-001 release 6 staging fixes (D-B): an attorney who can be booked
      // now holds an approved practice area there (Gil is booked above), so
      // the empty focus is read on Bo, listed in A with no approved area.
      const cards = new Map(
        cardDetails(world.A, [world.ada.profile, world.bo.profile]).map((c) => [
          c.attorney_id,
          c,
        ]),
      );
      const ada = cards.get(world.ada.profile);
      const bo = cards.get(world.bo.profile);
      assert.deepEqual(ada.focus, [
        {
          practice_area: "Synthetic Housing",
          specializations: ["Synthetic deposits", "Synthetic repairs"],
        },
      ]);
      assert.deepEqual(bo.focus, []);
      const profileAreas = JSON.parse(
        as(
          "anon",
          null,
          `select coalesce(json_agg(json_build_object('practice_area', p.practice_area_name, 'specializations', p.subcategory_names)), '[]')::text from public.public_attorney_practice_areas('${world.ada.profile}', '${world.A}') p;`,
        ),
      );
      assert.deepEqual(ada.focus, profileAreas);
      const signed = JSON.parse(
        as(
          "authenticated",
          world.client.auth,
          `select coalesce(json_agg(c.focus), '[]')::text from public.public_directory_card_details('${world.A}', array['${world.ada.profile}']::uuid[]) c;`,
        ),
      );
      assert.deepEqual(signed, [ada.focus]);
      assert.deepEqual(evidenceCounts(), before);
      return ada.focus;
    },
  );
}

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
    await startChecks();
    await referralChecks();
    await cardChecks();
    await refusalChecks();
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
