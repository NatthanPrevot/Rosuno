// DEV-001 disposable PostgreSQL proof: the directory refinements of
// migration 20261204010000_dev_001_discovery_refinements (PASS6-SPEC §2.4 with
// the integrator's decisions J-3 and J-4): the client's offer refinements
// (offered type, length and a listed-price ceiling) through
// discovery_presented_set_filtered, public_attorney_directory_filtered and
// referral_create_filtered; the menus' choices
// (public_discovery_offer_options) and the cards' offers and next window
// (public_directory_card_details); and the three functions replaced forward
// as exact wrappers. Explicitly invoked only:
//
//   node apps/web/tests/dev-001-discovery-filters-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54403). The roles anon,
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
// Every account, profile, licence, offer, practice area, Intake and policy
// version is synthetic test data created by the owner role in this
// disposable cluster. Request sessions are modelled as PostgREST sets them
// from a verified JWT (clients at aal1 unless a probe says otherwise).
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
import { bookingMatterSqlIfIds } from "./booking-matter-fixture.mjs";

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
const PORT = 54403;
const DB = "rosuno_dev001_discovery_filters_proof";
const BASE_DB = "rosuno_dev001_discovery_filters_proof_base";
const INVENTORY_DB = "rosuno_dev001_discovery_filters_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261203050000_dev_001_attorney_profile_photos.sql";
const OWN_MIGRATION = "20261204010000_dev_001_discovery_refinements.sql";
const OWN_SHA256 =
  "ea4e2eac86c40e1ba4f85876bb71ac9a3247c780d59aad8e3c29cb2c78695097";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof: "DEV-001 directory refinements, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-discovery-filters-db-proof-"),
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
    "the discovery refinements migration directly follows the attorney photo migration",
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
  assert.equal(row.sequence, 89);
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
    process.stderr.write(`[dev-001-discovery-filters-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-discovery-filters-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration, attorneys and clients (test data only)
// ---------------------------------------------------------------------------

const world = { ordinals: new Map() };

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

const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: 900,
  scheduled_request_response_window_seconds: 3600,
});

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
  permitted_durations_minutes: [30, 60],
  permitted_modalities: [VIDEO, AUDIO],
});

let licenceNumber = 0;

function licence(profile, jurisdiction) {
  licenceNumber += 1;
  const id = uid();
  const evidence = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${id}', '${profile}', '${jurisdiction}', 'SYN-DF-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
     insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
       values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
     insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${id}');`,
  );
}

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

// One synthetic attorney: an approved profile, a licence with fresh
// evidence in each jurisdiction, all-day availability (AVAILABILITY_ZONE)
// unless asked otherwise, an optional Instant intent, practice-area
// memberships, and the given offers ({ modality, duration, price, currency,
// withdrawn }).
function attorney({
  name,
  jurisdictions,
  offers = [],
  available = true,
  live = false,
  areas = [],
  years = 7,
}) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, ${years === null ? "null" : years}); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licence(profile, jurisdiction);
    for (const area of areas) {
      sql(
        `insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${profile}', '${jurisdiction}', '${area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
      );
    }
  }
  if (available) {
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      sql(
        `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
         values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
      );
    }
  }
  if (live) {
    const session = uid();
    sql(
      `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
       insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
         values ('${profile}', '${session}', now(), now() + interval '2 hours');`,
    );
  }
  const lawyer = { ...account, profile, name, offers: [] };
  for (const o of offers) {
    const id = sql(
      `insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', ${lit(o.modality)}, ${o.duration}, ${o.price}, ${lit(o.currency ?? "XTS")}) returning id;`,
    );
    if (o.withdrawn) {
      sql(
        `update public.attorney_consultation_offers set withdrawn_at = clock_timestamp() where id = '${id}';`,
      );
    }
    lawyer.offers.push({ ...o, id });
  }
  return lawyer;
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

function seed() {
  world.staff = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  policy("bookability", null, { presence_window_seconds: 600 });
  world.platform = policy("fee", null, PLATFORM);
  world.area = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${world.area}', 'syn_df_area', 'Synthetic DF area', true);`,
  );
  // A: fully configured. N: no fee policy. W: on the waitlist.
  world.A = newJurisdiction("SYN_DF_A");
  world.N = newJurisdiction("SYN_DF_N");
  world.W = newJurisdiction("SYN_DF_W");
  for (const id of [world.A, world.N, world.W]) {
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, SCHEDULING);
    policy("referral", id, { outcome_codes: ["synthetic_closed"] });
  }
  policy("fee", world.A, FEE);
  policy("fee", world.W, FEE);
  const A = [world.A];
  // The named attorneys of the refinement checks (names in mixed case so
  // the canonical order is visible).
  const named = [
    [
      "alba Synthetic",
      [{ modality: VIDEO, duration: 30, price: 5000 }],
      { live: true },
    ],
    [
      "Bram Synthetic",
      [{ modality: VIDEO, duration: 60, price: 9000 }],
      { areas: [world.area] },
    ],
    [
      "cleo Synthetic",
      [{ modality: AUDIO, duration: 30, price: 15000 }],
      { live: true, areas: [world.area] },
    ],
    ["Dov Synthetic", [{ modality: AUDIO, duration: 60, price: 20000 }], {}],
    [
      "eve Synthetic",
      [{ modality: VIDEO, duration: 30, price: 15001 }],
      { years: null },
    ],
    ["Finn Synthetic", [], { available: false, live: true }],
    [
      "gale Synthetic",
      [{ modality: VIDEO, duration: 30, price: 5000, withdrawn: true }],
      {},
    ],
    [
      "Hugo Synthetic",
      [{ modality: VIDEO, duration: 30, price: 5000, currency: "XXX" }],
      {},
    ],
    [
      "iris Synthetic",
      [{ modality: "synthetic_chat", duration: 30, price: 5000 }],
      {},
    ],
    ["Jude Synthetic", [{ modality: VIDEO, duration: 90, price: 5000 }], {}],
    ["kai Synthetic", [{ modality: VIDEO, duration: 30, price: 500 }], {}],
    [
      "Lena Synthetic",
      [
        { modality: VIDEO, duration: 30, price: 5000 },
        { modality: AUDIO, duration: 60, price: 12000 },
      ],
      { live: true, areas: [world.area] },
    ],
  ];
  world.named = {};
  for (const [name, offers, options] of named) {
    world.named[name.split(" ")[0].toLowerCase()] = attorney({
      name,
      jurisdictions: A,
      offers,
      ...options,
    });
  }
  // Twenty more with one ordinary offer, so a refined list has a second page.
  world.bulk = [];
  for (let n = 1; n <= 20; n += 1) {
    world.bulk.push(
      attorney({
        name: `Mira Synthetic ${String(n).padStart(2, "0")}`,
        jurisdictions: A,
        offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
      }),
    );
  }
  // Listed in A and W (W is on the waitlist), and one not listed in A.
  world.both = attorney({
    name: "Noor Synthetic",
    jurisdictions: [world.A, world.W],
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
  });
  world.suspended = attorney({
    name: "Otto Synthetic",
    jurisdictions: A,
    offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
  });
  sql(
    `update public.attorney_profiles set profile_state = 'suspended' where id = '${world.suspended.profile}';`,
  );
  // N lists two attorneys (no fee policy there).
  world.inN = [
    attorney({
      name: "Pia Synthetic",
      jurisdictions: [world.N],
      offers: [{ modality: VIDEO, duration: 30, price: 5000 }],
    }),
  ];
  sql(
    `update public.jurisdictions set lifecycle_state = 'waitlist' where id = '${world.W}';`,
  );
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const REFINEMENTS = (r = {}) =>
  `${lit(r.modality ?? null)}, ${r.duration === undefined || r.duration === null ? "null" : r.duration}, ${r.price === undefined || r.price === null ? "null" : r.price}`;

// The presented set as the owner reads it (internal functions).
function presented(jurisdiction, area, availability, refinements = null) {
  const call =
    refinements === null
      ? `public.discovery_presented_set(${lit(jurisdiction)}, ${lit(area)}, ${lit(availability)}, null)`
      : `public.discovery_presented_set_filtered(${lit(jurisdiction)}, ${lit(area)}, ${lit(availability)}, null, ${REFINEMENTS(refinements)})`;
  const text = sql(
    `select coalesce(json_agg(to_jsonb(s))::text, '[]') from (select * from ${call}) as s;`,
  );
  return JSON.parse(text);
}

function listedIds(rows) {
  return rows
    .filter((r) => r.display_position !== null)
    .sort((a, b) => a.display_position - b.display_position)
    .map((r) => r.attorney_id);
}

function directory(
  jurisdiction,
  area,
  availability,
  page,
  refinements = null,
  role = "anon",
) {
  const call =
    refinements === null
      ? `public.public_attorney_directory(${lit(jurisdiction)}, ${lit(area)}, ${lit(availability)}, ${page})`
      : `public.public_attorney_directory_filtered(${lit(jurisdiction)}, ${lit(area)}, ${lit(availability)}, ${page}, ${REFINEMENTS(refinements)})`;
  return rowsAs(
    role,
    role === "anon" ? null : world.reader.auth,
    `select row_to_json(d)::text from ${call} d;`,
  ).map((line) => JSON.parse(line));
}

function publicOffers(attorneyId, jurisdiction) {
  return rowsAs(
    "anon",
    null,
    `select row_to_json(o)::text from public.public_attorney_offers(${lit(attorneyId)}, ${lit(jurisdiction)}) o;`,
  ).map((line) => JSON.parse(line));
}

function cardDetails(jurisdiction, ids, role = "anon", options = {}) {
  const array =
    ids === null
      ? "null::uuid[]"
      : `array[${ids.map((id) => (id === null ? "null" : `${lit(id)}::uuid`)).join(", ")}]::uuid[]`;
  return rowsAs(
    role,
    role === "anon" ? null : world.reader.auth,
    `select row_to_json(c)::text from public.public_directory_card_details(${lit(jurisdiction)}, ${array}) c;`,
    options,
  ).map((line) => JSON.parse(line));
}

function offerOptions(jurisdiction, role = "anon", options = {}) {
  return rowsAs(
    role,
    role === "anon" ? null : world.reader.auth,
    `select o.option_kind || ':' || o.value from public.public_discovery_offer_options(${lit(jurisdiction)}) o;`,
    options,
  );
}

// DEV-001 release 6 staging fixes (D-B): the legal matter is in a practice
// area the attorney is approved for there (booking-matter-fixture.mjs).
// It answers nothing, so each statement below is built after it.
const matched = (client, lawyer, extra) => {
  sql(
    bookingMatterSqlIfIds(
      client.intake,
      lawyer.profile,
      extra.jurisdiction ?? world.A,
    ),
  );
};

const FILTERED = (client, lawyer, r, extra = {}) =>
  matched(client, lawyer, extra) ??
  `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create_filtered(${lit(client.intake)}, ${lit(lawyer.profile)}, ${lit(extra.jurisdiction ?? world.A)}, ${lit(extra.area ?? null)}, ${lit(extra.path ?? "scheduled")}, ${lit(extra.availability ?? "any")}, ${extra.page ?? 1}, ${REFINEMENTS(r)});`;

const UNFILTERED = (client, lawyer, extra = {}) =>
  matched(client, lawyer, extra) ??
  `select outcome || '|' || coalesce(referral_id::text, '') from public.referral_create(${lit(client.intake)}, ${lit(lawyer.profile)}, ${lit(extra.jurisdiction ?? world.A)}, ${lit(extra.area ?? null)}, ${lit(extra.path ?? "scheduled")}, ${lit(extra.availability ?? "any")}, ${extra.page ?? 1});`;

function select(client, statement) {
  const line = as("authenticated", client.auth, statement, { aal: "aal1" });
  const [outcome, referral] = line.split("|");
  return { outcome, referral: referral || null, line };
}

function presentationRows(referral) {
  return JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('attorney', attorney_id, 'position', display_position, 'actor', narrowing_actor, 'client', client_filter_context, 'platform', platform_presentation_filter_context) order by display_position)::text, '[]') from public.referral_presentations where referral_id = '${referral}';`,
    ),
  );
}

const EVIDENCE = Object.freeze([
  "referrals",
  "referral_presentations",
  "referral_eligible_pool_entries",
  "eligibility_evaluations",
  "bookability_evaluations",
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

// The publicly visible offers of an attorney in A, as the refinement rule
// reads them (public_attorney_offers is the reference).
function passesInJs(offers, r) {
  return offers.some(
    (o) =>
      (r.modality === undefined ||
        r.modality === null ||
        o.modality === r.modality) &&
      (r.duration === undefined ||
        r.duration === null ||
        o.duration_minutes === r.duration) &&
      (r.price === undefined ||
        r.price === null ||
        o.listed_price_minor <= r.price),
  );
}

// A small deterministic generator for the property check.
function generator(seedValue) {
  let x = seedValue >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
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
  "create function public.discovery_offer_passes( p_attorney uuid, p_jurisdiction uuid, p_currency text, p_platform jsonb, p_modality text, p_duration integer, p_max_price bigint, p_now timestamptz ) … as <body>",
  "create function public.discovery_attorney_listed(p_attorney uuid, p_jurisdiction uuid) … as <body>",
  "create function public.discovery_presented_set_filtered( p_jurisdiction uuid, p_practice_area uuid, p_availability text, p_referral uuid, p_modality text, p_duration_minutes integer, p_max_listed_price_minor bigint ) … as <body>",
  "create or replace function public.discovery_presented_set( p_jurisdiction uuid, p_practice_area uuid, p_availability text, p_referral uuid ) … as <body>",
  "create function public.public_attorney_directory_filtered( p_jurisdiction_id uuid, p_practice_area_id uuid, p_availability text, p_page integer, p_modality text, p_duration_minutes integer, p_max_listed_price_minor bigint ) … as <body>",
  "create or replace function public.public_attorney_directory( p_jurisdiction_id uuid, p_practice_area_id uuid, p_availability text, p_page integer ) … as <body>",
  "create function public.public_discovery_offer_options(p_jurisdiction_id uuid) … as <body>",
  "create function public.public_directory_card_details(p_jurisdiction_id uuid, p_attorney_ids uuid[]) … as <body>",
  "create function public.referral_create_filtered( p_intake_id uuid, p_attorney_id uuid, p_jurisdiction_id uuid, p_practice_area_id uuid, p_path text, p_availability_filter text, p_page integer, p_modality text, p_duration_minutes integer, p_max_listed_price_minor bigint ) … as <body>",
  "create or replace function public.referral_create( p_intake_id uuid, p_attorney_id uuid, p_jurisdiction_id uuid, p_practice_area_id uuid, p_path text, p_availability_filter text, p_page integer ) … as <body>",
  "revoke all on function public.discovery_offer_passes(uuid, uuid, text, jsonb, text, integer, bigint, timestamptz) from public, anon, authenticated, service_role",
  "revoke all on function public.discovery_attorney_listed(uuid, uuid) from public, anon, authenticated, service_role",
  "revoke all on function public.discovery_presented_set_filtered(uuid, uuid, text, uuid, text, integer, bigint) from public, anon, authenticated, service_role",
  "revoke all on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint) from public, anon, authenticated, service_role",
  "grant execute on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint) to anon, authenticated",
  "revoke all on function public.public_discovery_offer_options(uuid) from public, anon, authenticated, service_role",
  "grant execute on function public.public_discovery_offer_options(uuid) to anon, authenticated",
  "revoke all on function public.public_directory_card_details(uuid, uuid[]) from public, anon, authenticated, service_role",
  "grant execute on function public.public_directory_card_details(uuid, uuid[]) to anon, authenticated",
  "revoke all on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint) from public, anon, authenticated, service_role",
  "grant execute on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint) to authenticated",
  "comment on function public.discovery_offer_passes(uuid, uuid, text, jsonb, text, integer, bigint, timestamptz) is <text>",
  "comment on function public.discovery_attorney_listed(uuid, uuid) is <text>",
  "comment on function public.discovery_presented_set_filtered(uuid, uuid, text, uuid, text, integer, bigint) is <text>",
  "comment on function public.public_attorney_directory_filtered(uuid, uuid, text, integer, text, integer, bigint) is <text>",
  "comment on function public.public_discovery_offer_options(uuid) is <text>",
  "comment on function public.public_directory_card_details(uuid, uuid[]) is <text>",
  "comment on function public.referral_create_filtered(uuid, uuid, uuid, uuid, text, text, integer, text, integer, bigint) is <text>",
]);

const NEW_FUNCTIONS = Object.freeze(
  [
    "discovery_attorney_listed(uuid,uuid)",
    "discovery_offer_passes(uuid,uuid,text,jsonb,text,integer,bigint,timestamp with time zone)",
    "discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint)",
    "public_attorney_directory_filtered(uuid,uuid,text,integer,text,integer,bigint)",
    "public_directory_card_details(uuid,uuid[])",
    "public_discovery_offer_options(uuid)",
    "referral_create_filtered(uuid,uuid,uuid,uuid,text,text,integer,text,integer,bigint)",
  ].sort(),
);
const REPLACED_FUNCTIONS = Object.freeze(
  [
    "discovery_presented_set(uuid,uuid,text,uuid)",
    "public_attorney_directory(uuid,uuid,text,integer)",
    "referral_create(uuid,uuid,uuid,uuid,text,text,integer)",
  ].sort(),
);
const PROPERTIES = (fn) =>
  sql(
    `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
    INVENTORY_DB,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the discovery refinements migration follows the attorney photo migration, its bytes are the pinned bytes, it is registered as sequence 89 (the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly the seven function creations, the three forward replacements, their revokes and grants, and their comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 10);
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
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the seven new functions (the three internal helpers executable by no API role; the three public reads stable definers executable by anon and authenticated; referral_create_filtered a volatile definer with lock_timeout executable by authenticated only) and the three replaced bodies, whose signatures, results, volatility, security mode, search_path, owner, privileges and comments are unchanged; no relation, column, constraint, index, trigger, policy, type, view, capability, policy type or table grant changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "function_bodies") {
          assert.deepEqual(
            namesOf(delta.added),
            [...NEW_FUNCTIONS, ...REPLACED_FUNCTIONS].sort(),
            name,
          );
          assert.deepEqual(namesOf(delta.removed), REPLACED_FUNCTIONS, name);
        } else if (name.startsWith("function_")) {
          assert.deepEqual(namesOf(delta.added), NEW_FUNCTIONS, name);
          assert.deepEqual(delta.removed, [], name);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      const config = "search_path=pg_catalog, pg_temp";
      for (const fn of [
        "discovery_attorney_listed(uuid,uuid)",
        "discovery_offer_passes(uuid,uuid,text,jsonb,text,integer,bigint,timestamp with time zone)",
        "discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint)",
      ]) {
        assert.equal(
          PROPERTIES(fn),
          `s:false:${config}:postgres:postgres=X/postgres`,
          fn,
        );
      }
      for (const fn of [
        "public_attorney_directory_filtered(uuid,uuid,text,integer,text,integer,bigint)",
        "public_directory_card_details(uuid,uuid[])",
        "public_discovery_offer_options(uuid)",
      ]) {
        assert.equal(
          PROPERTIES(fn),
          `s:true:${config}:postgres:postgres=X/postgres;anon=X/postgres;authenticated=X/postgres`,
          fn,
        );
      }
      assert.equal(
        PROPERTIES(
          "referral_create_filtered(uuid,uuid,uuid,uuid,text,text,integer,text,integer,bigint)",
        ),
        `v:true:${config};lock_timeout=3s:postgres:postgres=X/postgres;authenticated=X/postgres`,
      );
      return {
        added: NEW_FUNCTIONS,
        replaced: REPLACED_FUNCTIONS,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// DF: parity, refinements, the record, malformed input, visibility, cards,
// options and privileges
// ---------------------------------------------------------------------------

async function parityChecks() {
  await check(
    "DF-1 parity: discovery_presented_set equals discovery_presented_set_filtered with null refinements row for row (all ten columns, the order included), public_attorney_directory equals public_attorney_directory_filtered with null refinements for every page, and referral_create and referral_create_filtered with null refinements write identical presentation rows and contexts (the S5 shape: no refinements key, platform or client actor as before)",
    () => {
      const cases = [];
      for (const area of [null, world.area]) {
        for (const availability of ["any", "instant", "scheduled"]) {
          const plain = presented(world.A, area, availability);
          const filtered = presented(world.A, area, availability, {});
          assert.deepEqual(
            filtered.map(({ passes_offer, ...rest }) => {
              assert.equal(passes_offer, true);
              return rest;
            }),
            plain,
            `${area} ${availability}`,
          );
          for (const page of [1, 2, 3]) {
            assert.deepEqual(
              directory(world.A, area, availability, page, {}),
              directory(world.A, area, availability, page),
              `${area} ${availability} ${page}`,
            );
          }
          cases.push([
            area === null ? "none" : "area",
            availability,
            listedIds(plain).length,
          ]);
        }
      }
      const lawyer = world.named.cleo;
      const first = newClient();
      const second = newClient();
      for (const availability of ["any", "instant"]) {
        const extra = { availability, area: world.area, path: "instant" };
        const a = select(first, UNFILTERED(first, lawyer, extra));
        const b = select(second, FILTERED(second, lawyer, {}, extra));
        assert.equal(a.outcome, "created", a.line);
        assert.equal(b.outcome, "created", b.line);
        const ra = presentationRows(a.referral);
        const rb = presentationRows(b.referral);
        assert.deepEqual(rb, ra);
        assert.ok(ra.length > 0);
        for (const row of ra) {
          assert.equal(row.actor, "client");
          assert.deepEqual(Object.keys(row.client).sort(), [
            "availability",
            "jurisdiction_id",
            "practice_area_id",
            "remaining_after",
          ]);
          assert.deepEqual(Object.keys(row.client.remaining_after).sort(), [
            "availability",
            "practice_area",
          ]);
        }
      }
      const plainSelection = select(
        first,
        UNFILTERED(first, world.named.alba, { path: "instant" }),
      );
      const plainFiltered = select(
        second,
        FILTERED(second, world.named.alba, {}, { path: "instant" }),
      );
      assert.equal(plainSelection.outcome, "created");
      assert.equal(plainFiltered.outcome, "created");
      const pa = presentationRows(plainSelection.referral);
      assert.deepEqual(presentationRows(plainFiltered.referral), pa);
      assert.ok(pa.every((row) => row.actor === "platform"));
      return { cases, presented_rows: pa.length };
    },
  );
}

async function refinementChecks() {
  const visible = new Map();
  for (const lawyer of [
    ...Object.values(world.named),
    ...world.bulk,
    world.both,
  ]) {
    visible.set(lawyer.profile, publicOffers(lawyer.profile, world.A));
  }
  await check(
    "DF-2 each refinement narrows to exactly the attorneys with a visible matching offer (type, length, price with equality at the ceiling passing), positions stay contiguous 1..n in the canonical order, and for 50 generated combinations of refinements, availability and practice area the filtered order equals the unfiltered order restricted to the survivors",
    () => {
      const byName = (key) => world.named[key].profile;
      const listed = (r, availability = "any", area = null) =>
        listedIds(presented(world.A, area, availability, r));
      const has = (ids, key) => ids.includes(byName(key));
      const video = listed({ modality: VIDEO });
      assert.ok(has(video, "alba") && has(video, "bram") && has(video, "eve"));
      assert.ok(!has(video, "cleo") && !has(video, "dov"));
      // Withdrawn, another currency, an unpermitted modality or duration and
      // an unpriced (price_not_permitted) offer never count.
      for (const key of ["gale", "hugo", "iris", "jude", "kai", "finn"]) {
        assert.ok(!has(video, key), key);
      }
      const sixty = listed({ duration: 60 });
      assert.deepEqual(
        sixty.filter((id) =>
          Object.values(world.named).some((l) => l.profile === id),
        ),
        [byName("bram"), byName("dov"), byName("lena")],
      );
      const ceiling = listed({ price: 15000 });
      assert.ok(has(ceiling, "cleo"), "equality at the ceiling passes");
      assert.ok(!has(ceiling, "eve") && !has(ceiling, "dov"));
      const combined = listed({ modality: AUDIO, duration: 60, price: 12000 });
      assert.deepEqual(combined, [byName("lena")]);
      const rows = presented(world.A, null, "any", { modality: VIDEO });
      const positions = rows
        .filter((r) => r.display_position !== null)
        .map((r) => r.display_position)
        .sort((a, b) => a - b);
      assert.deepEqual(
        positions,
        positions.map((_, index) => index + 1),
      );
      // Every survivor has a visible matching offer and every non-survivor
      // that passes the other filters has none.
      for (const row of rows) {
        const offers = visible.get(row.attorney_id) ?? [];
        assert.equal(
          row.passes_offer,
          passesInJs(offers, { modality: VIDEO }),
          row.display_name,
        );
      }
      const next = generator(20261204);
      const pick = (list) => list[Math.floor(next() * list.length)];
      const combinations = [];
      for (let n = 0; n < 50; n += 1) {
        const r = {
          modality: pick([null, VIDEO, AUDIO]),
          duration: pick([null, 30, 60]),
          price: pick([null, 5000, 9000, 12000, 15000, 20000]),
        };
        if (r.modality === null && r.duration === null && r.price === null) {
          r.price = 15000;
        }
        const availability = pick(["any", "instant", "scheduled"]);
        const area = pick([null, world.area]);
        const base = presented(world.A, area, availability);
        const filtered = presented(world.A, area, availability, r);
        const survivors = new Set(
          filtered
            .filter((x) => x.display_position !== null)
            .map((x) => x.attorney_id),
        );
        const expectedOrder = listedIds(base).filter((id) => survivors.has(id));
        assert.deepEqual(listedIds(filtered), expectedOrder, JSON.stringify(r));
        for (const x of filtered) {
          if (
            x.presentable &&
            x.passes_practice_area &&
            x.passes_availability
          ) {
            assert.equal(
              x.passes_offer,
              passesInJs(visible.get(x.attorney_id) ?? [], r),
              `${x.display_name} ${JSON.stringify(r)}`,
            );
          }
        }
        combinations.push(expectedOrder.length);
      }
      const startedAt = Date.now();
      directory(world.A, null, "any", 1, {
        modality: VIDEO,
        duration: 30,
        price: 15000,
      });
      return {
        video: video.length,
        combinations,
        refined_directory_ms: Date.now() - startedAt,
      };
    },
  );
  await check(
    "DF-3 a selection with refinements records them: the context holds the refinements (with the fee currency for a price), remaining_after.offer and the client as the narrowing actor; an attorney failing a refinement is not_available and nothing of the attempt is written; a selection from page 2 of a refined list is created",
    () => {
      const client = newClient();
      const r = { modality: VIDEO, duration: 30, price: 15000 };
      const made = select(
        client,
        FILTERED(client, world.named.alba, r, { path: "instant" }),
      );
      assert.equal(made.outcome, "created", made.line);
      const rows = presentationRows(made.referral);
      assert.ok(rows.length > 0);
      const survivors = listedIds(presented(world.A, null, "any", r));
      for (const row of rows) {
        assert.equal(row.actor, "client");
        assert.deepEqual(row.client.refinements, {
          modality: VIDEO,
          duration_minutes: 30,
          max_listed_price_minor: 15000,
          currency_code: "XTS",
        });
        assert.deepEqual(Object.keys(row.client.remaining_after).sort(), [
          "availability",
          "offer",
          "practice_area",
        ]);
        assert.equal(row.client.remaining_after.offer, survivors.length);
        assert.equal(row.client.availability, "any");
      }
      const typeOnly = newClient();
      const typed = select(
        typeOnly,
        FILTERED(
          typeOnly,
          world.named.cleo,
          { modality: AUDIO },
          { path: "instant" },
        ),
      );
      assert.equal(typed.outcome, "created", typed.line);
      assert.deepEqual(presentationRows(typed.referral)[0].client.refinements, {
        modality: AUDIO,
      });
      const before = evidenceCounts();
      const refusedClient = newClient();
      const refusedSelection = select(
        refusedClient,
        FILTERED(
          refusedClient,
          world.named.dov,
          { modality: VIDEO },
          { path: "scheduled" },
        ),
      );
      assert.equal(
        refusedSelection.outcome,
        "not_available",
        refusedSelection.line,
      );
      assert.deepEqual(evidenceCounts(), before);
      // Page 2 of the video, 30-minute list.
      const refined = { modality: VIDEO, duration: 30 };
      const pageTwo = directory(world.A, null, "any", 2, refined);
      assert.ok(pageTwo.length > 0, "a second page exists");
      const pageClient = newClient();
      const fromPageTwo = select(
        pageClient,
        FILTERED(pageClient, { profile: pageTwo[0].attorney_id }, refined, {
          page: 2,
          path: "scheduled",
        }),
      );
      assert.equal(fromPageTwo.outcome, "created", fromPageTwo.line);
      const pageRows = presentationRows(fromPageTwo.referral);
      assert.deepEqual(
        pageRows.map((row) => row.attorney),
        pageTwo.map((row) => row.attorney_id),
      );
      assert.equal(pageRows[0].platform.page, 2);
      return { presented: rows.length, page_two: pageRows.length };
    },
  );
}

async function malformedChecks() {
  await check(
    "DF-4 malformed refinements present nobody and answer invalid; a modality or duration the platform does not permit, and a jurisdiction without a fee policy, present nobody and answer not_available (never a broader list); without refinements that jurisdiction still lists",
    () => {
      const client = newClient();
      const lawyer = world.named.alba;
      for (const r of [
        { modality: "Synthetic_Video" },
        { modality: "x" },
        { modality: "synthetic video" },
        { duration: 0 },
        { duration: 1441 },
        { price: 0 },
        { price: 1000000000001 },
      ]) {
        assert.deepEqual(
          presented(world.A, null, "any", r),
          [],
          JSON.stringify(r),
        );
        assert.deepEqual(
          directory(world.A, null, "any", 1, r),
          [],
          JSON.stringify(r),
        );
        assert.equal(
          select(client, FILTERED(client, lawyer, r)).outcome,
          "invalid",
          JSON.stringify(r),
        );
      }
      for (const r of [{ modality: "synthetic_chat" }, { duration: 90 }]) {
        assert.deepEqual(
          presented(world.A, null, "any", r),
          [],
          JSON.stringify(r),
        );
        assert.equal(
          select(client, FILTERED(client, lawyer, r)).outcome,
          "not_available",
          JSON.stringify(r),
        );
      }
      assert.ok(listedIds(presented(world.N, null, "any")).length > 0);
      assert.deepEqual(presented(world.N, null, "any", { price: 15000 }), []);
      assert.equal(
        select(
          client,
          FILTERED(
            client,
            world.inN[0],
            { price: 15000 },
            { jurisdiction: world.N },
          ),
        ).outcome,
        "not_available",
      );
      return { refused: 9 };
    },
  );
}

async function visibilityChecks() {
  await check(
    "DF-5 offer visibility: for every attorney and every single refinement, discovery_offer_passes answers exactly whether public_attorney_offers shows a matching offer (withdrawn offers, another currency, an unpermitted modality or duration and an unpriced offer are ignored alike)",
    () => {
      const platform = sql(
        "select parameters::text from public.policy_versions where policy_type_code = 'fee' and jurisdiction_id is null;",
      );
      let compared = 0;
      for (const lawyer of [
        ...Object.values(world.named),
        world.both,
        world.bulk[0],
      ]) {
        const offers = publicOffers(lawyer.profile, world.A);
        for (const r of [
          { modality: VIDEO },
          { modality: AUDIO },
          { duration: 30 },
          { duration: 60 },
          { price: 5000 },
          { price: 15000 },
          { price: 20000 },
        ]) {
          const answer = sql(
            `select public.discovery_offer_passes('${lawyer.profile}', '${world.A}', 'XTS', ${lit(platform)}::jsonb, ${REFINEMENTS(r)}, clock_timestamp());`,
          );
          assert.equal(
            answer === "t",
            passesInJs(offers, r),
            `${lawyer.name} ${JSON.stringify(r)}`,
          );
          compared += 1;
        }
      }
      assert.deepEqual(publicOffers(world.named.gale.profile, world.A), []);
      assert.deepEqual(publicOffers(world.named.kai.profile, world.A), []);
      return { compared };
    },
  );
}

async function cardChecks() {
  await check(
    "DF-6 card details: for listed attorneys in the order given, the offers equal public_attorney_offers and the next window is the first bookable start at or after the profile's first upcoming window (DEV-001 release 6: the half-hour grid); unlisted (suspended), waitlisted and unknown ids are omitted alike; 21 ids, a null id, a duplicate or an empty list answer nothing",
    () => {
      const ids = [
        world.named.lena.profile,
        world.named.finn.profile,
        world.suspended.profile,
        uid(),
        world.named.alba.profile,
      ];
      const rows = cardDetails(world.A, ids);
      assert.deepEqual(
        rows.map((r) => r.attorney_id),
        [
          world.named.lena.profile,
          world.named.finn.profile,
          world.named.alba.profile,
        ],
      );
      for (const row of rows) {
        assert.deepEqual(row.offers, publicOffers(row.attorney_id, world.A));
        const profile = JSON.parse(
          rowsAs(
            "anon",
            null,
            `select row_to_json(p)::text from public.public_attorney_profile('${row.attorney_id}', '${world.A}') p;`,
          )[0],
        );
        const first = profile.upcoming_windows[0]?.starts_at ?? null;
        // The first window starts at the minimum notice from now, so the
        // two reads (a moment apart) agree within a few seconds.
        // DEV-001 release 6 (pass 17b) re-pin: the later registered public
        // booking starts migration (20261212010000) makes the card's next
        // window the first bookable start: the first half-hour grid instant
        // at or after the profile's first upcoming window start (these
        // attorneys are available all day, so it is that window's start
        // rounded up to the grid, read a moment apart).
        const grid = (t) => Math.ceil(t / 1800000) * 1800000;
        assert.equal(row.next_window_start === null, first === null);
        if (first !== null) {
          const next = ms(row.next_window_start);
          assert.equal(next % 1800000, 0, row.attorney_id);
          assert.ok(
            next === grid(ms(first) - 5000) || next === grid(ms(first) + 5000),
            row.attorney_id,
          );
        }
      }
      assert.equal(
        rows[1].next_window_start,
        null,
        "no availability, no window",
      );
      assert.deepEqual(rows[1].offers, []);
      assert.deepEqual(cardDetails(world.W, [world.both.profile]), []);
      assert.equal(cardDetails(world.A, [world.both.profile]).length, 1);
      const many = [
        ...world.bulk.map((l) => l.profile),
        world.named.alba.profile,
      ];
      assert.equal(many.length, 21);
      assert.deepEqual(cardDetails(world.A, many), []);
      assert.equal(cardDetails(world.A, many.slice(0, 20)).length, 20);
      assert.deepEqual(
        cardDetails(world.A, [world.named.alba.profile, null]),
        [],
      );
      assert.deepEqual(
        cardDetails(world.A, [
          world.named.alba.profile,
          world.named.alba.profile,
        ]),
        [],
      );
      assert.deepEqual(cardDetails(world.A, []), []);
      assert.deepEqual(cardDetails(world.A, null), []);
      assert.deepEqual(cardDetails(null, [world.named.alba.profile]), []);
      return { rows: rows.length };
    },
  );
  await check(
    "DF-7 options: for a listed jurisdiction with both policies, exactly the fee currency, the permitted modalities by code and the permitted durations ascending; nothing for a jurisdiction without a fee policy, a waitlisted one, an unknown one or null",
    () => {
      assert.deepEqual(offerOptions(world.A), [
        "currency:XTS",
        `modality:${AUDIO}`,
        `modality:${VIDEO}`,
        "duration:30",
        "duration:60",
      ]);
      for (const j of [world.N, world.W, uid(), null]) {
        assert.deepEqual(offerOptions(j), [], String(j));
      }
    },
  );
}

async function privilegeChecks() {
  await check(
    "DF-N anon and authenticated (aal1 or aal2 alike) execute the three public reads; anon and service_role cannot execute referral_create_filtered (42501); no API role can execute the three internal helpers (42501)",
    () => {
      world.reader = newAccount();
      for (const options of [{ aal: "aal1" }, { aal: "aal2" }]) {
        assert.deepEqual(
          offerOptions(world.A, "authenticated", options),
          offerOptions(world.A),
        );
        // The window start moves with the clock; the rest is identical.
        const withoutClock = (rows) =>
          rows.map(({ next_window_start, ...rest }) => {
            assert.notEqual(next_window_start, null);
            return rest;
          });
        assert.deepEqual(
          withoutClock(
            cardDetails(
              world.A,
              [world.named.alba.profile],
              "authenticated",
              options,
            ),
          ),
          withoutClock(cardDetails(world.A, [world.named.alba.profile])),
        );
      }
      assert.deepEqual(
        directory(
          world.A,
          null,
          "any",
          1,
          { modality: VIDEO },
          "authenticated",
        ),
        directory(world.A, null, "any", 1, { modality: VIDEO }),
      );
      const client = newClient();
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          as(
            role,
            role === "anon" ? null : client.auth,
            FILTERED(client, world.named.alba, {}),
          ),
          "ERROR 42501",
          role,
        );
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const statement of [
          `select public.discovery_attorney_listed('${world.named.alba.profile}', '${world.A}');`,
          `select public.discovery_offer_passes('${world.named.alba.profile}', '${world.A}', 'XTS', '{}'::jsonb, null, null, null, clock_timestamp());`,
          `select count(*) from public.discovery_presented_set_filtered('${world.A}', null, 'any', null, null, null, null);`,
        ]) {
          assert.equal(
            as(role, role === "anon" ? null : client.auth, statement),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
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
    await parityChecks();
    await refinementChecks();
    await malformedChecks();
    await visibilityChecks();
    await cardChecks();
    await privilegeChecks();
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
