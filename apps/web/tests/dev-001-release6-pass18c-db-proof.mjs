// DEV-001 disposable PostgreSQL proof: release 6, pass 18c (the owner's
// direction of 2026-12-05, DEC-20261205-REFERENCE-CATALOGS, and owner decision
// #40, DEC-20261205-AUTHENTICATOR-RESET): migrations
// 20261216010000_dev_001_reference_catalogs (the 50 states and the District of
// Columbia as unsupported jurisdictions and the practice-area library with its
// specializations, inserted only where absent),
// 20261216020000_dev_001_catalog_management (the staff reads of the
// jurisdiction management page and the practice-area library, the dependency
// summary, and the audited rename and delete commands) and
// 20261216030000_dev_001_authenticator_reset (the staff-assisted
// lost-authenticator reset). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-pass18c-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54436). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users, an auth.uid() that reads request.jwt.claim.sub, an
// auth.mfa_factors shaped as the identity provider's own and an auth.sessions
// with the provider's user and assurance columns), the hosted platform's
// default privileges, and a no-op public.rls_auto_enable() are synthetic
// objects of this cluster only. Every migration is applied unmodified, in
// order, each in one transaction. The main database stops before the three
// migrations, is given pre-existing synthetic catalog rows (as a staff member
// would have created them), and is then migrated through each of them in
// turn, so the rows the reference catalogs found are compared before and
// after; the reference-catalog migration is then applied a second time to
// show it inserts nothing. The three migrations are pinned by SHA-256.
//
// Every account, profile, licence, factor, session, authorisation, request,
// policy value and option is synthetic test data created by the owner role in
// this disposable cluster (operational rows planted with triggers bypassed
// where only a read or a reference is under proof). Request sessions are
// modelled as PostgREST sets them from a verified JWT (aal1 unless a check
// says aal2).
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

// Every synthetic account here that acts as an attorney has enrolled a second
// factor, recorded once in users.mfa_enrolled_at under the recording flag its
// guard requires (DEC-20261201-MFA-ACTIVATION, migration 20261213010000).
const ENROLLED = (user) =>
  `do $enrolled$ begin perform set_config('rosuno.mfa_record', 'on', true); update public.users set mfa_enrolled_at = statement_timestamp() where id = '${user}'; end $enrolled$;`;

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54436;
const DB = "rosuno_dev001_release6_18c_proof";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261215010000_dev_001_booking_flow_reads.sql";
const CATALOGS = "20261216010000_dev_001_reference_catalogs.sql";
const MANAGEMENT = "20261216020000_dev_001_catalog_management.sql";
const RESET = "20261216030000_dev_001_authenticator_reset.sql";
const OWN_MIGRATIONS = Object.freeze([CATALOGS, MANAGEMENT, RESET]);
const OWN_SHA256 = Object.freeze({
  [CATALOGS]:
    "7c016dd74188f6d9ad48fbc7d13e236199c1db3e72e6401ead0239f01182e0b2",
  [MANAGEMENT]:
    "fc831828a3296b9330fb8cb9b9f14b8a65d6be408cee5f5800e541e173d36b71",
  [RESET]: "1adc27845f8bf602762bbf955c177ad772edfa8983aab1f473054371e0445510",
});
const OWN_SEQUENCES = Object.freeze({
  [CATALOGS]: 113,
  [MANAGEMENT]: 114,
  [RESET]: 115,
});
const OWN_DECISIONS = Object.freeze({
  [CATALOGS]: ["DEC-20261205-REFERENCE-CATALOGS"],
  [MANAGEMENT]: ["DEC-20261205-REFERENCE-CATALOGS"],
  [RESET]: ["DEC-20261201-MFA-ACTIVATION", "DEC-20261205-AUTHENTICATOR-RESET"],
});
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

// The fifty states and the District of Columbia by USPS code.
const STATES = Object.freeze({
  AK: "Alaska",
  AL: "Alabama",
  AR: "Arkansas",
  AZ: "Arizona",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DC: "District of Columbia",
  DE: "Delaware",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  IA: "Iowa",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  MA: "Massachusetts",
  MD: "Maryland",
  ME: "Maine",
  MI: "Michigan",
  MN: "Minnesota",
  MO: "Missouri",
  MS: "Mississippi",
  MT: "Montana",
  NC: "North Carolina",
  ND: "North Dakota",
  NE: "Nebraska",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NV: "Nevada",
  NY: "New York",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VA: "Virginia",
  VT: "Vermont",
  WA: "Washington",
  WI: "Wisconsin",
  WV: "West Virginia",
  WY: "Wyoming",
});

const LIBRARY = Object.freeze(
  [
    "adoption",
    "animal_law",
    "bankruptcy",
    "business_formation",
    "cannabis",
    "civil_litigation",
    "civil_rights",
    "construction",
    "consumer_protection",
    "contracts",
    "criminal_defense",
    "debt_collections",
    "defamation",
    "disability_rights",
    "education",
    "elder_law",
    "employment",
    "entertainment_media",
    "environmental",
    "estate_planning",
    "family",
    "foreclosure",
    "health_care",
    "immigration",
    "insurance",
    "intellectual_property",
    "juvenile",
    "land_use_zoning",
    "landlord_tenant",
    "medical_malpractice",
    "military_veterans",
    "name_change",
    "nonprofits",
    "personal_injury",
    "privacy_data",
    "probate_estates",
    "product_liability",
    "public_benefits",
    "real_estate",
    "securities_investments",
    "small_business",
    "social_security_disability",
    "tax",
    "technology_internet",
    "workers_compensation",
  ].sort(),
);

// The relations the reference catalogs must leave exactly as they were.
const UNTOUCHED = Object.freeze([
  "practice_area_authorisations",
  "practice_area_presentations",
  "practice_area_requests",
  "attorney_practice_subcategories",
  "launch_gates",
  "launch_gate_evaluations",
  "launch_authorizations",
  "jurisdiction_regulatory_modes",
  "jurisdiction_assessments",
  "service_areas",
  "policy_versions",
  "capability_grants",
  "licenses",
  "audit_events",
]);

const report = {
  proof:
    "DEV-001 release 6 pass 18c reference catalogs, catalog management and authenticator reset, disposable local PostgreSQL proof",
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

// The SQLSTATE of an owner script that must fail, in its own transaction.
function refused(script, db = DB) {
  const result = psql(["begin;", script, "commit;"].join("\n"), db);
  assert.notEqual(result.status, 0, `expected a refusal: ${script}`);
  return sqlstateOf(result.stderr);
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

// The session lines of one request: a role, a JWT subject and the JWT claims.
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

// Every output line of one statement as a request.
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

// The SQLSTATE of a request that must fail.
function refusedAs(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "rollback;",
      "",
    ].join("\n"),
  );
  assert.notEqual(result.status, 0, `expected a refusal: ${statement}`);
  return sqlstateOf(result.stderr);
}

const uid = () => randomUUID();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const FIXTURE = `
create database ${DB} template template0 encoding 'UTF8' locale 'C';
\\connect ${DB}
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create type auth.factor_type as enum ('totp', 'webauthn', 'phone');
create type auth.factor_status as enum ('unverified', 'verified');
create table auth.mfa_factors (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  friendly_name text,
  factor_type auth.factor_type not null,
  status auth.factor_status not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  aal text,
  created_at timestamptz not null default now()
);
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-18c-db-proof-"),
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

// Applies one file in one transaction; answers its notices.
function applyFile(file) {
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
      DB,
    ],
    fs.readFileSync(path.join(MIGRATIONS, file), "utf8"),
  );
  assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  return [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map((m) => m[1]);
}

// The three migrations' order and registration.
function checkRegistration(files) {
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
  const decisions = JSON.parse(
    fs.readFileSync(
      path.join(REPOSITORY_ROOT, "governance/decision-log.json"),
      "utf8",
    ),
  ).decisions;
  const registration = {};
  let previous = PREVIOUS_MIGRATION;
  for (const file of OWN_MIGRATIONS) {
    const at = files.indexOf(file);
    assert.ok(at > 0, `${file} is present`);
    assert.equal(files[at - 1], previous, `${file} follows ${previous}`);
    const id = file.replace(/\.sql$/, "");
    const before = registered.find(
      (m) => m.migration_id === previous.replace(/\.sql$/, ""),
    );
    const row = registered.find(
      (m) => m.artifact_path === `supabase/migrations/${file}`,
    );
    assert.ok(row, `${file} is registered`);
    assert.equal(row.migration_id, id);
    assert.equal(row.migration_kind, "product");
    assert.equal(row.sequence, before.sequence + 1);
    assert.equal(row.sequence, OWN_SEQUENCES[file]);
    assert.deepEqual(row.depends_on, [previous.replace(/\.sql$/, "")]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    for (const decision of OWN_DECISIONS[file]) {
      assert.ok(row.decision_refs.includes(decision), `${id} ${decision}`);
      assert.ok(
        decisions.some((d) => d.decision_id === decision),
        `${decision} is in the decision log`,
      );
      assert.ok(program.decision_refs.includes(decision), decision);
    }
    assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
    assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
    registration[id] = {
      sequence: row.sequence,
      lifecycle: assertRegisteredLifecycle(row),
    };
    previous = file;
  }
  const last = files.indexOf(RESET);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(last + 1), [], RESET);
  registration.later = files.slice(last + 1);
  return registration;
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
    process.stderr.write(`[dev-001-release6-18c-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-release6-18c-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic people and records (test data only)
// ---------------------------------------------------------------------------

const world = { licences: 0 };

function newAccount({ enrolled = true } = {}) {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     ${enrolled ? ENROLLED(user) : ""}`,
  );
  return { auth, user };
}

function staffMember(capabilities, jurisdiction = null) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  for (const capability of capabilities) {
    sql(
      `insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${account.user}', ${lit(capability)}, '${world.owner?.user ?? account.user}', ${lit(jurisdiction)}, now() - interval '1 day', null, null);`,
    );
  }
  return account;
}

function attorneyProfile(account, name, stage = "approved") {
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', '${stage}', ${lit(name)}, 6);`,
  );
  return profile;
}

function attorney(name, stage = "approved") {
  const account = newAccount();
  const profile = attorneyProfile(account, name, stage);
  return { ...account, profile, name };
}

function factor(account, status = "verified") {
  const id = uid();
  sql(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status) values ('${id}', '${account.auth}', 'synthetic', 'totp', '${status}');`,
  );
  return id;
}

function authSession(account, aal = "aal2") {
  sql(
    `insert into auth.sessions (id, user_id, aal) values ('${uid()}', '${account.auth}', '${aal}');`,
  );
}

const plant = (statements) =>
  sql(
    `set session_replication_role = replica;\n${statements}\nreset session_replication_role;`,
  );

function licence(profile, jurisdiction) {
  world.licences += 1;
  plant(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${uid()}', '${profile}', '${jurisdiction}', 'SYN-18C-LIC-${String(world.licences).padStart(4, "0")}', 'synthetic-active');`,
  );
}

function authorise(profile, jurisdiction, area) {
  const id = uid();
  plant(
    `insert into public.practice_area_authorisations (id, attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from)
     values ('${id}', '${profile}', '${jurisdiction}', '${area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
  );
  return id;
}

function areaRequest(profile, jurisdiction, area, requestState) {
  plant(
    `insert into public.practice_area_requests (id, attorney_id, jurisdiction_id, practice_area_id, authorisation_id, origin, request_kind, state, submitted_at, decided_at)
     values ('${uid()}', '${profile}', '${jurisdiction}', '${area}', '${uid()}', 'application', 'area', '${requestState}', now() - interval '1 hour', ${requestState === "denied" ? "now()" : "null"});`,
  );
}

const jurisdictionOf = (code) =>
  sql(`select id from public.jurisdictions where code = '${code}';`);
const areaOf = (code) =>
  sql(`select id from public.practice_areas where code = '${code}';`);

const tableDigest = (relation) =>
  sql(
    `select count(*) || ':' || coalesce(md5(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text)), '') from public.${relation} as t;`,
  );

function snapshot() {
  const out = {};
  for (const relation of [
    "jurisdictions",
    "practice_areas",
    "practice_area_subcategories",
    ...UNTOUCHED,
  ]) {
    out[relation] = tableDigest(relation);
  }
  return out;
}

const counts = (relation) =>
  Number(sql(`select count(*) from public.${relation};`));

// Rows staff created before the reference catalogs (pre-existing codes).
function plantPreexisting() {
  world.owner = newAccount();
  world.pre = {
    CA: uid(),
    SYN: uid(),
    criminal: uid(),
    synArea: uid(),
    dui: uid(),
  };
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values
       ('${world.pre.CA}', 'CA', 'Synthetic California', 'synthetic', 'waitlist'),
       ('${world.pre.SYN}', 'SYN_STAGING_1', 'Synthetic Staging Jurisdiction', 'synthetic', 'unsupported');
     insert into public.practice_areas (id, code, name, active) values
       ('${world.pre.criminal}', 'criminal_defense', 'Criminal Defense', false),
       ('${world.pre.synArea}', 'syn_area_one', 'Synthetic area one', true);
     insert into public.practice_area_subcategories (id, practice_area_id, code, name, active, approval_required)
       values ('${world.pre.dui}', '${world.pre.criminal}', 'dui_dwi', 'Synthetic impaired driving', false, true);`,
  );
  world.preRows = sql(
    `select string_agg(to_jsonb(t)::text, '|' order by t.id) from (
       select j.id, to_jsonb(j) as r from public.jurisdictions as j where j.id in ('${world.pre.CA}', '${world.pre.SYN}')
       union all select a.id, to_jsonb(a) from public.practice_areas as a where a.id in ('${world.pre.criminal}', '${world.pre.synArea}')
       union all select c.id, to_jsonb(c) from public.practice_area_subcategories as c where c.id = '${world.pre.dui}'
     ) as t;`,
  );
}

function preRowsNow() {
  return sql(
    `select string_agg(to_jsonb(t)::text, '|' order by t.id) from (
       select j.id, to_jsonb(j) as r from public.jurisdictions as j where j.id in ('${world.pre.CA}', '${world.pre.SYN}')
       union all select a.id, to_jsonb(a) from public.practice_areas as a where a.id in ('${world.pre.criminal}', '${world.pre.synArea}')
       union all select c.id, to_jsonb(c) from public.practice_area_subcategories as c where c.id = '${world.pre.dui}'
     ) as t;`,
  );
}

function migrate() {
  const files = migrationFiles();
  report.migrations.registration = checkRegistration(files);
  report.migrations.sha256 = Object.fromEntries(
    OWN_MIGRATIONS.map((f) => [
      f,
      sha256(fs.readFileSync(path.join(MIGRATIONS, f))),
    ]),
  );
  sql(ROLES, "postgres");
  sql(FIXTURE, "postgres");
  const first = files.indexOf(CATALOGS);
  for (const file of files.slice(0, first)) {
    applyFile(file);
  }
  sql("select public.record_deployment_environment('development', null);");
  plantPreexisting();
  world.before = snapshot();
  report.migrations.notices = {};
  report.migrations.notices[CATALOGS] = applyFile(CATALOGS);
  world.afterCatalogs = snapshot();
  world.preRowsAfter = preRowsNow();
  report.migrations.notices[MANAGEMENT] = applyFile(MANAGEMENT);
  world.afterManagement = snapshot();
  report.migrations.notices[RESET] = applyFile(RESET);
  world.afterReset = snapshot();
  // DEV-001 (release 6 pass 18d): the reference catalogs once more, right
  // after this pass's migrations (nothing is inserted); every later
  // migration is applied after the reset's own checks (applyLater), because
  // owner decision #52 (20261217010000) closes this pass's single-method
  // reset. None of the later migrations touches a catalog relation.
  report.migrations.notices.rerun = applyFile(CATALOGS);
  world.afterRerun = snapshot();
  world.files = files;
}

function applyLater() {
  const files = world.files;
  world.beforeLater = snapshot();
  for (const file of files.slice(files.indexOf(RESET) + 1)) {
    applyFile(file);
  }
  // DEV-001 (release 6 pass 18d): the later migrations change no catalog
  // or dependent relation.
  world.afterLater = snapshot();
  report.migrations.applied = files.length;
}

// ---------------------------------------------------------------------------
// MIG and CAT: the migrations and the reference catalogs
// ---------------------------------------------------------------------------

async function catalogChecks() {
  await check(
    "MIG-1 the three migrations follow the booking flow reads migration in order, their bytes are the pinned bytes, each is registered with its sequence (113, 114, 115), the Program work item and decision, its own decisions (in the decision log and on the Program work item) and a valid lifecycle, every later migration is registered, and each applies without notices",
    () => {
      assert.deepEqual(report.migrations.sha256, OWN_SHA256);
      for (const [file, notices] of Object.entries(report.migrations.notices)) {
        assert.deepEqual(notices, [], file);
      }
      return report.migrations.registration;
    },
  );
  await check(
    "CAT-1 the jurisdictions are exactly the 50 states and the District of Columbia by USPS code (with the synthetic one staff created): each new one named, of region type State (District for DC) and unsupported; the code staff already held (CA) is left exactly as it was",
    () => {
      const rows = sql(
        `select string_agg(code || '=' || name || '=' || region_type || '=' || lifecycle_state, ',' order by code) from public.jurisdictions where code <> 'SYN_STAGING_1';`,
      ).split(",");
      const expected = Object.entries(STATES)
        .map(([code, name]) =>
          code === "CA"
            ? "CA=Synthetic California=synthetic=waitlist"
            : `${code}=${name}=${code === "DC" ? "District" : "State"}=unsupported`,
        )
        .sort();
      assert.deepEqual(rows, expected);
      assert.equal(counts("jurisdictions"), 52);
      assert.equal(world.preRowsAfter, world.preRows);
      return { jurisdictions: rows.length };
    },
  );
  await check(
    "CAT-2 the practice areas are exactly the 45-area library (with the synthetic one staff created), each new one active; the code staff already held (criminal_defense, planted inactive and named 'Criminal Defense') keeps its name and stays inactive; every area has at least three specializations, each new one active and needing no approval, and the specialization staff already held keeps its name, state and approval rule",
    () => {
      const codes = sql(
        "select string_agg(code, ',' order by code) from public.practice_areas where code <> 'syn_area_one';",
      ).split(",");
      assert.deepEqual(codes, LIBRARY);
      assert.equal(
        sql(
          "select count(*) from public.practice_areas where code not in ('criminal_defense', 'syn_area_one') and not active;",
        ),
        "0",
      );
      assert.equal(
        sql(
          `select name || ':' || active from public.practice_areas where id = '${world.pre.criminal}';`,
        ),
        "Criminal Defense:false",
      );
      assert.equal(
        sql(
          "select count(*) from public.practice_areas as a where a.code <> 'syn_area_one' and (select count(*) from public.practice_area_subcategories as c where c.practice_area_id = a.id) < 3;",
        ),
        "0",
      );
      assert.equal(
        sql(
          `select count(*) from public.practice_area_subcategories where id <> '${world.pre.dui}' and (not active or approval_required);`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select name || ':' || active || ':' || approval_required from public.practice_area_subcategories where id = '${world.pre.dui}';`,
        ),
        "Synthetic impaired driving:false:true",
      );
      assert.equal(
        sql(
          `select count(*) from public.practice_area_subcategories where practice_area_id = '${world.pre.synArea}';`,
        ),
        "0",
      );
      const specializations = counts("practice_area_subcategories");
      assert.ok(specializations >= 200, String(specializations));
      return {
        areas: codes.length,
        specializations,
        criminal_defense: Number(
          sql(
            `select count(*) from public.practice_area_subcategories where practice_area_id = '${world.pre.criminal}';`,
          ),
        ),
      };
    },
  );
  await check(
    "CAT-3 nothing is activated, authorised or adopted: across the reference-catalog migration only jurisdictions, practice areas and specializations gain rows; no practice-area authorisation, home page copy, request, launch gate, evaluation or authorization, Regulatory Mode, assessment, service area, policy version, capability grant, licence or audit event is written; and no jurisdiction lists anyone",
    () => {
      for (const relation of UNTOUCHED) {
        assert.equal(
          world.afterCatalogs[relation],
          world.before[relation],
          relation,
        );
      }
      for (const relation of [
        "jurisdictions",
        "practice_areas",
        "practice_area_subcategories",
      ]) {
        assert.notEqual(
          world.afterCatalogs[relation],
          world.before[relation],
          relation,
        );
      }
      assert.equal(
        sql(
          "select count(*) from public.jurisdictions as j where public.discovery_jurisdiction_listed(j.id);",
        ),
        "0",
      );
      assert.equal(
        sql(
          "select count(*) from public.jurisdictions where lifecycle_state <> 'unsupported';",
        ),
        "1",
      );
    },
  );
  await check(
    "CAT-5 the management and reset migrations write no catalog or dependent row; the reset migration adds only the capability catalogue row reset_attorney_authenticator, granted to nobody",
    () => {
      for (const [relation, digest] of Object.entries(world.afterCatalogs)) {
        assert.equal(world.afterManagement[relation], digest, relation);
        assert.equal(world.afterReset[relation], digest, relation);
      }
      assert.equal(
        sql(
          "select count(*) from public.capability_definitions where capability_code = 'reset_attorney_authenticator';",
        ),
        "1",
      );
      assert.equal(
        sql(
          "select count(*) from public.capability_grants where capability_code = 'reset_attorney_authenticator';",
        ),
        "0",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// FN: the new functions' attributes and privileges
// ---------------------------------------------------------------------------

const API_FUNCTIONS = Object.freeze([
  "staff_jurisdiction_overview()",
  "staff_jurisdiction_management(uuid)",
  "staff_practice_area_library()",
  "staff_practice_area_jurisdictions(uuid)",
  "staff_catalog_references(text,uuid)",
  "staff_rename_practice_area(uuid,text)",
  "staff_rename_practice_area_subcategory(uuid,timestamp with time zone,text)",
  "staff_delete_practice_area(uuid)",
  "staff_delete_jurisdiction(uuid)",
  "staff_reset_attorney_authenticator(uuid,uuid,text,text,text)",
  "staff_attorney_authenticator(uuid)",
  "account_authenticator_reset_notice()",
]);
const COMMANDS = Object.freeze([
  "staff_rename_practice_area(uuid,text)",
  "staff_rename_practice_area_subcategory(uuid,timestamp with time zone,text)",
  "staff_delete_practice_area(uuid)",
  "staff_delete_jurisdiction(uuid)",
  "staff_reset_attorney_authenticator(uuid,uuid,text,text,text)",
]);
const INTERNAL_FUNCTIONS = Object.freeze([
  "staff_configures_jurisdiction(uuid)",
  "staff_policy_selection(text,uuid)",
  "authenticator_resets_guard()",
]);

async function functionChecks() {
  await check(
    "FN-1 every new API function is security definer with the pinned search_path (stable reads; volatile commands with a 3s lock timeout), owned by postgres, takes no actor argument, and is executable by authenticated only (anon and service_role refused); the internal helpers and the guard are executable by no API role; the reset record grants no API role anything",
    () => {
      for (const fn of API_FUNCTIONS) {
        const command = COMMANDS.includes(fn);
        assert.equal(
          sql(
            `select prosecdef::text || ':' || provolatile::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || array_to_string(proacl, ';') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
          ),
          `true:${command ? "v" : "s"}:search_path=pg_catalog, pg_temp${command ? ";lock_timeout=3s" : ""}:postgres:postgres=X/postgres;authenticated=X/postgres`,
          fn,
        );
        assert.doesNotMatch(
          sql(
            `select pg_get_function_arguments('public.${fn}'::regprocedure);`,
          ),
          /actor|staff_user|p_user/,
          fn,
        );
        for (const role of ["anon", "service_role"]) {
          assert.equal(
            sql(
              `select has_function_privilege('${role}', 'public.${fn}', 'execute');`,
            ),
            "f",
            `${role} ${fn}`,
          );
        }
      }
      for (const fn of INTERNAL_FUNCTIONS) {
        assert.equal(
          sql(
            `select coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
          ),
          "postgres=X/postgres",
          fn,
        );
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const privilege of ["select", "insert", "update", "delete"]) {
          assert.equal(
            sql(
              `select has_table_privilege('${role}', 'public.authenticator_resets', '${privilege}');`,
            ),
            "f",
            `${role} ${privilege}`,
          );
        }
      }
      assert.equal(
        sql(
          "select relrowsecurity from pg_class where oid = 'public.authenticator_resets'::regclass;",
        ),
        "t",
      );
      assert.equal(
        refusedAs(
          "anon",
          null,
          "select * from public.staff_jurisdiction_overview();",
        ),
        "42501",
      );
      assert.equal(
        refusedAs(
          "service_role",
          uid(),
          "select * from public.staff_reset_attorney_authenticator(gen_random_uuid(), gen_random_uuid(), 'n', 'p', 'r');",
        ),
        "42501",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// MGT: the jurisdiction and practice-area management
// ---------------------------------------------------------------------------

function seedManagement() {
  world.config = staffMember(["manage_jurisdiction_configuration"]);
  world.policyStaff = staffMember([
    "manage_jurisdiction_configuration",
    "manage_policy_configuration",
  ]);
  world.NY = jurisdictionOf("NY");
  world.TX = jurisdictionOf("TX");
  world.WY = jurisdictionOf("WY");
  world.scoped = staffMember(["manage_jurisdiction_configuration"], world.NY);
  world.verifier = staffMember(["manage_attorney_verification"]);
  world.family = areaOf("family");
  world.tax = areaOf("tax");
  world.L = attorney("Synthetic Library Attorney");
  licence(world.L.profile, world.NY);
  world.authorisation = authorise(world.L.profile, world.NY, world.family);
  areaRequest(world.L.profile, world.NY, world.tax, "submitted");
  areaRequest(world.L.profile, world.TX, world.tax, "denied");
  world.eligibility = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, version_label, parameters, status, effective_from, development_only)
     values ('${world.eligibility}', 'eligibility', '${world.NY}', 'synthetic-eligibility-18c', '{"schema": "synthetic"}'::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
}

const read = (account, statement, aal = "aal2") =>
  rowsAs("authenticated", account.auth, statement, { aal });
const one = (account, statement, aal = "aal2") =>
  as("authenticated", account.auth, statement, { aal });
const management = (account, jurisdiction, aal = "aal2") => {
  const text = one(
    account,
    `select coalesce(public.staff_jurisdiction_management('${jurisdiction}')::text, 'null');`,
    aal,
  );
  return JSON.parse(text);
};

async function managementChecks() {
  seedManagement();
  const reads = [
    "select count(*) from public.staff_jurisdiction_overview();",
    `select count(*) from public.staff_practice_area_library();`,
    `select count(*) from public.staff_practice_area_jurisdictions('${world.family}');`,
    `select count(*) from public.staff_catalog_references('practice_area', '${world.family}');`,
    `select count(*) from public.staff_catalog_references('jurisdiction', '${world.NY}');`,
    `select count(*) from public.staff_jurisdiction_management('${world.NY}') as m where m is not null;`,
  ];
  const commands = [
    `select public.staff_rename_practice_area('${world.tax}', 'Synthetic rename');`,
    `select public.staff_delete_practice_area('${world.tax}');`,
    `select public.staff_delete_jurisdiction('${world.WY}');`,
    `select public.staff_rename_practice_area_subcategory((select id from public.practice_area_subcategories where practice_area_id = '${world.tax}' order by code limit 1), now(), 'Synthetic rename');`,
  ];
  await check(
    "MGT-1 every read answers nothing and every command answers denied for a staff member holding the capability at aal1, for a staff member without it (manage_attorney_verification only) and for an active non-staff account at aal2; nothing changes",
    () => {
      const plain = newAccount();
      const before = snapshot();
      for (const [who, account, aal] of [
        ["capability at aal1", world.config, "aal1"],
        ["other capability", world.verifier, "aal2"],
        ["non-staff", plain, "aal2"],
      ]) {
        for (const statement of reads) {
          assert.deepEqual(
            read(account, statement, aal),
            ["0"],
            `${who}: ${statement}`,
          );
        }
        for (const statement of commands) {
          assert.equal(
            one(account, statement, aal),
            "denied",
            `${who}: ${statement}`,
          );
        }
      }
      assert.deepEqual(snapshot(), before);
    },
  );
  await check(
    "MGT-2 the overview answers every jurisdiction for a global grant (by name, at most 200) with its facts (NY: one licensed attorney, not listed, unsupported, one core policy selected, no gates, authorization or modes), and only the granted jurisdiction for a grant scoped to it",
    () => {
      const all = read(
        world.config,
        "select code from public.staff_jurisdiction_overview();",
      );
      assert.equal(all.length, 52);
      assert.equal(
        one(
          world.config,
          `select concat_ws('|', code, lifecycle_state, licensed_attorneys, approved_attorneys, listed, required_gates, passed_gates, authorization_active, core_policies_selected, regulatory_modes) from public.staff_jurisdiction_overview() where jurisdiction_id = '${world.NY}';`,
        ),
        "NY|unsupported|1|1|f|0|0|f|1|0",
      );
      assert.deepEqual(
        read(
          world.scoped,
          "select code from public.staff_jurisdiction_overview();",
        ),
        ["NY"],
      );
      assert.equal(
        management(world.scoped, world.TX),
        null,
        "a scoped grant reads no other jurisdiction",
      );
    },
  );
  await check(
    "MGT-3 the management document names the jurisdiction, its capabilities, its Regulatory Modes and the selector's outcome for the fourteen applicable policies; a policy's version and values are given only to a manage_policy_configuration holder; an unset policy (cancellation, refund) answers no_applicable_policy; the practice areas show the authorised attorney and the open and denied requests",
    () => {
      const plain = management(world.config, world.NY);
      assert.equal(plain.jurisdiction.code, "NY");
      assert.equal(plain.overview.licensed_attorneys, 1);
      assert.deepEqual(plain.capabilities, {
        manage_jurisdiction_configuration: true,
        manage_policy_configuration: false,
        authorize_jurisdiction_launch: false,
      });
      assert.deepEqual(plain.regulatory_modes, []);
      assert.deepEqual(
        plain.policies.map((p) => `${p.type_code}:${p.scope}`),
        [
          "eligibility:jurisdiction",
          "fee:jurisdiction",
          "fee:platform",
          "payment_flow:jurisdiction",
          "scheduling:jurisdiction",
          "bookability:jurisdiction",
          "referral:jurisdiction",
          "cancellation:jurisdiction",
          "refund:jurisdiction",
          "practice_area_request:jurisdiction",
          "practice_area_request:platform",
          "profile_photo:platform",
          "complaint:jurisdiction",
          "engagement:jurisdiction",
        ],
      );
      const eligibility = plain.policies[0];
      assert.equal(eligibility.outcome, "selected");
      assert.equal(eligibility.readable, false);
      assert.equal(eligibility.version_id, null);
      assert.equal(eligibility.parameters, null);
      for (const policy of plain.policies.slice(7, 9)) {
        assert.equal(policy.outcome, "no_applicable_policy", policy.type_code);
      }
      const holder = management(world.policyStaff, world.NY);
      assert.equal(holder.policies[0].readable, true);
      assert.equal(holder.policies[0].version_id, world.eligibility);
      assert.equal(
        holder.policies[0].version_label,
        "synthetic-eligibility-18c",
      );
      assert.deepEqual(holder.policies[0].parameters, { schema: "synthetic" });
      assert.deepEqual(
        plain.practice_areas.map(
          (a) => `${a.name}:${a.authorised}:${a.open_requests}:${a.denied}`,
        ),
        ["Family:1:0:0", "Tax:0:1:0"],
      );
      assert.equal(management(world.config, uid()), null);
    },
  );
  await check(
    "MGT-4 the library answers every practice area with its specialization counts, the attorneys and jurisdictions authorised now, the open requests and whether anything references it; per area, the jurisdictions where an attorney record names it",
    () => {
      const rows = read(
        world.config,
        "select concat_ws('|', code, active, subcategories > 0, attorneys_authorised, jurisdictions_authorised, open_requests, has_presentation, referenced) from public.staff_practice_area_library();",
      );
      assert.equal(rows.length, 46);
      assert.ok(rows.includes("family|t|t|1|1|0|f|t"));
      assert.ok(rows.includes("tax|t|t|0|0|1|f|t"));
      assert.ok(rows.includes("syn_area_one|t|f|0|0|0|f|f"));
      assert.deepEqual(
        read(
          world.config,
          `select concat_ws('|', name, lifecycle_state, authorised, open_requests, denied) from public.staff_practice_area_jurisdictions('${world.tax}');`,
        ),
        ["New York|unsupported|0|1|0", "Texas|unsupported|0|0|1"],
      );
    },
  );
  await check(
    "MGT-5 the dependency summary lists every relation naming the row with its count (an area's specializations, authorisations and requests; one named only in a policy version's parameters; a jurisdiction's capability grants, licences, authorisations, requests and policies); an unreferenced row has none; a jurisdiction-scoped grant reads its own jurisdiction's summary only",
    () => {
      assert.deepEqual(
        read(
          world.config,
          `select concat_ws('|', relation_name, coalesce(via, '-'), reference_count) from public.staff_catalog_references('practice_area', '${world.family}');`,
        ).sort(),
        [
          "practice_area_authorisations|-|1",
          `practice_area_subcategories|-|${sql(`select count(*) from public.practice_area_subcategories where practice_area_id = '${world.family}';`)}`,
        ].sort(),
      );
      assert.deepEqual(
        read(
          world.config,
          `select concat_ws('|', relation_name, coalesce(via, '-'), reference_count) from public.staff_catalog_references('jurisdiction', '${world.NY}');`,
        ).sort(),
        [
          "capability_grants|-|1",
          "licenses|-|1",
          "policy_versions|-|1",
          "practice_area_authorisations|-|1",
          "practice_area_requests|-|1",
        ],
      );
      assert.deepEqual(
        read(
          world.config,
          `select count(*) from public.staff_catalog_references('jurisdiction', '${world.WY}');`,
        ),
        ["0"],
      );
      assert.deepEqual(
        read(
          world.scoped,
          `select count(*) from public.staff_catalog_references('jurisdiction', '${world.NY}');`,
        ),
        ["5"],
      );
      assert.deepEqual(
        read(
          world.scoped,
          `select count(*) from public.staff_catalog_references('jurisdiction', '${world.TX}');`,
        ),
        ["0"],
      );
      assert.deepEqual(
        read(
          world.scoped,
          `select count(*) from public.staff_catalog_references('practice_area', '${world.family}');`,
        ),
        ["0"],
      );
    },
  );
  await check(
    "MGT-6 delete: an unreferenced practice area is deleted with one audit event (its code and name kept in the event); a library area (specializations, an authorisation) and an area named only in a policy version's parameters answer referenced and stay with no event; an unreferenced unsupported state is deleted with one audit event; a referenced state answers referenced and a state in another lifecycle state answers not_supported_state, unchanged; a jurisdiction-scoped grant cannot delete",
    () => {
      const unused = uid();
      const named = uid();
      sql(
        `insert into public.practice_areas (id, code, name, active) values ('${unused}', 'syn_unused', 'Synthetic unused', true), ('${named}', 'syn_named', 'Synthetic named', true);
         insert into public.policy_versions (policy_type_code, jurisdiction_id, version_label, parameters, status, effective_from, development_only)
         values ('practice_area_request', null, 'synthetic-requirements-18c', ${lit({ areas: { [named]: { statement_required: true } } })}::jsonb, 'draft', now() - interval '1 hour', true);`,
      );
      assert.deepEqual(
        read(
          world.config,
          `select concat_ws('|', relation_name, via, reference_count) from public.staff_catalog_references('practice_area', '${named}');`,
        ),
        ["policy_versions|parameters|1"],
      );
      const events = (action, id) =>
        sql(
          `select count(*) from public.audit_events where action_code = '${action}' and resource_id = '${id}';`,
        );
      assert.equal(
        one(
          world.scoped,
          `select public.staff_delete_practice_area('${unused}');`,
        ),
        "denied",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_delete_practice_area('${unused}');`,
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select count(*) from public.practice_areas where id = '${unused}';`,
        ),
        "0",
      );
      assert.equal(events("practice_area.deleted", unused), "1");
      assert.equal(
        sql(
          `select before_snapshot ->> 'code' from public.audit_events where action_code = 'practice_area.deleted' and resource_id = '${unused}';`,
        ),
        "syn_unused",
      );
      for (const area of [world.family, named, world.pre.criminal]) {
        const before = tableDigest("practice_areas");
        assert.equal(
          one(
            world.config,
            `select public.staff_delete_practice_area('${area}');`,
          ),
          "referenced",
          area,
        );
        assert.equal(tableDigest("practice_areas"), before);
        assert.equal(events("practice_area.deleted", area), "0");
      }
      assert.equal(
        one(
          world.config,
          `select public.staff_delete_practice_area('${uid()}');`,
        ),
        "not_found",
      );
      assert.equal(
        one(world.config, "select public.staff_delete_practice_area(null);"),
        "invalid",
      );
      assert.equal(
        one(
          world.scoped,
          `select public.staff_delete_jurisdiction('${world.WY}');`,
        ),
        "denied",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_delete_jurisdiction('${world.WY}');`,
        ),
        "applied",
      );
      assert.equal(events("jurisdiction.deleted", world.WY), "1");
      assert.equal(
        sql("select count(*) from public.jurisdictions where code = 'WY';"),
        "0",
      );
      const before = tableDigest("jurisdictions");
      assert.equal(
        one(
          world.config,
          `select public.staff_delete_jurisdiction('${world.NY}');`,
        ),
        "referenced",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_delete_jurisdiction('${world.pre.CA}');`,
        ),
        "not_supported_state",
      );
      assert.equal(tableDigest("jurisdictions"), before);
    },
  );
  await check(
    "MGT-7 rename: a practice area is renamed (code and id unchanged) with one audit event carrying the names before and after; the same name answers unchanged, an empty or overlong name invalid and an unknown area not_found; a specialization is renamed only at the version the page showed (conflict otherwise), unchanged for the same name",
    () => {
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area('${world.tax}', 'Tax matters');`,
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select code || ':' || name from public.practice_areas where id = '${world.tax}';`,
        ),
        "tax:Tax matters",
      );
      assert.equal(
        sql(
          `select (before_snapshot ->> 'name') || '>' || (after_snapshot ->> 'name') from public.audit_events where action_code = 'practice_area.renamed' and resource_id = '${world.tax}';`,
        ),
        "Tax>Tax matters",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area('${world.tax}', 'Tax matters');`,
        ),
        "unchanged",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area('${world.tax}', '');`,
        ),
        "invalid",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area('${world.tax}', ${lit("x".repeat(121))});`,
        ),
        "invalid",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area('${uid()}', 'Synthetic');`,
        ),
        "not_found",
      );
      const [id, version] = sql(
        `select id || '|' || updated_at from public.practice_area_subcategories where practice_area_id = '${world.tax}' order by code limit 1;`,
      ).split("|");
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area_subcategory('${id}', ${lit(version)}::timestamptz - interval '1 second', 'Synthetic rename');`,
        ),
        "conflict",
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area_subcategory('${id}', ${lit(version)}::timestamptz, 'Synthetic rename');`,
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select name from public.practice_area_subcategories where id = '${id}';`,
        ),
        "Synthetic rename",
      );
      const fresh = sql(
        `select updated_at from public.practice_area_subcategories where id = '${id}';`,
      );
      assert.equal(
        one(
          world.config,
          `select public.staff_rename_practice_area_subcategory('${id}', ${lit(fresh)}::timestamptz, 'Synthetic rename');`,
        ),
        "unchanged",
      );
      assert.equal(
        sql(
          `select count(*) from public.audit_events where action_code = 'practice_area_subcategory.renamed' and resource_id = '${id}';`,
        ),
        "1",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// RST: the staff-assisted authenticator reset
// ---------------------------------------------------------------------------

const RULE = `select outcome from public.attorney_create_availability_rule('recurring', 'UTC', 3, null, '09:00', '10:00', current_date, null);`;

function seedReset() {
  world.resetter = staffMember(["reset_attorney_authenticator"]);
  world.other = staffMember(["manage_attorney_verification"]);
  const method = as(
    "authenticated",
    world.config.auth,
    "select outcome || '|' || coalesce(option_id::text, '') from public.staff_create_credential_type_option('identity_verification_method', 'Synthetic video identity check');",
    { aal: "aal2" },
  ).split("|");
  assert.equal(method[0], "created");
  world.method = method[1];
  world.retiredMethod = uid();
  world.licenceType = uid();
  sql(
    `insert into public.credential_type_options (id, option_kind, label, sort_position, created_by_user_id, retired_at) values
       ('${world.retiredMethod}', 'identity_verification_method', 'Synthetic retired method', 9, '${world.config.user}', now()),
       ('${world.licenceType}', 'license_type', 'Synthetic licence type', 1, '${world.config.user}', null);`,
  );
  world.A = attorney("Synthetic Reset Attorney");
  factor(world.A);
  factor(world.A, "unverified");
  authSession(world.A);
  authSession(world.A, "aal1");
  world.marker = sql(
    `select mfa_enrolled_at from public.users where id = '${world.A.user}';`,
  );
}

const reset = (staff, attorneyId, overrides = {}, aal = "aal2") => {
  const args = {
    method: world.method,
    notes: "Synthetic notes: identity confirmed on a video call.",
    policy: "Synthetic policy reference (placeholder)",
    reason: "Synthetic reason: authenticator device lost.",
    ...overrides,
  };
  return as(
    "authenticated",
    staff.auth,
    `select outcome from public.staff_reset_attorney_authenticator(${lit(attorneyId)}, ${lit(args.method)}, ${lit(args.notes)}, ${lit(args.policy)}, ${lit(args.reason)});`,
    { aal },
  );
};

const factorsOf = (account) =>
  sql(
    `select count(*) from auth.mfa_factors where user_id = '${account.auth}';`,
  );
const resetsOf = (account) =>
  sql(
    `select count(*) from public.authenticator_resets where attorney_user_id = '${account.user}';`,
  );
const resetEvents = () =>
  sql(
    "select count(*) from public.audit_events where action_code = 'attorney.authenticator_reset';",
  );
const notice = (account, aal = "aal1") =>
  as(
    "authenticated",
    account.auth,
    "select coalesce(public.account_authenticator_reset_notice()::text, 'none');",
    { aal },
  );
const assurance = (account, scope) =>
  as(
    "postgres",
    account.auth,
    `select public.attorney_assurance_met('${scope}');`,
  );

async function resetChecks() {
  seedReset();
  await check(
    "RST-1 unauthorized is refused: a staff member without reset_attorney_authenticator, the holder at aal1, the attorney themself and an active non-staff account each answer denied (and read no reset facts), anon and service_role cannot execute it; no factor, session, reset or audit event changes",
    () => {
      const plain = newAccount();
      for (const [who, account, aal] of [
        ["other staff", world.other, "aal2"],
        ["holder at aal1", world.resetter, "aal1"],
        ["the attorney", world.A, "aal2"],
        ["non-staff", plain, "aal2"],
      ]) {
        assert.equal(reset(account, world.A.profile, {}, aal), "denied", who);
        assert.equal(
          as(
            "authenticated",
            account.auth,
            `select coalesce(public.staff_attorney_authenticator('${world.A.profile}')::text, 'null');`,
            { aal },
          ),
          "null",
          who,
        );
      }
      assert.equal(
        refusedAs(
          "anon",
          null,
          `select * from public.staff_reset_attorney_authenticator('${world.A.profile}', '${world.method}', 'n', 'p', 'r');`,
        ),
        "42501",
      );
      assert.equal(factorsOf(world.A), "2");
      assert.equal(
        sql(
          `select count(*) from auth.sessions where user_id = '${world.A.auth}';`,
        ),
        "2",
      );
      assert.equal(resetsOf(world.A), "0");
      assert.equal(resetEvents(), "0");
    },
  );
  await check(
    "RST-2 every rule refuses before anything changes: missing or overlong text (invalid), an unknown profile (not_found), the caller's own attorney profile (self_not_permitted), an attorney holding a Staff Profile (staff_not_permitted), a suspended account (account_not_active), a retired method or another list's option (method_not_available) and an account with no factor (nothing_to_reset); the identity methods are a staff list no account reads through credential_type_options",
    () => {
      for (const overrides of [
        { notes: null },
        { notes: "" },
        { policy: null },
        { reason: "x".repeat(2001) },
        { method: null },
      ]) {
        assert.equal(
          reset(world.resetter, world.A.profile, overrides),
          "invalid",
          JSON.stringify(overrides).slice(0, 40),
        );
      }
      assert.equal(reset(world.resetter, uid()), "not_found");
      const selfProfile = attorneyProfile(world.resetter, "Synthetic Self");
      factor(world.resetter);
      assert.equal(reset(world.resetter, selfProfile), "self_not_permitted");
      const staffAttorney = staffMember([]);
      const staffProfile = attorneyProfile(
        staffAttorney,
        "Synthetic Staff Attorney",
      );
      factor(staffAttorney);
      assert.equal(reset(world.resetter, staffProfile), "staff_not_permitted");
      const suspended = attorney("Synthetic Suspended Attorney");
      factor(suspended);
      sql(
        `update public.users set account_state = 'suspended' where id = '${suspended.user}';`,
      );
      assert.equal(
        reset(world.resetter, suspended.profile),
        "account_not_active",
      );
      assert.equal(
        reset(world.resetter, world.A.profile, { method: world.retiredMethod }),
        "method_not_available",
      );
      assert.equal(
        reset(world.resetter, world.A.profile, { method: world.licenceType }),
        "method_not_available",
      );
      const none = attorney("Synthetic Factorless Attorney");
      assert.equal(reset(world.resetter, none.profile), "nothing_to_reset");
      for (const account of [world.resetter, staffAttorney, suspended]) {
        assert.equal(factorsOf(account), "1");
      }
      assert.equal(factorsOf(world.A), "2");
      assert.equal(
        sql("select count(*) from public.authenticator_resets;"),
        "0",
      );
      assert.equal(resetEvents(), "0");
      assert.deepEqual(
        rowsAs(
          "authenticated",
          world.A.auth,
          "select label from public.credential_type_options('identity_verification_method');",
          { aal: "aal2" },
        ),
        [],
      );
      assert.equal(
        refused(
          `insert into public.credential_type_options (option_kind, label, sort_position, created_by_user_id) values ('synthetic_kind', 'Synthetic', 1, '${world.config.user}');`,
        ),
        "23514",
      );
    },
  );
  await check(
    "RST-3 the reset by the capability holder at aal2 answers created: every factor of the account (verified and unverified) is removed and every session ended, the enrolment marker is kept byte-identical, one reset row records the attorney, the staff member, the method and its label, the notes, the policy reference, the reason and the counts, and one audit event records it (without the notes); the reset page's read shows the reset by the caller and no factor; the record is never changed or deleted",
    () => {
      const before = JSON.parse(
        one(
          world.resetter,
          `select public.staff_attorney_authenticator('${world.A.profile}')::text;`,
        ),
      );
      assert.equal(before.has_verified_factor, true);
      assert.equal(before.factor_count, 2);
      assert.equal(before.enrolment_recorded, true);
      assert.equal(before.is_self, false);
      assert.equal(before.is_staff, false);
      assert.deepEqual(before.resets, []);
      assert.deepEqual(before.methods, [
        { option_id: world.method, label: "Synthetic video identity check" },
      ]);
      assert.equal(reset(world.resetter, world.A.profile), "created");
      assert.equal(factorsOf(world.A), "0");
      assert.equal(
        sql(
          `select count(*) from auth.sessions where user_id = '${world.A.auth}';`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select mfa_enrolled_at from public.users where id = '${world.A.user}';`,
        ),
        world.marker,
      );
      assert.equal(
        sql(
          `select concat_ws('|', attorney_id, staff_user_id, verification_method_option_id, verification_method_label, verification_notes, policy_reference, reason, factors_removed, sessions_ended) from public.authenticator_resets where attorney_user_id = '${world.A.user}';`,
        ),
        [
          world.A.profile,
          world.resetter.user,
          world.method,
          "Synthetic video identity check",
          "Synthetic notes: identity confirmed on a video call.",
          "Synthetic policy reference (placeholder)",
          "Synthetic reason: authenticator device lost.",
          "2",
          "2",
        ].join("|"),
      );
      assert.equal(resetEvents(), "1");
      const event = JSON.parse(
        sql(
          `select json_build_object('actor', actor_user_id, 'resource', resource_id, 'before', before_snapshot, 'after', after_snapshot)::text from public.audit_events where action_code = 'attorney.authenticator_reset';`,
        ),
      );
      assert.equal(event.actor, world.resetter.user);
      assert.equal(event.resource, world.A.profile);
      assert.equal(event.before.enrolment_recorded, true);
      assert.equal(event.after.factors, 0);
      assert.equal(
        event.after.verification_method,
        "Synthetic video identity check",
      );
      assert.doesNotMatch(JSON.stringify(event), /video call/);
      const after = JSON.parse(
        one(
          world.resetter,
          `select public.staff_attorney_authenticator('${world.A.profile}')::text;`,
        ),
      );
      assert.equal(after.has_verified_factor, false);
      assert.equal(after.factor_count, 0);
      assert.equal(after.enrolment_recorded, true);
      assert.equal(after.resets.length, 1);
      assert.equal(after.resets[0].by_you, true);
      assert.equal(after.resets[0].factors_removed, 2);
      assert.equal(after.resets[0].method, "Synthetic video identity check");
      assert.equal(
        refused(
          `update public.authenticator_resets set reason = 'Changed' where attorney_user_id = '${world.A.user}';`,
        ),
        "55000",
      );
      assert.equal(
        refused(
          `delete from public.authenticator_resets where attorney_user_id = '${world.A.user}';`,
        ),
        "55000",
      );
      assert.equal(refused("truncate public.authenticator_resets;"), "55000");
      assert.equal(
        refusedAs(
          "authenticated",
          world.resetter.auth,
          "select count(*) from public.authenticator_resets;",
          { aal: "aal2" },
        ),
        "42501",
      );
      assert.equal(reset(world.resetter, world.A.profile), "nothing_to_reset");
    },
  );
  await check(
    "RST-4 the attorney is blocked until re-enrolment: with the marker kept, a single-factor (aal1) session is refused for application and preparation assurance and for an attorney write (denied), and the attorney's own notice answers the reset's instant; an unverified new factor changes nothing",
    () => {
      assert.equal(assurance(world.A, "application"), "f");
      assert.equal(assurance(world.A, "preparation"), "f");
      assert.equal(one(world.A, RULE, "aal1"), "denied");
      const at = sql(
        `select created_at from public.authenticator_resets where attorney_user_id = '${world.A.user}';`,
      );
      assert.equal(
        sql(
          `select ${lit(notice(world.A))}::timestamptz = ${lit(at)}::timestamptz;`,
        ),
        "t",
      );
      const pending = factor(world.A, "unverified");
      assert.equal(one(world.A, RULE, "aal1"), "denied");
      assert.notEqual(notice(world.A), "none");
      world.pendingFactor = pending;
      assert.equal(notice(world.other), "none");
    },
  );
  await check(
    "RST-5 re-enrolment restores access: once the new factor is verified, the session the identity provider verifies with it (aal2) writes again (created), the notice clears, and the marker is still the one first recorded",
    () => {
      sql(
        `update auth.mfa_factors set status = 'verified' where id = '${world.pendingFactor}';`,
      );
      assert.equal(one(world.A, RULE, "aal2"), "created");
      assert.equal(notice(world.A), "none");
      assert.equal(notice(world.A, "aal2"), "none");
      assert.equal(
        sql(
          `select mfa_enrolled_at from public.users where id = '${world.A.user}';`,
        ),
        world.marker,
      );
    },
  );
  await check(
    "RST-6 when the identity provider's factors cannot be changed (a privilege error on the delete), the reset answers provider_unavailable and changes and records nothing",
    () => {
      const target = attorney("Synthetic Provider Attorney");
      factor(target);
      authSession(target);
      const result = psql(
        [
          "begin;",
          "create function auth.synthetic_refuse() returns trigger language plpgsql as $$ begin raise exception 'synthetic refusal' using errcode = '42501'; end $$;",
          "create trigger synthetic_refuse before delete on auth.mfa_factors for each row execute function auth.synthetic_refuse();",
          ...sessionLines("authenticated", world.resetter.auth, {
            aal: "aal2",
          }),
          `select outcome from public.staff_reset_attorney_authenticator('${target.profile}', '${world.method}', 'Synthetic notes', 'Synthetic policy', 'Synthetic reason');`,
          "reset role;",
          `select count(*) from auth.mfa_factors where user_id = '${target.auth}';`,
          `select count(*) from auth.sessions where user_id = '${target.auth}';`,
          `select count(*) from public.authenticator_resets where attorney_user_id = '${target.user}';`,
          "rollback;",
          "",
        ].join("\n"),
      );
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(
        result.stdout
          .trim()
          .split("\n")
          .filter((l) => l !== "t"),
        ["provider_unavailable", "1", "1", "0"],
      );
      assert.equal(resetEvents(), "1");
    },
  );
}

// DEV-001 (release 6 pass 18d): moved from catalogChecks, unchanged, and
// the second run's notices checked as MIG-1 checked them before.
async function laterChecks() {
  assert.deepEqual(report.migrations.notices.rerun, [], "rerun notices");
  await check(
    "CAT-4 the reference catalogs are idempotent: applied a second time, they insert nothing and change nothing (every catalog and dependent relation byte-identical)",
    () => {
      for (const [relation, digest] of Object.entries(world.afterReset)) {
        assert.equal(world.afterRerun[relation], digest, relation);
      }
      // DEV-001 (release 6 pass 18d): and the later migrations change none
      // of these relations.
      for (const [relation, digest] of Object.entries(world.beforeLater)) {
        assert.equal(world.afterLater[relation], digest, relation);
      }
      return { jurisdictions: world.afterRerun.jurisdictions.split(":")[0] };
    },
  );
}

async function main() {
  try {
    startCluster();
    migrate();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await catalogChecks();
    await functionChecks();
    await managementChecks();
    await resetChecks();
    // DEV-001 (release 6 pass 18d): the later migrations, then the
    // idempotency check of the reference catalogs after them.
    applyLater();
    await laterChecks();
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
