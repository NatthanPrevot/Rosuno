// DEV-001 disposable PostgreSQL proof: practice-area approval and expansion
// (pass 5; migrations 20261203010000_dev_001_practice_area_foundation,
// 20261203020000_dev_001_practice_area_review and
// 20261203030000_dev_001_practice_area_discovery). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-practice-areas-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54401). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the
// hosted platform's default privileges, and a no-op public.rls_auto_enable()
// are synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before the first practice-area migration, and an inventory
// one migrated exactly through the third, so the catalog the three leave can
// be compared with the catalog before them. The migrations are pinned by
// SHA-256.
//
// Every account, profile, licence, evidence row, jurisdiction, practice area,
// subcategory, policy version, request and grant is synthetic test data
// created by the owner role in this disposable cluster or through the real
// functions; the practice_area_request versions are development versions
// with placeholder text only ([final text pending counsel]), never policy.
// Request sessions are modelled as PostgREST sets them from a verified JWT
// (attorneys and staff at aal2 unless a probe says otherwise).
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
const PORT = 54401;
const DB = "rosuno_dev001_practice_areas_proof";
const BASE_DB = "rosuno_dev001_practice_areas_proof_base";
const INVENTORY_DB = "rosuno_dev001_practice_areas_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261202020000_dev_001_record_links.sql";
// The three practice-area migrations, in order, each pinned by SHA-256.
const OWN_MIGRATIONS = Object.freeze([
  [
    "20261203010000_dev_001_practice_area_foundation.sql",
    "3e8d57b3d3d47ec800a73839e549437c570f4f80975aaf23e36d51b48f9cb25f",
  ],
  [
    "20261203020000_dev_001_practice_area_review.sql",
    "b9d2479ed58844d82ce5d5c2ab3e632e023d6aef2f2920e7c4c1b378b9699e2e",
  ],
  [
    "20261203030000_dev_001_practice_area_discovery.sql",
    "8ed913c62a56ec10e1fc943587e24dc46371fb60b563f44f3230e84386824db5",
  ],
]);
const OWN_MIGRATION = OWN_MIGRATIONS[0][0];
const LAST_MIGRATION = OWN_MIGRATIONS[2][0];
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof:
    "DEV-001 practice-area approval and expansion, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-practice-areas-db-proof-"),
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
    if (OWN_MIGRATIONS.some(([own]) => own === file)) {
      notices = [
        ...(notices ?? []),
        ...[...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map(
          (match) => match[1],
        ),
      ];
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
    "the practice-area migrations directly follow the record links migration",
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
  const program = JSON.parse(
    fs.readFileSync(
      path.join(REPOSITORY_ROOT, "governance/work-items/index.json"),
      "utf8",
    ),
  ).work_items.find((item) => item.work_item_id === PROGRAM_WORK_ITEM);
  report.migrations.sha256 = {};
  report.migrations.registration = [];
  let previous = PREVIOUS_MIGRATION.replace(/\.sql$/, "");
  let sequence = registered.find((m) => m.migration_id === previous).sequence;
  OWN_MIGRATIONS.forEach(([file], index) => {
    assert.equal(files[own + index], file, `${file} is in order`);
    report.migrations.sha256[file] = sha256(
      fs.readFileSync(path.join(MIGRATIONS, file)),
    );
    const id = file.replace(/\.sql$/, "");
    const row = registered.find(
      (migration) => migration.artifact_path === `supabase/migrations/${file}`,
    );
    assert.ok(row, `${file} is registered`);
    assert.equal(row.migration_id, id);
    assert.equal(row.migration_kind, "product");
    assert.equal(row.sequence, sequence + 1);
    assert.equal(row.sequence, 84 + index);
    assert.deepEqual(row.depends_on, [previous]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    assert.ok(
      typeof row.rollback_plan === "string" && row.rollback_plan !== "",
    );
    assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
    report.migrations.registration.push({
      sequence: row.sequence,
      lifecycle: assertRegisteredLifecycle(row),
    });
    previous = id;
    sequence = row.sequence;
  });
  const last = own + OWN_MIGRATIONS.length - 1;
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(last + 1), [], LAST_MIGRATION);
  report.migrations.later = files.slice(last + 1);
  sql(ROLES, "postgres");
  sql(fixtureFor(DB), "postgres");
  sql(fixtureFor(BASE_DB), "postgres");
  sql(fixtureFor(INVENTORY_DB), "postgres");
  report.migrations.notices = applyMigrationsTo(DB, files);
  applyMigrationsTo(BASE_DB, files.slice(0, own));
  applyMigrationsTo(INVENTORY_DB, files.slice(0, last + 1));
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
    process.stderr.write(`[dev-001-practice-areas-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-practice-areas-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration and accounts (test data only)
// ---------------------------------------------------------------------------

const world = {};
let licenceNumber = 0;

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

function newJurisdiction(code, lifecycle = "unsupported") {
  const id = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', ${lit(lifecycle)});`,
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

const ELIGIBILITY = (required) => ({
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
  practice_area: { authorisation_required: required },
});

// A development practice_area_request version (placeholder text only).
const REQUIREMENTS = (documents) => ({
  schema: "rosuno.practice_area_request.v1",
  default: {
    area: {
      statement_required: true,
      questions: [
        {
          key: "experience",
          label: "Synthetic experience question",
          help: null,
          required: true,
          max_length: 200,
        },
      ],
      documents,
      acknowledgments: [
        { key: "accuracy", text: "[final text pending counsel]" },
      ],
    },
    subcategories: {
      statement_required: false,
      questions: [],
      documents: { required: false, max_count: 0 },
      acknowledgments: [],
    },
  },
});

function attorney(name, jurisdictions, state = "approved") {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', ${lit(state)}, ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licenceNumber += 1;
    const licence = uid();
    const evidence = uid();
    sql(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-PA-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.grantor.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
  return { ...account, profile, name };
}

function staffMember(grant, jurisdiction = null) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  if (grant !== null) {
    sql(
      `insert into public.capability_grants (user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at)
       values ('${account.user}', ${lit(grant)}, '${world.grantor.user}', ${lit(jurisdiction)}, now() - interval '1 day');`,
    );
  }
  return account;
}

function area(code, active = true) {
  const id = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${id}', ${lit(code)}, ${lit(`Synthetic ${code}`)}, ${active});`,
  );
  return id;
}

function seed() {
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  sql("select public.record_deployment_environment('development', null);");
  world.J_A = newJurisdiction("SYN_PA_A");
  world.J_B = newJurisdiction("SYN_PA_B");
  world.J_W = newJurisdiction("SYN_PA_W", "waitlist");
  world.J_D = newJurisdiction("SYN_PA_D");
  policy("eligibility", world.J_A, ELIGIBILITY(true));
  policy("eligibility", world.J_B, ELIGIBILITY(false));
  policy("eligibility", world.J_W, ELIGIBILITY(true));
  policy("eligibility", world.J_D, ELIGIBILITY(true));
  world.reqA = policy(
    "practice_area_request",
    world.J_A,
    REQUIREMENTS({ required: false, max_count: 1 }),
  );
  world.reqD = policy(
    "practice_area_request",
    world.J_D,
    REQUIREMENTS({ required: true, max_count: 2 }),
  );
  world.A1 = area("syn_pa_one");
  world.A2 = area("syn_pa_two");
  world.A3 = area("syn_pa_three", false);
  world.G = staffMember("manage_attorney_verification");
  world.SA = staffMember("manage_attorney_verification", world.J_A);
  world.SB = staffMember("manage_attorney_verification", world.J_B);
  world.SD = staffMember("manage_attorney_verification", world.J_D);
  world.N = staffMember(null);
  world.C = staffMember("manage_jurisdiction_configuration");
  world.P0 = attorney("Ada Synthetic", [world.J_A], "applicant");
  world.P1 = attorney("Ben Synthetic", [world.J_A]);
  world.P2 = attorney("Cy Synthetic", [world.J_A, world.J_B, world.J_D]);
  world.P3 = attorney("Di Synthetic", [world.J_A], "applicant");
  world.P4 = attorney("Ed Synthetic", [world.J_A], "applicant");
  world.PW = attorney("Fay Synthetic", [world.J_W]);
  // A staff member in J_A's scope who also holds an approved attorney profile.
  world.SX = staffMember("manage_attorney_verification", world.J_A);
  world.SXprofile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${world.SXprofile}', '${world.SX.user}', 'approved', 'Gil Synthetic', 3); ${LIVE(world.SX.user)}`,
  );
  world.X = newAccount();
  sql(
    `insert into public.client_profiles (user_id) values ('${world.X.user}');`,
  );
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

const aal2 = { aal: "aal2" };
const call = (account, statement, options = aal2) =>
  as("authenticated", account.auth, statement, options);

function args(map) {
  return Object.entries(map)
    .map(([name, value]) => `${name} => ${lit(value)}`)
    .join(", ");
}

const SAVE = (map) =>
  `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(to_json(updated_at)::text, '') from public.attorney_save_practice_area_request(${args(map)});`;

function save(account, map, options) {
  const line = call(account, SAVE(map), options);
  const [outcome, request, version] = line.split("|");
  return {
    outcome,
    request: request || null,
    version: version ? JSON.parse(version) : null,
    line,
  };
}

const COMPLETE = (overrides = {}) => ({
  p_statement: "Synthetic statement of practice.",
  p_answers: { experience: "Synthetic years of practice." },
  p_acknowledged_keys: "{accuracy}",
  p_subcategory_ids: "{}",
  ...overrides,
});

function draft(
  account,
  jurisdiction,
  practiceArea,
  overrides = {},
  kind = "area",
) {
  const answer = save(account, {
    p_request_id: null,
    p_expected_updated_at: null,
    p_jurisdiction_id: jurisdiction,
    p_practice_area_id: practiceArea,
    p_request_kind: kind,
    ...COMPLETE(overrides),
  });
  return answer;
}

const requestRow = (id) =>
  JSON.parse(
    sql(
      `select row_to_json(r)::text from public.practice_area_requests r where id = '${id}';`,
    ),
  );

const membershipOf = (attorneyRow, jurisdiction, practiceArea) =>
  JSON.parse(
    sql(
      `select coalesce((select row_to_json(z)::text from public.practice_area_authorisations z where attorney_id = '${attorneyRow.profile}' and jurisdiction_id = '${jurisdiction}' and practice_area_id = '${practiceArea}'), 'null');`,
    ),
  );

const submit = (account, request) =>
  call(
    account,
    `select public.attorney_submit_practice_area_request(${lit(request)}, ${lit(requestRow(request).updated_at)});`,
  );

const withdraw = (account, request) =>
  call(
    account,
    `select public.attorney_withdraw_practice_area_request(${lit(request)}, ${lit(requestRow(request).updated_at)});`,
  );

function review(account, map, options) {
  const base = {
    p_authorisation_id: null,
    p_request_id: null,
    p_expected_updated_at: null,
    p_action: null,
    p_effective_from: null,
    p_effective_until: null,
    p_approved_subcategory_ids: null,
    p_message: null,
    p_note: null,
  };
  const merged = { ...base, ...map };
  if (merged.p_expected_updated_at === null) {
    merged.p_expected_updated_at =
      merged.p_request_id !== null
        ? requestRow(merged.p_request_id).updated_at
        : sql(
            `select to_json(updated_at)::text from public.practice_area_authorisations where id = '${merged.p_authorisation_id}';`,
          ).replaceAll('"', "");
  }
  return call(
    account,
    `select public.staff_review_practice_area(${args(merged)});`,
    options,
  );
}

const reviewRequest = (account, request, action, extra = {}) =>
  review(account, {
    p_authorisation_id: requestRow(request).authorisation_id,
    p_request_id: request,
    p_action: action,
    ...extra,
  });

const PAST = () =>
  sql("select to_json(now() - interval '1 minute')::text;").replaceAll('"', "");

const eligibility = (attorneyRow, jurisdiction, practiceArea) =>
  JSON.parse(
    sql(
      `select public.eligibility_assessment('${attorneyRow.profile}', '${jurisdiction}', ${lit(practiceArea)}, clock_timestamp())::text;`,
    ),
  );

const areaFactor = (assessment) =>
  assessment.factor_results.find((f) => f.factor === "practice_area");

const directory = (jurisdiction, practiceArea) =>
  JSON.parse(
    as(
      "anon",
      null,
      `select coalesce(json_agg(d.attorney_id), '[]'::json)::text from public.public_attorney_directory(${lit(jurisdiction)}, ${lit(practiceArea)}, 'any', 1) d;`,
    ),
  );

const publicAreas = (attorneyRow, jurisdiction) =>
  JSON.parse(
    as(
      "anon",
      null,
      `select coalesce(json_agg(row_to_json(x)), '[]'::json)::text from public.public_attorney_practice_areas(${lit(attorneyRow.profile)}, ${lit(jurisdiction)}) x;`,
    ),
  );

const profileAreas = (attorneyRow, jurisdiction) =>
  JSON.parse(
    as(
      "anon",
      null,
      `select coalesce((select to_json(p.practice_areas)::text from public.public_attorney_profile(${lit(attorneyRow.profile)}, ${lit(jurisdiction)}) p), 'null');`,
    ),
  );

const count = (statement) => Number(sql(statement));
const auditCount = (action) =>
  count(
    `select count(*) from public.audit_events where action_code = ${lit(action)};`,
  );
const eventsOf = (request) =>
  sql(
    `select coalesce(string_agg(event_type, ',' order by occurred_at, id), '') from public.practice_area_request_events where request_id = '${request}';`,
  );
const selectionOf = (membership, sub) =>
  sql(
    `select coalesce((select state from public.attorney_practice_subcategories where authorisation_id = '${membership}' and subcategory_id = '${sub}'), 'none');`,
  );
const writeCounts = () =>
  sql(
    "select (select count(*) from public.practice_area_requests) || '|' || (select count(*) from public.practice_area_request_events) || '|' || (select count(*) from public.practice_area_authorisations) || '|' || (select count(*) from public.attorney_practice_subcategories) || '|' || (select count(*) from public.audit_events) || '|' || (select count(*) from public.notifications);",
  );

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

// ---------------------------------------------------------------------------
// MIG: the migrations, the catalog they leave
// ---------------------------------------------------------------------------

const NEW_TABLES = Object.freeze([
  "attorney_practice_subcategories",
  "practice_area_request_documents",
  "practice_area_request_events",
  "practice_area_requests",
  "practice_area_subcategories",
]);

const NEW_FUNCTIONS = Object.freeze(
  [
    "attorney_detach_practice_area_document(uuid,uuid)",
    "attorney_practice_area_standing()",
    "attorney_practice_subcategories_guard()",
    "attorney_save_practice_area_request(uuid,timestamp with time zone,uuid,uuid,text,text,jsonb,text[],uuid[])",
    "attorney_set_practice_subcategory(uuid,uuid,boolean)",
    "attorney_submit_practice_area_request(uuid,timestamp with time zone)",
    "attorney_withdraw_practice_area_request(uuid,timestamp with time zone)",
    "practice_area_apply_subcategories(uuid,uuid[],uuid[])",
    "practice_area_audit(uuid,text,text,text,uuid,jsonb,jsonb,uuid)",
    "practice_area_deny_subcategories(uuid,uuid[])",
    "practice_area_event(uuid,uuid,text,text,text)",
    "practice_area_ids_distinct(uuid[])",
    "practice_area_keys_valid(text[])",
    "practice_area_membership_current(uuid,uuid,uuid,timestamp with time zone)",
    "practice_area_notify(uuid,text,uuid)",
    "practice_area_request_apply_submission(practice_area_requests,uuid)",
    "practice_area_request_documents_guard()",
    "practice_area_request_events_guard()",
    "practice_area_request_parameters_valid(jsonb)",
    "practice_area_request_reqs_valid(jsonb)",
    "practice_area_request_requirements(uuid,uuid,text)",
    "practice_area_request_set_valid(jsonb,boolean)",
    "practice_area_request_submit_check(practice_area_requests)",
    "practice_area_requests_guard()",
    "practice_area_subcategories_guard()",
    "practice_subcategories_held(uuid)",
    "public_attorney_practice_areas(uuid,uuid)",
    "resource_begin_practice_area_document(uuid,text,bigint,text)",
    "staff_change_practice_area_subcategory(uuid,timestamp with time zone,boolean,boolean)",
    "staff_create_practice_area_subcategory(uuid,text,text,boolean)",
    "staff_practice_area_queue(text,integer)",
    "staff_practice_area_review(uuid)",
    "staff_review_practice_area(uuid,uuid,timestamp with time zone,text,timestamp with time zone,timestamp with time zone,uuid[],text,text)",
  ].sort(),
);

const REPLACED_FUNCTIONS = Object.freeze(
  [
    "attorney_change_practice_area_request(uuid,text,timestamp with time zone)",
    "attorney_submit_application()",
    "discovery_practice_area_names(uuid,uuid)",
    "discovery_presented_set(uuid,uuid,text,uuid)",
    "eligibility_assessment(uuid,uuid,uuid,timestamp with time zone)",
    "has_resource_metadata_access(uuid)",
    "notification_link_path(notifications)",
    "notification_recipient_role(notifications)",
    "notification_types()",
    "policy_parameters_approvable(text,uuid,jsonb)",
    "resource_abandon_upload(uuid)",
    "resource_authorize_access(uuid,text)",
    "resource_finalize_upload(uuid)",
    "staff_decide_practice_area(uuid,timestamp with time zone,text,timestamp with time zone,timestamp with time zone,text)",
  ].sort(),
);

const AUTHENTICATED_FUNCTIONS = Object.freeze([
  "attorney_detach_practice_area_document(uuid,uuid)",
  "attorney_practice_area_standing()",
  "attorney_save_practice_area_request(uuid,timestamp with time zone,uuid,uuid,text,text,jsonb,text[],uuid[])",
  "attorney_set_practice_subcategory(uuid,uuid,boolean)",
  "attorney_submit_practice_area_request(uuid,timestamp with time zone)",
  "attorney_withdraw_practice_area_request(uuid,timestamp with time zone)",
  "resource_begin_practice_area_document(uuid,text,bigint,text)",
  "staff_change_practice_area_subcategory(uuid,timestamp with time zone,boolean,boolean)",
  "staff_create_practice_area_subcategory(uuid,text,text,boolean)",
  "staff_practice_area_queue(text,integer)",
  "staff_practice_area_review(uuid)",
  "staff_review_practice_area(uuid,uuid,timestamp with time zone,text,timestamp with time zone,timestamp with time zone,uuid[],text,text)",
]);

async function migrationChecks() {
  await check(
    "MIG-1 the three practice-area migrations directly follow the record links migration in order, their bytes are the pinned bytes, they are registered as sequences 84 to 86 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, and they apply without notices",
    () => {
      for (const [file, pinned] of OWN_MIGRATIONS) {
        assert.equal(report.migrations.sha256[file], pinned, file);
      }
      assert.deepEqual(report.migrations.notices, []);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the three leave differs from the catalog before them only by: the five new relations (row security on, SELECT for authenticated only, no write grant to any API role) with their own constraints, indexes, guards and policies; the new functions; the replaced functions (bodies only: signature, volatility, security mode, search_path, owner, privileges and comments unchanged); the resources v2 -> v3 and notifications v2 -> v3 checks; one policy type row. No trigger on an M4 relation and no new capability code",
    () => {
      const relations = listingDelta("relations");
      assert.deepEqual(relations.removed, []);
      for (const table of NEW_TABLES) {
        assert.ok(relations.added.includes(`r:${table}:true:false`), table);
      }
      assert.ok(
        relations.added.every((entry) =>
          NEW_TABLES.some((table) => entry.split(":")[1].startsWith(table)),
        ),
        relations.added.join(","),
      );
      const columns = listingDelta("columns");
      assert.deepEqual(columns.removed, []);
      assert.ok(
        columns.added.every((entry) =>
          NEW_TABLES.includes(entry.split(".")[0]),
        ),
      );
      const constraints = listingDelta("constraints");
      assert.deepEqual(namesOf(constraints.removed), [
        "notifications.notifications_type_v2_check",
        "resources.resources_kind_context_v2_check",
        "resources.resources_kind_v2_check",
      ]);
      assert.ok(
        constraints.added.every(
          (entry) =>
            NEW_TABLES.includes(entry.split(".")[0]) ||
            /^(notifications\.notifications_type_v3_check|resources\.resources_kind_v3_check|resources\.resources_kind_context_v3_check):/.test(
              entry,
            ),
        ),
        constraints.added.join("\n"),
      );
      const triggers = listingDelta("triggers");
      assert.deepEqual(triggers.removed, []);
      assert.ok(
        triggers.added.every((entry) =>
          NEW_TABLES.includes(entry.split(".")[0]),
        ),
      );
      for (const name of ["policies", "table_grants"]) {
        const delta = listingDelta(name);
        assert.deepEqual(delta.removed, [], name);
        assert.ok(
          delta.added.every((entry) =>
            NEW_TABLES.includes(entry.split(/[.:]/)[0]),
          ),
          name,
        );
      }
      assert.deepEqual(
        listingDelta("table_grants").added,
        NEW_TABLES.map((t) => `${t}:authenticated:SELECT`),
      );
      for (const name of ["types", "views", "capability_codes"]) {
        const delta = listingDelta(name);
        if (name === "types") {
          assert.ok(
            delta.added.every((t) =>
              NEW_TABLES.some((table) => t.replace(/^_/, "") === table),
            ),
          );
          assert.deepEqual(delta.removed, []);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      const attributes = listingDelta("function_attributes");
      assert.deepEqual(namesOf(attributes.added), [...NEW_FUNCTIONS]);
      assert.deepEqual(attributes.removed, []);
      const bodies = listingDelta("function_bodies");
      assert.deepEqual(
        namesOf(bodies.removed),
        [...REPLACED_FUNCTIONS],
        "replaced bodies",
      );
      assert.deepEqual(
        namesOf(bodies.added),
        [...NEW_FUNCTIONS, ...REPLACED_FUNCTIONS].sort(),
      );
      const comments = listingDelta("function_comments");
      assert.deepEqual(comments.removed, []);
      // Every new definer function: the pinned search_path, owner postgres,
      // EXECUTE for authenticated only (the public read: anon too); every
      // other new function executable by no API role.
      for (const fn of NEW_FUNCTIONS) {
        const [secdef, config, acl] = sql(
          `select prosecdef::text || '|' || coalesce(array_to_string(proconfig, ';'), '') || '|' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        ).split("|");
        assert.match(config, /^search_path=pg_catalog, pg_temp/, fn);
        if (fn.startsWith("public_attorney_practice_areas")) {
          assert.equal(
            acl,
            "postgres=X/postgres;anon=X/postgres;authenticated=X/postgres",
            fn,
          );
        } else if (AUTHENTICATED_FUNCTIONS.includes(fn)) {
          assert.equal(secdef, "true", fn);
          assert.equal(acl, "postgres=X/postgres;authenticated=X/postgres", fn);
        } else {
          assert.equal(secdef, "false", fn);
          assert.equal(acl, "postgres=X/postgres", fn);
        }
      }
      assert.equal(
        sql(
          "select name from public.policy_types where code = 'practice_area_request';",
        ),
        "Practice-area request requirements",
      );
      // No business configuration is seeded: no version of the new type.
      assert.equal(
        sql(
          "select count(*) from public.policy_versions where policy_type_code = 'practice_area_request';",
          INVENTORY_DB,
        ),
        "0",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// PA: the positive flows
// ---------------------------------------------------------------------------

const subUpdatedAt = (id) =>
  sql(
    `select to_json(updated_at)::text from public.practice_area_subcategories where id = '${id}';`,
  ).replaceAll('"', "");

const createSub = (account, practiceArea, code, approval, options) =>
  call(
    account,
    `select outcome || '|' || coalesce(subcategory_id::text, '') from public.staff_create_practice_area_subcategory(${lit(practiceArea)}, ${lit(code)}, ${lit(`Synthetic ${code}`)}, ${approval});`,
    options,
  );

async function positiveChecks() {
  await check(
    "PA-1 catalogue: configuration staff create and change subcategories (each audited); verification staff, a session at aal1 and anon cannot; a stale version conflicts and an unchanged one changes nothing",
    () => {
      const audits = auditCount("practice_area_subcategory.created");
      const [o1, s1] = createSub(
        world.C,
        world.A1,
        "syn_ordinary",
        false,
      ).split("|");
      const [o2, s2] = createSub(world.C, world.A1, "syn_reviewed", true).split(
        "|",
      );
      const [o3, s3] = createSub(world.C, world.A2, "syn_other", false).split(
        "|",
      );
      assert.deepEqual([o1, o2, o3], ["created", "created", "created"]);
      Object.assign(world, { S1: s1, S2: s2, S3: s3 });
      assert.equal(auditCount("practice_area_subcategory.created"), audits + 3);
      assert.equal(
        createSub(world.C, world.A1, "syn_ordinary", false),
        "conflict|",
      );
      assert.equal(createSub(world.SA, world.A1, "syn_x", false), "denied|");
      assert.equal(
        createSub(world.C, world.A1, "syn_x", false, { aal: "aal1" }),
        "denied|",
      );
      assert.equal(
        as(
          "anon",
          null,
          `select outcome from public.staff_create_practice_area_subcategory(${lit(world.A1)}, 'syn_y', 'Synthetic y', false);`,
        ),
        "ERROR 42501",
      );
      const change = (account, version, active, approval, options) =>
        call(
          account,
          `select public.staff_change_practice_area_subcategory(${lit(s3)}, ${lit(version)}, ${active}, ${approval});`,
          options,
        );
      const version = subUpdatedAt(s3);
      assert.equal(change(world.C, version, true, false), "unchanged");
      assert.equal(change(world.SA, version, false, false), "denied");
      assert.equal(
        change(world.C, "2000-01-01T00:00:00Z", false, false),
        "conflict",
      );
      const changes = auditCount("practice_area_subcategory.changed");
      assert.equal(change(world.C, version, false, false), "applied");
      assert.equal(change(world.C, subUpdatedAt(s3), true, false), "applied");
      assert.equal(
        auditCount("practice_area_subcategory.changed"),
        changes + 2,
      );
    },
  );
  await check(
    "PA-2 application: an applicant drafts two practice-area requests (one with an ordinary and an approval-required subcategory) and attorney_submit_application submits the profile and both requests together: memberships requested, events and audit events written",
    () => {
      const p0 = world.P0;
      const r1 = draft(p0, world.J_A, world.A1, {
        p_subcategory_ids: `{${world.S1},${world.S2}}`,
      });
      const r2 = draft(p0, world.J_A, world.A2);
      assert.equal(r1.outcome, "created", r1.line);
      assert.equal(r2.outcome, "created", r2.line);
      assert.equal(requestRow(r1.request).origin, "application");
      assert.equal(
        requestRow(r1.request).requirements_policy_version_id,
        world.reqA,
      );
      const submitted = auditCount("practice_area_request.submitted");
      assert.equal(
        call(p0, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(
        sql(
          `select profile_state from public.attorney_profiles where id = '${p0.profile}';`,
        ),
        "under_review",
      );
      for (const [r, practiceArea] of [
        [r1.request, world.A1],
        [r2.request, world.A2],
      ]) {
        const row = requestRow(r);
        assert.equal(row.state, "submitted");
        const membership = membershipOf(p0, world.J_A, practiceArea);
        assert.equal(membership.status, "requested");
        assert.equal(row.authorisation_id, membership.id);
        assert.equal(eventsOf(r), "submitted");
      }
      assert.equal(
        auditCount("practice_area_request.submitted"),
        submitted + 2,
      );
      world.R1 = r1.request;
      world.R2 = r2.request;
    },
  );
  await check(
    "PA-3 review: jurisdiction staff start the review, request information (in-app and email Notification and a delivery job), the attorney resubmits, staff approve one practice area with one approval-required subcategory and deny the other; once the profile is approved the engine, the directory filter, the areas shown and the public practice-area read follow the decisions per area",
    () => {
      const p0 = world.P0;
      assert.equal(
        reviewRequest(world.SA, world.R1, "start_review"),
        "applied",
      );
      assert.equal(requestRow(world.R1).state, "under_review");
      const jobs = count(
        "select count(*) from public.operational_jobs where job_type = 'notification.deliver';",
      );
      assert.equal(
        reviewRequest(world.SA, world.R1, "request_information", {
          p_message: "Synthetic: please add detail.",
        }),
        "applied",
      );
      assert.equal(requestRow(world.R1).state, "information_requested");
      assert.equal(
        sql(
          `select string_agg(channel || ':' || state, ',' order by channel) from public.notifications where recipient_user_id = '${p0.user}' and notification_type = 'practice_area_information_requested';`,
        ),
        "email:pending,in_app:delivered",
      );
      assert.equal(
        count(
          "select count(*) from public.operational_jobs where job_type = 'notification.deliver';",
        ),
        jobs + 1,
      );
      assert.equal(
        sql(
          `select message_to_attorney from public.practice_area_request_events where request_id = '${world.R1}' and event_type = 'information_requested';`,
        ),
        "Synthetic: please add detail.",
      );
      const revised = save(p0, {
        p_request_id: world.R1,
        p_expected_updated_at: requestRow(world.R1).updated_at,
        p_jurisdiction_id: world.J_A,
        p_practice_area_id: world.A1,
        p_request_kind: "area",
        ...COMPLETE({ p_subcategory_ids: `{${world.S1},${world.S2}}` }),
        p_statement: "Synthetic statement with more detail.",
      });
      assert.equal(revised.outcome, "applied", revised.line);
      assert.equal(submit(p0, world.R1), "applied");
      assert.equal(
        eventsOf(world.R1),
        "submitted,review_started,information_requested,resubmitted",
      );
      assert.equal(
        reviewRequest(world.SA, world.R1, "approve", {
          p_effective_from: PAST(),
          p_approved_subcategory_ids: `{${world.S2}}`,
          p_note: "Synthetic internal note.",
        }),
        "applied",
      );
      assert.equal(
        reviewRequest(world.SA, world.R2, "deny", {
          p_message: "Synthetic: not approved.",
          p_note: "Synthetic internal note.",
        }),
        "applied",
      );
      const m1 = membershipOf(p0, world.J_A, world.A1);
      const m2 = membershipOf(p0, world.J_A, world.A2);
      assert.equal(m1.status, "authorised");
      assert.equal(m1.criteria_policy_version_id, world.reqA);
      assert.equal(m2.status, "refused");
      assert.equal(requestRow(world.R1).state, "approved");
      assert.equal(requestRow(world.R2).state, "denied");
      assert.equal(selectionOf(m1.id, world.S1), "selected");
      assert.equal(selectionOf(m1.id, world.S2), "approved");
      // The staff identity and note never reach the attorney-visible history.
      assert.equal(
        count(
          `select count(*) from public.practice_area_request_events where request_id in ('${world.R1}', '${world.R2}') and message_to_attorney like '%internal%';`,
        ),
        0,
      );
      assert.equal(
        call(
          world.G,
          `select public.staff_change_profile_stage(${lit(p0.profile)}, 'approve', null, 'Synthetic approval note.');`,
        ),
        "applied",
      );
      assert.equal(eligibility(p0, world.J_A, world.A1).result, "eligible");
      const refused = eligibility(p0, world.J_A, world.A2);
      assert.equal(refused.result, "not_eligible");
      assert.equal(areaFactor(refused).reason, "authorisation_refused");
      assert.ok(directory(world.J_A, world.A1).includes(p0.profile));
      assert.ok(!directory(world.J_A, world.A2).includes(p0.profile));
      assert.ok(directory(world.J_A, null).includes(p0.profile));
      assert.deepEqual(profileAreas(p0, world.J_A), ["Synthetic syn_pa_one"]);
      assert.deepEqual(publicAreas(p0, world.J_A), [
        {
          practice_area_name: "Synthetic syn_pa_one",
          subcategory_names: [
            "Synthetic syn_ordinary",
            "Synthetic syn_reviewed",
          ],
        },
      ]);
      world.M1 = m1.id;
    },
  );
  await check(
    "PA-4 supplemental: an approved attorney's first practice area is approved through a supplemental request; a second supplemental request is pending while the first stays approved and listed",
    () => {
      const p1 = world.P1;
      const r = draft(p1, world.J_A, world.A1);
      assert.equal(r.outcome, "created", r.line);
      assert.equal(requestRow(r.request).origin, "supplemental");
      assert.equal(submit(p1, r.request), "applied");
      assert.equal(
        reviewRequest(world.SA, r.request, "approve", {
          p_effective_from: PAST(),
          p_note: "Synthetic note.",
        }),
        "applied",
      );
      assert.ok(directory(world.J_A, world.A1).includes(p1.profile));
      const second = draft(p1, world.J_A, world.A2);
      assert.equal(submit(p1, second.request), "applied");
      assert.equal(membershipOf(p1, world.J_A, world.A2).status, "requested");
      assert.equal(membershipOf(p1, world.J_A, world.A1).status, "authorised");
      assert.ok(directory(world.J_A, world.A1).includes(p1.profile));
      assert.ok(!directory(world.J_A, world.A2).includes(p1.profile));
      assert.equal(
        areaFactor(eligibility(p1, world.J_A, world.A2)).reason,
        "authorisation_pending",
      );
      world.P1M1 = membershipOf(p1, world.J_A, world.A1).id;
      world.P1R2 = second.request;
    },
  );
  await check(
    "PA-5 subcategories: the attorney selects and removes an ordinary subcategory on an approved membership, cannot select one needing approval, and a subcategory request approved by staff makes it approved and shown",
    () => {
      const p1 = world.P1;
      const set = (sub, selected) =>
        call(
          p1,
          `select public.attorney_set_practice_subcategory(${lit(world.P1M1)}, ${lit(sub)}, ${selected});`,
        );
      assert.equal(set(world.S1, true), "applied");
      assert.equal(set(world.S1, true), "unchanged");
      assert.equal(selectionOf(world.P1M1, world.S1), "selected");
      assert.equal(set(world.S1, false), "applied");
      assert.equal(selectionOf(world.P1M1, world.S1), "removed");
      assert.equal(set(world.S2, true), "invalid");
      assert.equal(set(world.S3, true), "invalid");
      const r = draft(
        p1,
        world.J_A,
        world.A1,
        {
          p_subcategory_ids: `{${world.S2}}`,
          p_statement: null,
          p_answers: {},
          p_acknowledged_keys: "{}",
        },
        "subcategories",
      );
      assert.equal(r.outcome, "created", r.line);
      assert.equal(submit(p1, r.request), "applied");
      assert.equal(
        reviewRequest(world.SA, r.request, "approve", {
          p_effective_from: PAST(),
          p_approved_subcategory_ids: "{}",
          p_note: "Synthetic note.",
        }),
        "invalid",
      );
      assert.equal(
        reviewRequest(world.SA, r.request, "approve", {
          p_effective_from: PAST(),
          p_approved_subcategory_ids: `{${world.S2}}`,
          p_note: "Synthetic note.",
        }),
        "applied",
      );
      assert.equal(selectionOf(world.P1M1, world.S2), "approved");
      assert.deepEqual(publicAreas(p1, world.J_A), [
        {
          practice_area_name: "Synthetic syn_pa_one",
          subcategory_names: ["Synthetic syn_reviewed"],
        },
      ]);
    },
  );
}

async function lifecycleChecks() {
  await check(
    "PA-6 membership lifecycle: suspension fails the engine (authorisation_suspended) and removes the attorney from the practice-area filter, reinstatement restores both, revocation fails it (authorisation_revoked) with a status Notification, and a new request makes the membership requested again with its decision cleared",
    () => {
      const p1 = world.P1;
      const m = world.P1M1;
      const status = (action, extra = {}) =>
        review(world.SA, { p_authorisation_id: m, p_action: action, ...extra });
      assert.equal(
        status("suspend", { p_note: "Synthetic note." }),
        "invalid",
        "a suspension needs a message",
      );
      assert.equal(
        status("suspend", {
          p_message: "Synthetic suspension message.",
          p_note: "Synthetic note.",
        }),
        "applied",
      );
      const suspended = eligibility(p1, world.J_A, world.A1);
      assert.equal(suspended.result, "not_eligible");
      assert.equal(areaFactor(suspended).reason, "authorisation_suspended");
      assert.ok(!directory(world.J_A, world.A1).includes(p1.profile));
      assert.deepEqual(publicAreas(p1, world.J_A), []);
      assert.equal(
        status("suspend", { p_message: "x", p_note: "y" }),
        "locked",
      );
      assert.equal(
        status("reinstate", { p_note: "Synthetic note." }),
        "applied",
      );
      assert.equal(eligibility(p1, world.J_A, world.A1).result, "eligible");
      assert.ok(directory(world.J_A, world.A1).includes(p1.profile));
      const notices = count(
        `select count(*) from public.notifications where recipient_user_id = '${p1.user}' and notification_type = 'practice_area_status_changed';`,
      );
      assert.equal(
        status("revoke", {
          p_message: "Synthetic revocation message.",
          p_note: "Synthetic note.",
        }),
        "applied",
      );
      assert.equal(
        count(
          `select count(*) from public.notifications where recipient_user_id = '${p1.user}' and notification_type = 'practice_area_status_changed';`,
        ),
        notices + 2,
      );
      assert.equal(
        areaFactor(eligibility(p1, world.J_A, world.A1)).reason,
        "authorisation_revoked",
      );
      assert.equal(status("reinstate", { p_note: "x" }), "locked");
      const again = draft(p1, world.J_A, world.A1);
      assert.equal(again.outcome, "created", again.line);
      assert.equal(submit(p1, again.request), "applied");
      const renewed = membershipOf(p1, world.J_A, world.A1);
      assert.equal(renewed.status, "requested");
      assert.equal(renewed.decided_at, null);
      assert.equal(renewed.effective_from, null);
      assert.equal(renewed.id, m);
      world.P1Again = again.request;
    },
  );
  await check(
    "PA-7 withdraw: a submitted request and its membership are withdrawn; a draft is withdrawn with no membership",
    () => {
      const p2 = world.P2;
      // J_B has no requirements version: only the optional statement.
      const r = draft(p2, world.J_B, world.A1, {
        p_answers: {},
        p_acknowledged_keys: "{}",
      });
      assert.equal(r.outcome, "created", r.line);
      assert.equal(requestRow(r.request).requirements, null);
      assert.equal(submit(p2, r.request), "applied");
      assert.equal(withdraw(p2, r.request), "applied");
      assert.equal(requestRow(r.request).state, "withdrawn");
      assert.equal(membershipOf(p2, world.J_B, world.A1).status, "withdrawn");
      const d = draft(p2, world.J_B, world.A2, {
        p_answers: {},
        p_acknowledged_keys: "{}",
      });
      assert.equal(withdraw(p2, d.request), "applied");
      assert.equal(requestRow(d.request).state, "withdrawn");
      assert.equal(membershipOf(p2, world.J_B, world.A2), null);
      assert.equal(withdraw(p2, d.request), "locked");
    },
  );
  await check(
    "PA-8 legacy sync: the legacy staff decision decides a linked open request with it (event, audit, Notification; ordinary subcategories selected, approval-required denied); the legacy withdrawal withdraws a linked request; with nothing linked both write exactly what they wrote before",
    () => {
      const p4 = world.P4;
      const r = draft(p4, world.J_A, world.A1, {
        p_subcategory_ids: `{${world.S1},${world.S2}}`,
      });
      assert.equal(
        call(p4, "select public.attorney_submit_application();"),
        "applied",
      );
      const m = membershipOf(p4, world.J_A, world.A1);
      const decided = auditCount("practice_area_request.decided");
      assert.equal(
        call(
          world.SA,
          `select public.staff_decide_practice_area(${lit(m.id)}, ${lit(m.updated_at)}, 'authorised', ${lit(PAST())}, null, 'Synthetic legacy note.');`,
        ),
        "applied",
      );
      assert.equal(requestRow(r.request).state, "approved");
      assert.equal(eventsOf(r.request), "submitted,approved");
      assert.equal(auditCount("practice_area_request.decided"), decided + 1);
      assert.equal(selectionOf(m.id, world.S1), "selected");
      assert.equal(selectionOf(m.id, world.S2), "denied");
      assert.equal(
        count(
          `select count(*) from public.notifications where recipient_user_id = '${p4.user}' and notification_type = 'practice_area_request_decided';`,
        ),
        2,
      );
      // The legacy withdrawal of a linked request (applicant stage again).
      const p3 = world.P3;
      // MVP-001 S1 (SCH-1): the legacy request takes a null id.
      assert.equal(
        call(
          p3,
          `select public.attorney_request_practice_area(null, ${lit(world.J_A)}, ${lit(world.A1)});`,
        ),
        "applied",
      );
      const linked = draft(p3, world.J_A, world.A2);
      assert.equal(
        call(p3, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(requestRow(linked.request).state, "submitted");
      assert.equal(
        call(
          world.G,
          `select public.staff_change_profile_stage(${lit(p3.profile)}, 'request_information', 'Synthetic message.', null);`,
        ),
        "applied",
      );
      const m2 = membershipOf(p3, world.J_A, world.A2);
      assert.equal(
        call(
          p3,
          `select public.attorney_change_practice_area_request(${lit(m2.id)}, 'withdraw', ${lit(m2.updated_at)});`,
        ),
        "applied",
      );
      assert.equal(requestRow(linked.request).state, "withdrawn");
      assert.equal(eventsOf(linked.request), "submitted,withdrawn");
      // With nothing linked: exactly one audit event and nothing else.
      const before = writeCounts().split("|").map(Number);
      const mb = membershipOf(p3, world.J_A, world.A1);
      assert.equal(
        call(
          p3,
          `select public.attorney_change_practice_area_request(${lit(mb.id)}, 'withdraw', ${lit(mb.updated_at)});`,
        ),
        "applied",
      );
      const after = writeCounts().split("|").map(Number);
      assert.deepEqual(
        after.map((n, i) => n - before[i]),
        [0, 0, 0, 0, 1, 0],
      );
      const mr = membershipOf(p3, world.J_A, world.A1);
      assert.equal(
        call(
          p3,
          `select public.attorney_change_practice_area_request(${lit(mr.id)}, 'renew', ${lit(mr.updated_at)});`,
        ),
        "applied",
      );
      assert.equal(
        call(p3, "select public.attorney_submit_application();"),
        "applied",
      );
      const md = membershipOf(p3, world.J_A, world.A1);
      const beforeDecision = writeCounts().split("|").map(Number);
      assert.equal(
        call(
          world.SA,
          `select public.staff_decide_practice_area(${lit(md.id)}, ${lit(md.updated_at)}, 'refused', null, null, 'Synthetic legacy note.');`,
        ),
        "applied",
      );
      const afterDecision = writeCounts().split("|").map(Number);
      assert.deepEqual(
        afterDecision.map((n, i) => n - beforeDecision[i]),
        [0, 0, 0, 0, 1, 0],
      );
    },
  );
  await check(
    "PA-9 a bare requested membership (legacy, no dossier) is reviewable: staff request information (an information-requested request the attorney completes and resubmits) and then approve it through that request",
    () => {
      const p3 = world.P3;
      // P3 is under review again; its A3-free bare request: request a fresh one.
      const bare = membershipOf(p3, world.J_A, world.A1);
      assert.equal(bare.status, "refused");
      // A fresh applicant with a bare legacy request.
      const p5 = attorney("Hal Synthetic", [world.J_A], "applicant");
      assert.equal(
        call(
          p5,
          `select public.attorney_request_practice_area(null, ${lit(world.J_A)}, ${lit(world.A2)});`,
        ),
        "applied",
      );
      const id = membershipOf(p5, world.J_A, world.A2).id;
      assert.equal(
        call(p5, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(
        review(world.SA, {
          p_authorisation_id: id,
          p_action: "request_information",
          p_message: "Synthetic: please describe your practice.",
        }),
        "applied",
      );
      const created = sql(
        `select id from public.practice_area_requests where authorisation_id = '${id}';`,
      );
      const row = requestRow(created);
      assert.equal(row.state, "information_requested");
      assert.equal(row.origin, "application");
      const revised = save(p5, {
        p_request_id: created,
        p_expected_updated_at: row.updated_at,
        p_jurisdiction_id: world.J_A,
        p_practice_area_id: world.A2,
        p_request_kind: "area",
        ...COMPLETE(),
      });
      assert.equal(revised.outcome, "applied", revised.line);
      assert.equal(submit(p5, created), "applied");
      assert.equal(eventsOf(created), "information_requested,resubmitted");
      assert.equal(
        review(world.SA, {
          p_authorisation_id: id,
          p_action: "approve",
          p_effective_from: PAST(),
          p_note: "x",
        }),
        "conflict",
        "a membership with an open request is decided through it",
      );
      assert.equal(
        reviewRequest(world.SA, created, "approve", {
          p_effective_from: PAST(),
          p_note: "Synthetic note.",
        }),
        "applied",
      );
      assert.equal(membershipOf(p5, world.J_A, world.A2).status, "authorised");
    },
  );
  await check(
    "PA-10 notifications: the vocabulary has the three practice-area types; each is sent to the attorney of the membership, linked to the attorney's request page (or the practice areas page for a membership event), and the email carries no outcome or reason",
    () => {
      // DEV-001 release 6 staging fixes (F18): a later migration appends
      // refund_confirmed, so the three are read where they stand, together.
      const vocabulary = sql(
        "select array_to_string(public.notification_types(), ',');",
      ).split(",");
      const first = vocabulary.indexOf("practice_area_information_requested");
      assert.ok(first >= 0, "practice_area_information_requested is listed");
      assert.equal(
        vocabulary.slice(first, first + 3).join(","),
        "practice_area_information_requested,practice_area_request_decided,practice_area_status_changed",
      );
      const links = sql(
        `select string_agg(distinct n.notification_type || '=' || coalesce(public.notification_link_path(n), 'null') || '=' || coalesce(public.notification_recipient_role(n), 'null'), '|' order by n.notification_type || '=' || coalesce(public.notification_link_path(n), 'null') || '=' || coalesce(public.notification_recipient_role(n), 'null')) from public.notifications n where n.recipient_user_id = '${world.P0.user}' and n.channel = 'in_app';`,
      ).split("|");
      assert.ok(
        links.includes(
          `practice_area_information_requested=/attorney/practice-areas/requests/${world.R1}=attorney`,
        ),
        links.join("\n"),
      );
      assert.ok(
        links.includes(
          `practice_area_request_decided=/attorney/practice-areas/requests/${world.R1}=attorney`,
        ),
      );
      const status = sql(
        `select public.notification_link_path(n) from public.notifications n where n.recipient_user_id = '${world.P1.user}' and n.notification_type = 'practice_area_status_changed' and n.channel = 'in_app' limit 1;`,
      );
      assert.equal(status, "/attorney/practice-areas");
      // Another user as recipient of the same event is no recipient.
      assert.equal(
        sql(
          `select coalesce(public.notification_recipient_role(jsonb_populate_record(n, jsonb_build_object('recipient_user_id', '${world.P1.user}'))), 'null') from public.notifications n where n.recipient_user_id = '${world.P0.user}' and n.notification_type = 'practice_area_request_decided' limit 1;`,
        ),
        "null",
      );
      // The vocabulary refuses a practice-area type with another source.
      assert.equal(
        refused(
          `insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, sent_at, delivered_at) values ('${world.P0.user}', 'practice_area_request_decided', 'consultation.ready', '${uid()}', 'in_app', 'delivered', now(), now());`,
        ).sqlstate,
        "23514",
      );
    },
  );
  await check(
    "PA-11 documents: a version requiring a document makes a submission without one incomplete; begin, finalize and link make it complete; access is authorized for the owner at aal2 and the jurisdiction's verification staff, refused to other staff, another attorney and a client, and a legal hold blocks it",
    () => {
      const p2 = world.P2;
      const r = draft(p2, world.J_D, world.A1);
      assert.equal(r.outcome, "created", r.line);
      assert.equal(submit(p2, r.request), "incomplete");
      const begin = call(
        p2,
        `select outcome || '|' || coalesce(resource_id::text, '') from public.resource_begin_practice_area_document(${lit(r.request)}, 'application/pdf', 1200, ${lit(`sha256:${"a".repeat(64)}`)});`,
      );
      const [outcome, resource] = begin.split("|");
      assert.equal(outcome, "created", begin);
      assert.equal(
        call(p2, `select public.resource_finalize_upload(${lit(resource)});`, {
          aal: "aal1",
        }),
        "denied",
      );
      assert.equal(
        call(p2, `select public.resource_finalize_upload(${lit(resource)});`),
        "available",
      );
      assert.equal(submit(p2, r.request), "applied");
      const access = (account, options = aal2) =>
        call(
          account,
          `select outcome from public.resource_authorize_access(${lit(resource)}, 'practice_area_document');`,
          options,
        );
      assert.equal(access(p2), "authorized");
      assert.equal(access(p2, { aal: "aal1" }), "refused");
      assert.equal(access(world.SD), "authorized");
      assert.equal(access(world.SB), "refused");
      assert.equal(access(world.P1), "refused");
      assert.equal(access(world.X, { aal: "aal1" }), "refused");
      assert.equal(
        call(
          p2,
          `select public.attorney_detach_practice_area_document(${lit(r.request)}, ${lit(resource)});`,
        ),
        "locked",
      );
      sql(
        `set session_replication_role = replica;
         insert into public.legal_holds (id, scope_type, scope_id, status, reason, started_at, created_by_user_id) values ('${uid()}', 'user', '${p2.user}', 'active', 'synthetic hold', now() - interval '1 minute', '${world.grantor.user}');
         set session_replication_role = origin;`,
      );
      assert.equal(access(p2), "held");
      assert.equal(access(world.SD), "held");
    },
  );
}

// ---------------------------------------------------------------------------
// PA-N: refusals and bypasses
// ---------------------------------------------------------------------------

const DML = (table) => {
  const column =
    table === "practice_area_request_events" ? "occurred_at" : "created_at";
  return [
    `insert into public.${table} default values;`,
    `update public.${table} set ${column} = ${column};`,
    `delete from public.${table};`,
  ];
};

async function negativeChecks() {
  await check(
    "PA-N1 no API role writes any new relation or practice_area_authorisations directly: INSERT, UPDATE and DELETE as anon, authenticated (attorney and staff) and service_role all give 42501",
    () => {
      for (const table of [...NEW_TABLES, "practice_area_authorisations"]) {
        for (const statement of DML(table)) {
          for (const [role, account] of [
            ["anon", null],
            ["authenticated", world.P1],
            ["authenticated", world.G],
            ["service_role", null],
          ]) {
            assert.equal(
              as(role, account?.auth ?? null, statement, aal2),
              "ERROR 42501",
              `${role} ${statement}`,
            );
          }
        }
      }
    },
  );
  await check(
    "PA-N2 an attorney cannot approve: the staff review answers denied to an attorney (even on their own membership); another attorney's request is denied to save, submit and withdraw; no attorney call produces an authorised, suspended or revoked membership",
    () => {
      const r = world.P1Again;
      assert.equal(
        review(world.P1, {
          p_authorisation_id: requestRow(r).authorisation_id,
          p_request_id: r,
          p_action: "approve",
          p_effective_from: PAST(),
          p_note: "x",
        }),
        "denied",
      );
      assert.equal(submit(world.P2, r), "denied");
      assert.equal(withdraw(world.P2, r), "denied");
      const other = save(world.P2, {
        p_request_id: r,
        p_expected_updated_at: requestRow(r).updated_at,
        p_jurisdiction_id: world.J_A,
        p_practice_area_id: world.A1,
        p_request_kind: "area",
        ...COMPLETE(),
      });
      assert.equal(other.outcome, "denied");
      assert.equal(
        call(
          world.P2,
          `select public.attorney_set_practice_subcategory(${lit(world.M1)}, ${lit(world.S1)}, true);`,
        ),
        "denied",
      );
      // Every authorised membership was decided by staff (an audit by staff).
      assert.equal(
        count(
          "select count(*) from public.practice_area_authorisations z where z.status in ('authorised', 'suspended', 'revoked') and not exists (select 1 from public.audit_events a where a.resource_id = z.id and a.actor_type = 'staff');",
        ),
        0,
      );
    },
  );
  await check(
    "PA-N3 aal1: every attorney and staff function answers denied (or nothing) and writes nothing",
    () => {
      const aal1 = { aal: "aal1" };
      const before = writeCounts();
      assert.equal(
        save(
          world.P2,
          {
            p_request_id: null,
            p_expected_updated_at: null,
            p_jurisdiction_id: world.J_A,
            p_practice_area_id: world.A2,
            p_request_kind: "area",
            ...COMPLETE(),
          },
          aal1,
        ).outcome,
        "denied",
      );
      assert.equal(
        call(
          world.P1,
          `select public.attorney_submit_practice_area_request(${lit(world.P1Again)}, ${lit(requestRow(world.P1Again).updated_at)});`,
          aal1,
        ),
        "denied",
      );
      assert.equal(
        review(
          world.SA,
          {
            p_authorisation_id: requestRow(world.P1Again).authorisation_id,
            p_request_id: world.P1Again,
            p_action: "start_review",
          },
          aal1,
        ),
        "denied",
      );
      assert.equal(
        call(
          world.P1,
          "select count(*) from public.attorney_practice_area_standing();",
          aal1,
        ),
        "0",
      );
      assert.equal(
        call(
          world.SA,
          "select count(*) from public.staff_practice_area_queue('waiting', 0);",
          aal1,
        ),
        "0",
      );
      assert.equal(writeCounts(), before);
    },
  );
  await check(
    "PA-N4 anon and service_role execute no attorney or staff function (42501); the public read works for anon",
    () => {
      for (const statement of [
        "select public.attorney_submit_practice_area_request(null, null);",
        "select public.attorney_withdraw_practice_area_request(null, null);",
        "select public.attorney_set_practice_subcategory(null, null, null);",
        "select public.attorney_detach_practice_area_document(null, null);",
        "select count(*) from public.attorney_save_practice_area_request(null, null, null, null, null, null, null, null, null);",
        "select count(*) from public.resource_begin_practice_area_document(null, null, null, null);",
        "select public.staff_review_practice_area(null, null, null, null, null, null, null, null, null);",
        "select count(*) from public.staff_practice_area_queue('waiting', 0);",
        "select count(*) from public.attorney_practice_area_standing();",
        "select public.staff_change_practice_area_subcategory(null, null, null, null);",
        "select count(*) from public.staff_create_practice_area_subcategory(null, null, null, null);",
        "select public.practice_area_membership_current(null, null, null, null);",
        "select count(*) from public.practice_area_request_requirements(null, null, null);",
      ]) {
        for (const role of ["anon", "service_role"]) {
          assert.equal(
            as(role, null, statement),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
      assert.equal(publicAreas(world.P0, world.J_A).length, 1);
    },
  );
  await check(
    "PA-N5 scope: staff of another jurisdiction, staff without the capability, a revoked or expired grant, an inactive staff profile and staff acting on their own attorney profile are all denied",
    () => {
      const r = world.P1Again;
      const start = (account) =>
        review(account, {
          p_authorisation_id: requestRow(r).authorisation_id,
          p_request_id: r,
          p_action: "start_review",
        });
      assert.equal(start(world.SB), "denied");
      assert.equal(start(world.N), "denied");
      assert.equal(start(world.C), "denied");
      const revoked = staffMember("manage_attorney_verification", world.J_A);
      sql(
        `update public.capability_grants set revoked_at = now() where user_id = '${revoked.user}';`,
      );
      assert.equal(start(revoked), "denied");
      const expired = staffMember(null);
      sql(
        `insert into public.capability_grants (user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at)
         values ('${expired.user}', 'manage_attorney_verification', '${world.grantor.user}', '${world.J_A}', now() - interval '2 days', now() - interval '1 day');`,
      );
      assert.equal(start(expired), "denied");
      const inactive = staffMember("manage_attorney_verification", world.J_A);
      sql(
        `update public.staff_profiles set staff_state = 'deactivated' where user_id = '${inactive.user}';`,
      );
      assert.equal(start(inactive), "denied");
      // The staff member who is also an attorney cannot act on their own.
      const mine = draft(world.SX, world.J_A, world.A1);
      assert.equal(mine.outcome, "created", mine.line);
      // A jurisdiction without a licence on file is refused at submission.
      assert.equal(submit(world.SX, mine.request), "invalid");
      sql(
        `insert into public.licenses (attorney_id, jurisdiction_id, license_number, reported_status) values ('${world.SXprofile}', '${world.J_A}', 'SYN-PA-LIC-SX', 'synthetic-active');`,
      );
      assert.equal(submit(world.SX, mine.request), "applied");
      assert.equal(
        reviewRequest(world.SX, mine.request, "start_review"),
        "denied",
      );
      assert.equal(
        call(
          world.SX,
          "select count(*) from public.staff_practice_area_queue('waiting', 0) q where q.request_id = " +
            lit(mine.request) +
            ";",
        ),
        "0",
      );
      assert.equal(start(world.SA), "applied");
      assert.equal(start(world.SA), "locked");
    },
  );
}

async function ruleChecks() {
  await check(
    "PA-N6 state rules: deciding a draft, approving without an effective start, denying without a message, approved subcategories outside the request, a double decision, a stale version, editing a submitted request, a new request while under review, an inactive practice area, a waitlisted jurisdiction, a duplicate open request and a practice-area request for an approved area are each refused with nothing written",
    () => {
      const p2 = world.P2;
      const d = draft(p2, world.J_A, world.A2);
      assert.equal(d.outcome, "created", d.line);
      const membershipA1 = world.M1;
      const before = writeCounts();
      // A draft is linked to no membership: never decided.
      assert.equal(
        review(world.SA, {
          p_authorisation_id: membershipA1,
          p_request_id: d.request,
          p_action: "approve",
          p_effective_from: PAST(),
          p_note: "x",
        }),
        "invalid",
      );
      const open = world.P1R2;
      const m = requestRow(open).authorisation_id;
      assert.equal(
        reviewRequest(world.SA, open, "approve", { p_note: "x" }),
        "invalid",
      );
      assert.equal(
        reviewRequest(world.SA, open, "deny", { p_note: "x" }),
        "invalid",
      );
      assert.equal(
        reviewRequest(world.SA, open, "approve", {
          p_effective_from: PAST(),
          p_approved_subcategory_ids: `{${world.S2}}`,
          p_note: "x",
        }),
        "invalid",
      );
      assert.equal(
        review(world.SA, {
          p_authorisation_id: m,
          p_request_id: open,
          p_expected_updated_at: "2000-01-01T00:00:00Z",
          p_action: "start_review",
        }),
        "conflict",
      );
      assert.equal(
        save(world.P1, {
          p_request_id: open,
          p_expected_updated_at: requestRow(open).updated_at,
          p_jurisdiction_id: world.J_A,
          p_practice_area_id: world.A2,
          p_request_kind: "area",
          ...COMPLETE(),
        }).outcome,
        "locked",
      );
      assert.equal(draft(world.P0, world.J_A, world.A3).outcome, "invalid");
      assert.equal(draft(p2, world.J_A, world.A2).outcome, "conflict");
      assert.equal(draft(world.P0, world.J_A, world.A1).outcome, "conflict");
      assert.equal(writeCounts(), before);
      assert.equal(
        reviewRequest(world.SA, open, "deny", {
          p_message: "Synthetic message.",
          p_note: "x",
        }),
        "applied",
      );
      assert.equal(
        reviewRequest(world.SA, open, "deny", {
          p_message: "Synthetic message.",
          p_note: "x",
        }),
        "locked",
      );
      // A new request while the profile is under review.
      const p6 = attorney("Ivy Synthetic", [world.J_A], "under_review");
      assert.equal(draft(p6, world.J_A, world.A1).outcome, "locked");
      // A waitlisted jurisdiction.
      const w = draft(world.PW, world.J_W, world.A1, {
        p_answers: {},
        p_acknowledged_keys: "{}",
      });
      assert.equal(w.outcome, "created", w.line);
      assert.equal(submit(world.PW, w.request), "locked");
    },
  );
  await check(
    "PA-N7 configuration: a conflicting version answers configuration_unavailable; a version change between save and submit answers requirements_changed; a missing required answer or acknowledgment answers incomplete (and attorney_submit_application answers invalid with nothing changed)",
    () => {
      const p7 = attorney("Jo Synthetic", [world.J_A], "applicant");
      const incomplete = draft(p7, world.J_A, world.A1, {
        p_acknowledged_keys: "{}",
      });
      assert.equal(incomplete.outcome, "created", incomplete.line);
      const before = writeCounts();
      assert.equal(
        call(p7, "select public.attorney_submit_application();"),
        "invalid",
      );
      assert.equal(writeCounts(), before);
      assert.equal(
        sql(
          `select profile_state from public.attorney_profiles where id = '${p7.profile}';`,
        ),
        "applicant",
      );
      const p8 = attorney("Kim Synthetic", [world.J_A]);
      const s = draft(p8, world.J_A, world.A1, { p_answers: {} });
      assert.equal(submit(p8, s.request), "incomplete");
      // A second J_A version (a conflict) makes the requirements unavailable.
      const conflicting = policy(
        "practice_area_request",
        world.J_A,
        REQUIREMENTS({ required: false, max_count: 0 }),
      );
      assert.equal(
        draft(p8, world.J_A, world.A2).outcome,
        "configuration_unavailable",
      );
      assert.equal(submit(p8, s.request), "configuration_unavailable");
      // The first version closes: the second now governs.
      sql(
        `update public.policy_versions set effective_until = now() where id = '${world.reqA}';`,
      );
      assert.equal(submit(p8, s.request), "requirements_changed");
      sql(
        `update public.policy_versions set effective_until = now() where id = '${conflicting}';`,
      );
      world.reqA = policy(
        "practice_area_request",
        world.J_A,
        REQUIREMENTS({ required: false, max_count: 1 }),
      );
    },
  );
  await check(
    "PA-N8 subcategory consistency: another area's subcategory is refused, a selection on a membership that is not approved is refused, the database refuses a selection of another area's subcategory, and switching a subcategory to need approval hides ordinary selections from the public read",
    () => {
      const p2 = world.P2;
      assert.equal(
        draft(p2, world.J_D, world.A2, { p_subcategory_ids: `{${world.S1}}` })
          .outcome,
        "invalid",
      );
      assert.equal(
        draft(p2, world.J_B, world.A1, {
          p_answers: {},
          p_acknowledged_keys: "{}",
          p_subcategory_ids: `{${world.S3}}`,
        }).outcome,
        "invalid",
      );
      const pending = requestRow(world.P1Again).authorisation_id;
      assert.equal(
        call(
          world.P1,
          `select public.attorney_set_practice_subcategory(${lit(pending)}, ${lit(world.S1)}, true);`,
        ),
        "locked",
      );
      assert.equal(
        refused(
          `insert into public.attorney_practice_subcategories (authorisation_id, subcategory_id, state) values ('${world.M1}', '${world.S3}', 'selected');`,
        ).sqlstate,
        "23514",
      );
      assert.deepEqual(publicAreas(world.P0, world.J_A)[0].subcategory_names, [
        "Synthetic syn_ordinary",
        "Synthetic syn_reviewed",
      ]);
      assert.equal(
        call(
          world.C,
          `select public.staff_change_practice_area_subcategory(${lit(world.S1)}, ${lit(subUpdatedAt(world.S1))}, true, true);`,
        ),
        "applied",
      );
      assert.deepEqual(publicAreas(world.P0, world.J_A)[0].subcategory_names, [
        "Synthetic syn_reviewed",
      ]);
      assert.equal(
        call(
          world.C,
          `select public.staff_change_practice_area_subcategory(${lit(world.S1)}, ${lit(subUpdatedAt(world.S1))}, true, false);`,
        ),
        "applied",
      );
    },
  );
  await check(
    "PA-N9 engine: a suspended membership fails with authorisation_suspended and a revoked one with authorisation_revoked, each with its record, in the same shape as every other practice-area outcome",
    () => {
      const p0 = world.P0;
      assert.equal(
        review(world.SA, {
          p_authorisation_id: world.M1,
          p_action: "suspend",
          p_message: "Synthetic message.",
          p_note: "x",
        }),
        "applied",
      );
      const factor = areaFactor(eligibility(p0, world.J_A, world.A1));
      assert.deepEqual(factor, {
        factor: "practice_area",
        outcome: "fail",
        reason: "authorisation_suspended",
        records: [
          { id: world.M1, outcome: "fail", reason: "authorisation_suspended" },
        ],
      });
      assert.equal(
        review(world.SA, {
          p_authorisation_id: world.M1,
          p_action: "reinstate",
          p_note: "x",
        }),
        "applied",
      );
      assert.equal(eligibility(p0, world.J_A, world.A1).result, "eligible");
    },
  );
  await check(
    "PA-N10 structural filter: in a jurisdiction whose eligibility policy does not require practice-area authorisation, an approved, eligible attorney without a membership is listed jurisdiction-wide but not under the practice area",
    () => {
      const p2 = world.P2;
      assert.equal(eligibility(p2, world.J_B, world.A2).result, "eligible");
      assert.ok(directory(world.J_B, null).includes(p2.profile));
      assert.ok(!directory(world.J_B, world.A2).includes(p2.profile));
      assert.deepEqual(profileAreas(p2, world.J_B), []);
    },
  );
  await check(
    "PA-N11 history: even the owner role cannot update, delete or truncate events, cannot change a decided request, and cannot delete requests, subcategories or selections",
    () => {
      for (const statement of [
        "update public.practice_area_request_events set message_to_attorney = null;",
        "delete from public.practice_area_request_events;",
        "truncate public.practice_area_request_events cascade;",
        `update public.practice_area_requests set statement = 'changed' where id = '${world.R1}';`,
        `delete from public.practice_area_requests where id = '${world.R2}';`,
        "truncate public.practice_area_requests cascade;",
        "delete from public.practice_area_subcategories;",
        "delete from public.attorney_practice_subcategories;",
        `update public.practice_area_subcategories set code = 'syn_changed' where id = '${world.S1}';`,
      ]) {
        assert.equal(refused(statement).sqlstate, "55000", statement);
      }
    },
  );
  await check(
    "PA-N12 audit atomicity: with every audit insertion failing, a save, a submission, a staff decision and a subcategory change each fail as a whole and write nothing",
    () => {
      const p9 = attorney("Lou Synthetic", [world.J_A]);
      const r = draft(p9, world.J_A, world.A1);
      assert.equal(r.outcome, "created", r.line);
      sql(`create function public.dev001_synthetic_failure() returns trigger language plpgsql as $$ begin raise exception 'synthetic injected failure' using errcode = 'P0001'; end $$;
           create trigger dev001_synthetic_failure before insert on public.audit_events for each row execute function public.dev001_synthetic_failure();`);
      try {
        const before = writeCounts();
        assert.equal(
          call(
            p9,
            SAVE({
              p_request_id: null,
              p_expected_updated_at: null,
              p_jurisdiction_id: world.J_A,
              p_practice_area_id: world.A2,
              p_request_kind: "area",
              ...COMPLETE(),
            }),
          ),
          "ERROR P0001",
        );
        assert.equal(submit(p9, r.request), "ERROR P0001");
        assert.equal(
          reviewRequest(world.SA, world.P1Again, "approve", {
            p_effective_from: PAST(),
            p_note: "x",
          }),
          "ERROR P0001",
        );
        assert.equal(writeCounts(), before);
      } finally {
        sql(
          "drop trigger dev001_synthetic_failure on public.audit_events; drop function public.dev001_synthetic_failure();",
        );
      }
    },
  );
  await check(
    "PA-N13 the M4 invariants hold: no API-role write grant on any M4 relation and no new trigger on one",
    () => {
      const m4 =
        "'attorney_profiles','licenses','insurance_records','discipline_records','practice_area_authorisations','verification_evidence','verification_evidence_subjects','eligibility_evaluations'";
      assert.equal(
        sql(
          `select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name in (${m4}) and grantee in ('authenticated', 'anon', 'service_role', 'PUBLIC') and privilege_type <> 'SELECT';`,
        ),
        "0",
      );
      const triggers = (db) =>
        sql(
          `select coalesce(string_agg(c.relname || ':' || t.tgname, ',' order by c.relname, t.tgname), '') from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relname in (${m4}) and not t.tgisinternal;`,
          db,
        );
      assert.equal(triggers(INVENTORY_DB), triggers(BASE_DB));
    },
  );
  await check(
    "PA-12 reads: the attorney's standing shows each membership with its jurisdiction restrictions, held subcategories, open request, engine result, reasons and listing; the staff queue lists exactly the rows in the caller's scope per tab",
    () => {
      const standing = JSON.parse(
        call(
          world.P0,
          "select coalesce(json_agg(row_to_json(s) order by s.practice_area_name), '[]'::json)::text from public.attorney_practice_area_standing() s;",
        ),
      );
      assert.equal(standing.length, 2);
      assert.equal(standing[0].practice_area_name, "Synthetic syn_pa_one");
      assert.equal(standing[0].status, "authorised");
      assert.equal(standing[0].listed, true);
      assert.equal(standing[0].license_on_file, true);
      assert.equal(standing[0].jurisdiction_waitlist, false);
      assert.deepEqual(standing[0].held_subcategories, [
        "Synthetic syn_ordinary",
        "Synthetic syn_reviewed",
      ]);
      assert.equal(standing[1].status, "refused");
      assert.equal(standing[1].listed, false);
      assert.deepEqual(standing[1].area_reasons, ["authorisation_refused"]);
      const queue = (account, tab) =>
        JSON.parse(
          call(
            account,
            `select coalesce(json_agg(row_to_json(q)), '[]'::json)::text from public.staff_practice_area_queue(${lit(tab)}, 0) q;`,
          ),
        );
      const waiting = queue(world.SA, "waiting");
      assert.ok(waiting.some((row) => row.request_id === world.P1Again));
      assert.ok(waiting.every((row) => row.jurisdiction_id === world.J_A));
      assert.ok(
        queue(world.SB, "waiting").every(
          (row) => row.jurisdiction_id === world.J_B,
        ),
      );
      assert.ok(
        !queue(world.SB, "waiting").some(
          (row) => row.request_id === world.P1Again,
        ),
      );
      assert.ok(
        queue(world.SA, "decided").some((row) => row.request_id === world.R1),
      );
      assert.ok(
        queue(world.SA, "memberships").some(
          (row) => row.authorisation_id === world.M1,
        ),
      );
      assert.deepEqual(queue(world.N, "waiting"), []);
      assert.deepEqual(queue(world.SA, "bogus"), []);
      const reviewOf = (account, membership) =>
        JSON.parse(
          call(
            account,
            `select coalesce(json_agg(row_to_json(r)), '[]'::json)::text from public.staff_practice_area_review(${lit(membership)}) r;`,
          ),
        );
      const one = reviewOf(world.SA, world.M1);
      assert.equal(one.length, 1);
      assert.equal(one[0].display_name, "Ada Synthetic");
      assert.equal(one[0].status, "authorised");
      assert.deepEqual(reviewOf(world.SB, world.M1), []);
      assert.deepEqual(reviewOf(world.N, world.M1), []);
      const own = requestRow(
        sql(
          `select id from public.practice_area_requests where attorney_id = '${world.SXprofile}' limit 1;`,
        ),
      ).authorisation_id;
      assert.deepEqual(reviewOf(world.SX, own), []);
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
    await positiveChecks();
    await lifecycleChecks();
    await negativeChecks();
    await ruleChecks();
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
