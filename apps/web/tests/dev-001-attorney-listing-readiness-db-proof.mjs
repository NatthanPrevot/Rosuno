// DEV-001 disposable PostgreSQL proof: the attorney's own listing readiness
// (attorney_listing_readiness; release 4: approved attorneys who can switch
// Talk Now on but are not listed).
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-attorney-listing-readiness-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54430). The roles anon,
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
// DEV_001_LISTING_READINESS_REPOSITORY_ROOT to a directory whose
// supabase/migrations holds every committed migration plus the draft; the
// draft must then be the newest file, and its register row is not checked
// (the register is checked when the proof runs in the repository).
//
// Configuration: every policy version is development configuration created by
// the owner role inside this disposable cluster (the synthetic eligibility,
// scheduling, bookability and fee parameters, the XTS test currency and the
// synthetic modality), as in the DEV-001 proofs whose fixtures this proof
// reuses. Every account, licence, evidence item, membership, offer and
// capability grant is synthetic test data, never a product value. The
// licence findings of the defect it replays (a finding recorded with no
// reported status, then one with a qualifying status) are made through the
// real staff command, staff_record_verification_finding.
//
// Request sessions are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (clients at aal1,
// attorneys and staff at aal2 unless a probe says otherwise); anonymous and
// service_role requests run without a subject.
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
const PORT = 54430;
const DB = "rosuno_dev001_listing_readiness_proof";
const BASE_DB = "rosuno_dev001_listing_readiness_proof_base";
const INVENTORY_DB = "rosuno_dev001_listing_readiness_proof_inventory";
const PREPARATION_VARIABLE = "DEV_001_LISTING_READINESS_REPOSITORY_ROOT";
const PREPARATION = process.env[PREPARATION_VARIABLE];
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261208030000_dev_001_attorney_application_history.sql";
const OWN_MIGRATION = "20261209010000_dev_001_attorney_listing_readiness.sql";
const OWN_SHA256 =
  "296e67568c26bfcd24a28c485fc444c7fd2d9e4573a0181d6e71a6202cb6268f";
const OWN_SEQUENCE = 101;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-listing-readiness-proof";
const TMP_PREFIX = "rosuno-dev-001-listing-readiness-db-proof-";

// The one read, its identity arguments and result columns. DEV-001 release 5
// (20261210040000, pass 16a corrections): the read as every migration leaves
// it has one more column, paused (restricted or suspended), after waitlist;
// this migration's own statements (MIG-1) and catalog delta (MIG-2) are
// checked unchanged.
const FUNCTION = "attorney_listing_readiness()";
const RESULT =
  "TABLE(jurisdiction_id uuid, waitlist boolean, paused boolean, listed boolean, name_presentable boolean, assessment text, factors jsonb, practice_areas jsonb, public_offers integer, offered_window boolean)";
const KEYS = Object.freeze([
  "assessment",
  "factors",
  "jurisdiction_id",
  "listed",
  "name_presentable",
  "offered_window",
  "paused",
  "practice_areas",
  "public_offers",
  "waitlist",
]);
const READ_NAMES = Object.freeze(["attorney_listing_readiness"]);

const report = {
  proof: "DEV-001 attorney listing readiness disposable local PostgreSQL proof",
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
// Synthetic seed and call helpers (the DEV-001 proofs' own fixtures)
// ---------------------------------------------------------------------------

const world = { lawyers: 0 };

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

function newJurisdiction(code, lifecycle = "unsupported") {
  const id = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', '${lifecycle}');`,
  );
  return id;
}

// Development configuration created by the owner role in this disposable
// database only: test values, never product values.
function policy(type, jurisdiction, parameters) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', ${lit(type)}, ${lit(jurisdiction)}, null, ${lit(`synthetic-${type}-${id.slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
  return id;
}

const QUALIFYING = "synthetic-active";
const NOT_QUALIFYING = "synthetic-lapsed";
const ELIGIBILITY = Object.freeze({
  schema: "rosuno.attorney_eligibility.v1",
  license: {
    qualifying_reported_statuses: [QUALIFYING],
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
  hold_pre_slot_interval_seconds: 0,
  pending_hold_cap: 500,
  minimum_notice_seconds: 0,
  instant_request_response_window_seconds: 900,
  scheduled_request_response_window_seconds: 3600,
  consultation_join_window_seconds: 600,
  consultation_overrun_seconds: 300,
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

// The synthetic attorneys' availability zone (as in the DEV-001 proofs):
// local midnight falls about twelve hours from now.
const AVAILABILITY_ZONE = (() => {
  const offset = 12 - new Date().getUTCHours();
  return offset === 0
    ? "UTC"
    : offset > 0
      ? `Etc/GMT-${offset}`
      : `Etc/GMT+${-offset}`;
})();

let licenceNumber = 0;

// A licence row in a jurisdiction, with a reported status and, unless
// evidence is false, one fresh evidence item recorded by the seed's staff
// account (owner fixture, as the DEV-001 proofs plant their listed
// attorneys).
function licence(
  profile,
  jurisdiction,
  { status = QUALIFYING, evidence = true } = {},
) {
  licenceNumber += 1;
  const id = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${id}', '${profile}', '${jurisdiction}', 'SYN-DEV001-LR-${String(licenceNumber).padStart(4, "0")}', ${lit(status)});`,
  );
  if (evidence) {
    const item = uid();
    sql(
      `insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${item}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${item}', '${id}');`,
    );
  }
  return id;
}

function attorney({
  name,
  profileState = "approved",
  licences = [],
  hours = true,
  offer = true,
}) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', ${lit(profileState)}, ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  const ids = licences.map(([jurisdiction, options]) =>
    licence(profile, jurisdiction, options),
  );
  if (hours) {
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      sql(
        `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
         values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
      );
    }
  }
  if (offer) {
    sql(
      `insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS');`,
    );
  }
  return { ...account, profile, name, licences: ids };
}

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

function practiceArea(code, name) {
  const id = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${id}', ${lit(code)}, ${lit(name)}, true);`,
  );
  return id;
}

// A membership row (owner fixture): authorised ones are current from a day
// ago.
function membership(who, jurisdiction, area, status) {
  sql(
    `insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${who.profile}', '${jurisdiction}', '${area}', ${lit(status)}, now() - interval '2 days', ${status === "authorised" ? "now() - interval '1 day'" : "null"}, ${status === "authorised" ? "now() - interval '1 day'" : "null"});`,
  );
}

const keysOf = (row) => Object.keys(row).sort().join(",");
const AAL1 = Object.freeze({ aal: "aal1" });

function seed() {
  world.staff = newAccount();
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, PLATFORM);
  world.S = newJurisdiction("SYN_DEV001_LR_S");
  world.T = newJurisdiction("SYN_DEV001_LR_T");
  world.W = newJurisdiction("SYN_DEV001_LR_W", "waitlist");
  world.policies = [];
  for (const id of [world.S, world.T, world.W]) {
    world.policies.push(
      policy("eligibility", id, ELIGIBILITY),
      policy("scheduling", id, SCHEDULING),
      policy("fee", id, FEE()),
    );
  }
  world.verifier = staffWith(["manage_attorney_verification", null]);
  world.plainStaff = staffWith();
  world.client = newAccount();
  sql(
    `insert into public.client_profiles (user_id) values ('${world.client.user}');`,
  );
  world.areaA = practiceArea("syn_lr_a", "Synthetic Alpha Matters");
  world.areaB = practiceArea("syn_lr_b", "Synthetic Beta Matters");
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
  // Every function the migration did not create (attorney_set_instant_intent
  // and discovery_attorney_listed included): its definition, privileges and
  // comment are unchanged.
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
    "MIG-1 the listing readiness migration directly follows the application history migration, its bytes are the pinned bytes, it is registered as sequence 101 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside its function body it holds exactly the creation of the one function, its revocation from public, anon, authenticated and service_role, its grant to authenticated and its comment",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const { literal, statements } = statementsOf(
        fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8"),
      );
      assert.deepEqual(statements, [
        "create function public.attorney_listing_readiness() returns table ( jurisdiction_id uuid, waitlist boolean, listed boolean, name_presentable boolean, assessment text, factors jsonb, practice_areas jsonb, public_offers integer, offered_window boolean ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "revoke all on function public.attorney_listing_readiness() from public, anon, authenticated, service_role",
        "grant execute on function public.attorney_listing_readiness() to authenticated",
        "comment on function public.attorney_listing_readiness() is <comment>",
      ]);
      assert.match(
        literal,
        /^DEV-001 attorney listing readiness \(release 4\): /,
      );
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the migration adds exactly the one function and changes nothing else: every catalog listing (relations, columns with defaults, constraints, indexes, triggers, row policies, types, policy types, capability codes, table grants, default privileges, and every existing function's definition, privileges and comment, attorney_set_instant_intent and discovery_attorney_listed included) equals the catalog before it",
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
    "MIG-3 the read is language sql, stable, security definer with search_path exactly pg_catalog, pg_temp, takes no argument (no actor), has exactly its ten result columns (DEV-001 release 5: paused), is executable by authenticated only (not anon, service_role or public), carries a DEV-001 comment, names every relation and every Rosuno function by schema, takes the listing from discovery_attorney_listed and never names the policy's references, version, label or evidence",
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
      const CTES = new Set(["me", "licensed", "assessed"]);
      const BUILT_INS = new Set(["jsonb_array_elements"]);
      for (const relation of definition.matchAll(
        /\b(?:from|join)\s+(?:lateral\s+)?([a-z_."]+)/gi,
      )) {
        if (CTES.has(relation[1]) || BUILT_INS.has(relation[1])) {
          continue;
        }
        assert.match(relation[1], /^public\./, relation[1]);
      }
      assert.match(definition, /public\.discovery_attorney_listed\(/);
      assert.doesNotMatch(
        definition,
        /policy_references|policy_version_id|version_label|evidence_references|evidence_ids|qualifying/,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// AUTH and DATA: who is answered, and what
// ---------------------------------------------------------------------------

const READ_SQL =
  "select row_to_json(x)::text from public.attorney_listing_readiness() x;";
const readinessOf = (account, options = {}) =>
  rowsAs("authenticated", account.auth, READ_SQL, options).map((r) =>
    JSON.parse(r),
  );
const rowIn = (rows, jurisdiction) =>
  rows.find((row) => row.jurisdiction_id === jurisdiction);
const factorOf = (row, name) => row.factors.find((f) => f.factor === name);
// The directory's own answer for one attorney in one jurisdiction.
const directoryListed = (who, jurisdiction) =>
  sql(
    `select public.discovery_attorney_listed('${who.profile}', '${jurisdiction}')::text;`,
  ) === "true";
const WRITES =
  "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.verification_evidence) || '|' || (select count(*) from public.licenses) || '|' || (select count(*) from public.instant_availability_intents) || '|' || (select count(*) from public.notifications);";

// The real staff command: one licence finding with an optional reported
// status, at the licence's current version.
function licenceFinding(staff, licenceId, observedStatus) {
  const updated = sql(
    `select to_json(updated_at)#>>'{}' from public.licenses where id = '${licenceId}';`,
  );
  return as(
    "authenticated",
    staff.auth,
    `select public.staff_record_verification_finding(null, 'license', ${lit(licenceId)}, ${lit(updated)}::timestamptz, 'synthetic register', null, 'synthetic entry', now() - interval '1 minute', 'synthetic lookup', 'synthetic evidence', null, false, ${lit(observedStatus)}, null, null);`,
  );
}

async function behaviourChecks() {
  await check(
    "DATA-1 a ready approved attorney: listed exactly as discovery_attorney_listed answers (true), eligible, every factor with its outcome and reason code and the licence record's own id, outcome and reason, the visible offer counted (1) and a window offered; exactly the nine columns, one row per licensed jurisdiction in name order, and the read writes nothing",
    () => {
      const ready = attorney({
        name: "Ready Synthetic",
        licences: [[world.S], [world.T]],
      });
      world.ready = ready;
      const before = sql(WRITES);
      const rows = readinessOf(ready);
      assert.equal(sql(WRITES), before);
      assert.deepEqual(
        rows.map((row) => row.jurisdiction_id),
        [world.S, world.T],
      );
      for (const row of rows) {
        assert.equal(keysOf(row), KEYS.join(","));
        assert.equal(row.listed, directoryListed(ready, row.jurisdiction_id));
      }
      const s = rowIn(rows, world.S);
      assert.equal(s.listed, true);
      assert.equal(s.waitlist, false);
      assert.equal(s.name_presentable, true);
      assert.equal(s.assessment, "eligible");
      assert.equal(s.public_offers, 1);
      assert.equal(s.offered_window, true);
      assert.deepEqual(
        s.factors.map((f) => `${f.factor}:${f.outcome}:${f.reason}`),
        [
          "account:pass:account_active",
          "profile:pass:profile_approved",
          "policy:pass:policy_selected",
          "license:pass:license_verified",
          "insurance:not_required:insurance_not_required",
          "discipline:pass:no_disqualifying_record_on_file",
          "practice_area:not_applicable:jurisdiction_context",
        ],
      );
      assert.deepEqual(factorOf(s, "license").records, [
        { id: ready.licences[0], outcome: "pass", reason: "license_verified" },
      ]);
      for (const factor of s.factors) {
        assert.equal(keysOf(factor), "factor,outcome,reason,records");
      }
      return { rows: rows.length };
    },
  );

  await check(
    "DATA-2 the defect replayed through the real staff command: a licence finding recorded with no reported status leaves the approved attorney unlisted (licence factor undetermined, its record no_source_observation), a non-qualifying status fails it (reported_status_not_qualifying), and a new finding with a qualifying status lists it, each answer agreeing with discovery_attorney_listed",
    () => {
      const who = attorney({
        name: "Unreported Synthetic",
        licences: [[world.S, { status: null, evidence: false }]],
      });
      const licenceId = who.licences[0];
      assert.equal(licenceFinding(world.verifier, licenceId, null), "applied");
      let row = rowIn(readinessOf(who), world.S);
      assert.equal(row.listed, false);
      assert.equal(directoryListed(who, world.S), false);
      assert.equal(row.assessment, "undetermined");
      assert.deepEqual(factorOf(row, "license"), {
        factor: "license",
        outcome: "undetermined",
        reason: "no_record_determined",
        records: [
          {
            id: licenceId,
            outcome: "undetermined",
            reason: "no_source_observation",
          },
        ],
      });
      assert.equal(
        licenceFinding(world.verifier, licenceId, NOT_QUALIFYING),
        "applied",
      );
      row = rowIn(readinessOf(who), world.S);
      assert.equal(row.listed, false);
      assert.equal(row.assessment, "not_eligible");
      assert.deepEqual(factorOf(row, "license").records, [
        {
          id: licenceId,
          outcome: "fail",
          reason: "reported_status_not_qualifying",
        },
      ]);
      assert.equal(
        licenceFinding(world.verifier, licenceId, QUALIFYING),
        "applied",
      );
      row = rowIn(readinessOf(who), world.S);
      assert.equal(row.listed, true);
      assert.equal(directoryListed(who, world.S), true);
      assert.equal(row.assessment, "eligible");
    },
  );

  await check(
    "DATA-3 what else keeps a profile unlisted is answered as fact: a waitlist jurisdiction (waitlist, not listed although eligible), a display name the directory refuses (name_presentable false, not listed although eligible), no fee and no hours (eligible and listed, no visible offer, no window), and an applicant (answered, profile factor failing, not listed)",
    () => {
      const waiting = attorney({
        name: "Waiting Synthetic",
        licences: [[world.W]],
      });
      const w = rowIn(readinessOf(waiting), world.W);
      assert.equal(w.waitlist, true);
      assert.equal(w.listed, false);
      assert.equal(w.assessment, "eligible");
      const boast = attorney({
        name: "Best Attorney Synthetic",
        licences: [[world.S]],
      });
      const b = rowIn(readinessOf(boast), world.S);
      assert.equal(b.name_presentable, false);
      assert.equal(b.listed, false);
      assert.equal(b.assessment, "eligible");
      const bare = attorney({
        name: "Bare Synthetic",
        licences: [[world.S]],
        hours: false,
        offer: false,
      });
      const r = rowIn(readinessOf(bare), world.S);
      assert.equal(r.listed, true);
      assert.equal(r.public_offers, 0);
      assert.equal(r.offered_window, false);
      const applicant = attorney({
        name: "Applicant Synthetic",
        profileState: "applicant",
        licences: [[world.S]],
      });
      world.applicant = applicant;
      const a = rowIn(readinessOf(applicant), world.S);
      assert.equal(a.listed, false);
      assert.equal(a.assessment, "not_eligible");
      assert.deepEqual(factorOf(a, "profile"), {
        factor: "profile",
        outcome: "fail",
        reason: "profile_not_approved",
        records: [],
      });
    },
  );

  await check(
    "DATA-4 practice-area standing: each of the attorney's own memberships in the jurisdiction with its status, shown in the practice-area filter only when listed, current and eligible in that area (an authorised membership: true; a requested one: false), another attorney's memberships never answered",
    () => {
      const { ready } = world;
      membership(ready, world.S, world.areaA, "authorised");
      membership(ready, world.S, world.areaB, "requested");
      const other = attorney({
        name: "Other Synthetic",
        licences: [[world.S]],
      });
      membership(other, world.S, world.areaB, "authorised");
      const s = rowIn(readinessOf(ready), world.S);
      const expected = [
        {
          practice_area_id: world.areaA,
          status: "authorised",
          shown_in_area_filter: true,
        },
        {
          practice_area_id: world.areaB,
          status: "requested",
          shown_in_area_filter: false,
        },
      ].sort((x, y) => (x.practice_area_id < y.practice_area_id ? -1 : 1));
      assert.deepEqual(s.practice_areas, expected);
      assert.deepEqual(rowIn(readinessOf(ready), world.T).practice_areas, []);
    },
  );

  await check(
    "DATA-5 no policy value is answered: the answers never contain the policy's statuses, its version ids or labels, its evidence age, an evidence id or another attorney's ids",
    () => {
      const text = JSON.stringify([
        ...readinessOf(world.ready),
        ...readinessOf(world.applicant),
      ]);
      const evidenceIds = sql(
        "select coalesce(string_agg(id::text, ','), '') from public.verification_evidence;",
      ).split(",");
      const labels = sql(
        "select coalesce(string_agg(version_label, ','), '') from public.policy_versions;",
      ).split(",");
      for (const secret of [
        QUALIFYING,
        NOT_QUALIFYING,
        "synthetic-revoked",
        "synthetic-cleared",
        "evidence_max_age_days",
        "policy_version_id",
        "version_label",
        ...world.policies,
        ...labels,
        ...evidenceIds,
        world.verifier.user,
        world.ready.user,
      ]) {
        assert.ok(!text.includes(secret), secret);
      }
    },
  );

  await check(
    "AUTH-1 only the attorney's own active User at aal2 with an applicant, under-review or approved profile is answered: the same attorney at aal1 or without claims, a suspended or removed profile, a client, staff (verification, none) and a request without a subject get nothing; anon and service_role may not execute the read",
    () => {
      const { ready } = world;
      assert.ok(readinessOf(ready).length > 0);
      for (const [account, options, label] of [
        [ready, AAL1, "aal1"],
        [ready, { aal: null }, "no claims"],
        [world.verifier, {}, "verification staff"],
        [world.plainStaff, {}, "no grant"],
        [world.client, AAL1, "client"],
      ]) {
        assert.deepEqual(readinessOf(account, options), [], label);
      }
      assert.equal(as("authenticated", null, READ_SQL, { aal: null }), "");
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, READ_SQL), "ERROR 42501", role);
      }
      for (const stage of ["suspended", "removed"]) {
        const who = attorney({
          name: `Stage ${stage} Synthetic`,
          profileState: stage,
          licences: [[world.S]],
        });
        assert.deepEqual(readinessOf(who), [], stage);
      }
      const inactive = attorney({
        name: "Inactive Synthetic",
        licences: [[world.S]],
      });
      sql(
        `update public.users set account_state = 'suspended' where id = '${inactive.user}';`,
      );
      assert.deepEqual(readinessOf(inactive), [], "suspended account");
    },
  );

  await check(
    "DATA-6 the bound: at most 20 licensed jurisdictions are answered, by jurisdiction name",
    () => {
      const many = attorney({ name: "Many Synthetic", licences: [] });
      for (let n = 0; n < 22; n += 1) {
        const id = newJurisdiction(
          `SYN_DEV001_LR_N${String(n).padStart(2, "0")}`,
        );
        licence(many.profile, id, { evidence: false });
      }
      const rows = readinessOf(many);
      assert.equal(rows.length, 20);
      const names = sql(
        `select string_agg(j.id::text, ',' order by j.name collate "C", j.id) from public.jurisdictions j where exists (select 1 from public.licenses l where l.attorney_id = '${many.profile}' and l.jurisdiction_id = j.id);`,
      ).split(",");
      assert.deepEqual(
        rows.map((row) => row.jurisdiction_id),
        names.slice(0, 20),
      );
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
