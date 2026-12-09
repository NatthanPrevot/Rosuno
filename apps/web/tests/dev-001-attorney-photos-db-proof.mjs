// DEV-001 disposable PostgreSQL proof: the attorney profile photo (pass 5;
// migration 20261203050000_dev_001_attorney_profile_photos). Explicitly
// invoked only:
//
//   node apps/web/tests/dev-001-attorney-photos-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54402). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema, the
// hosted platform's default privileges, and a no-op public.rls_auto_enable()
// are synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to the main database (its
// environment recorded as development), a base one that stops before this
// migration and an inventory one migrated exactly through it. The migration
// is pinned by SHA-256.
//
// Every account, profile, licence, evidence row, jurisdiction, policy version
// and image byte string is synthetic test data (the images are a valid
// signature followed by synthetic bytes; the database checks the signature,
// the size and the digest, the application inspects the image itself). The
// profile_photo versions are development versions with placeholder text
// only ([final text pending counsel]), never policy.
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
import { readAttorneyPhoto } from "../src/application/attorney-photo.ts";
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
const PORT = 54402;
const DB = "rosuno_dev001_photos_proof";
const BASE_DB = "rosuno_dev001_photos_proof_base";
const INVENTORY_DB = "rosuno_dev001_photos_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261203040000_dev_001_scoped_job_claim.sql";
const OWN_MIGRATION = "20261203050000_dev_001_attorney_profile_photos.sql";
const OWN_SHA256 =
  "0c06c669b777a61e977ba187c07ba2edb1187498ed723ab089e042bc22740515";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof: "DEV-001 attorney profile photo, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-attorney-photos-db-proof-"),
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
    "the attorney photo migration directly follows the scoped job claim migration",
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
  assert.equal(row.sequence, 88);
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
    process.stderr.write(`[dev-001-attorney-photos-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-attorney-photos-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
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
  practice_area: { authorisation_required: false },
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
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-PH-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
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

function seed() {
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  sql("select public.record_deployment_environment('development', null);");
  world.J = newJurisdiction("SYN_PH_A");
  world.W = newJurisdiction("SYN_PH_W", "waitlist");
  policy("eligibility", world.J, ELIGIBILITY);
  policy("eligibility", world.W, ELIGIBILITY);
  world.P1 = attorney("Ann Synthetic", [world.J]);
  world.P2 = attorney("Bo Synthetic", []);
  world.P3 = attorney("Cal Synthetic", [world.J]);
  world.PW = attorney("Dee Synthetic", [world.W]);
  world.G = staffMember("manage_attorney_verification");
  world.SJ = staffMember("manage_attorney_verification", world.J);
  world.N = staffMember(null);
  // A staff member who also holds an attorney profile.
  world.SX = staffMember("manage_attorney_verification");
  world.SXprofile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${world.SXprofile}', '${world.SX.user}', 'approved', 'Eve Synthetic', 3); ${LIVE(world.SX.user)}`,
  );
  world.X = newAccount();
  sql(
    `insert into public.client_profiles (user_id) values ('${world.X.user}');`,
  );
}

// ---------------------------------------------------------------------------
// Calls and synthetic images
// ---------------------------------------------------------------------------

const aal2 = { aal: "aal2" };
const call = (account, statement, options = aal2) =>
  as("authenticated", account.auth, statement, options);

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const png = (n, size = 256) =>
  Buffer.concat([PNG_SIGNATURE, Buffer.alloc(size, n)]);
const b64 = (bytes) => bytes.toString("base64");
const digest = (bytes) => sha256(bytes);

const SAVE = (
  bytes,
  { type = "image/png", w = 256, h = 256, ack = true } = {},
) =>
  `select outcome || '|' || coalesce(sha256, '') from public.attorney_save_profile_photo(${lit(type)}, ${w}, ${h}, ${lit(b64(bytes))}, ${ack});`;

const save = (account, bytes, options, sessionOptions) =>
  call(account, SAVE(bytes, options), sessionOptions);

const CONTENT = (attorneyRow, sha) =>
  `select coalesce((select media_type || '|' || cache_class || '|' || length(content_base64) from public.attorney_profile_photo_content(${lit(attorneyRow.profile)}, ${lit(sha)})), 'none');`;

const contentAs = (role, account, attorneyRow, sha, options = aal2) =>
  as(role, account?.auth ?? null, CONTENT(attorneyRow, sha), options);

const digests = (ids) =>
  as(
    "anon",
    null,
    `select coalesce(string_agg(attorney_id::text || ':' || sha256, ',' order by attorney_id), '') from public.public_attorney_photo_digests(${lit(`{${ids.join(",")}}`)}::uuid[]);`,
  );

const decide = (account, attorneyRow, sha, decision, options) =>
  call(
    account,
    `select public.staff_decide_profile_photo(${lit(attorneyRow.profile)}, ${lit(sha)}, ${lit(decision)}, 'Synthetic note.');`,
    options,
  );

const photoRow = (attorneyRow) =>
  sql(
    `select coalesce((select state || '|' || sha256 from public.attorney_profile_photos where attorney_id = '${attorneyRow.profile}'), 'none');`,
  );

// ---------------------------------------------------------------------------
// MIG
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

const NEW_FUNCTIONS = Object.freeze(
  [
    "attorney_profile_photo_content(uuid,text)",
    "attorney_profile_photo_requirements()",
    "attorney_profile_photo_status()",
    "attorney_remove_profile_photo()",
    "attorney_save_profile_photo(text,integer,integer,text,boolean)",
    "profile_photo_configuration()",
    "profile_photo_parameters_valid(jsonb)",
    "public_attorney_photo_digests(uuid[])",
    "staff_attorney_profile_photo(uuid)",
    "staff_decide_profile_photo(uuid,text,text,text)",
  ].sort(),
);

async function migrationChecks() {
  await check(
    "PH-MIG-1 the attorney photo migration directly follows the scoped job claim migration, its bytes are the pinned bytes, it is registered as sequence 88 (the Program work item and decision, a valid lifecycle) with every later migration registered, and it applies without notices",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      return report.migrations.registration;
    },
  );
  await check(
    "PH-MIG-2 the catalog the migration leaves differs from the catalog before it only by the attorney_profile_photos relation (row security on, no privilege for any API role, its own constraints, primary key and updated-at trigger), the new functions (definer functions with the pinned search_path, authenticated only, the two public reads anon too, the two helpers no API role), policy_parameters_approvable's body and one policy type row; no policy, capability code or other change",
    () => {
      const relations = listingDelta("relations");
      assert.deepEqual(relations.removed, []);
      assert.deepEqual(relations.added, [
        "i:attorney_profile_photos_pkey:false:false",
        "r:attorney_profile_photos:true:false",
      ]);
      assert.deepEqual(listingDelta("table_grants"), {
        added: [],
        removed: [],
      });
      assert.deepEqual(listingDelta("policies"), { added: [], removed: [] });
      assert.deepEqual(listingDelta("capability_codes"), {
        added: [],
        removed: [],
      });
      const constraints = listingDelta("constraints");
      assert.deepEqual(constraints.removed, []);
      assert.ok(
        constraints.added.every((c) =>
          c.startsWith("attorney_profile_photos."),
        ),
      );
      assert.deepEqual(namesOf(listingDelta("triggers").added), [
        "attorney_profile_photos.attorney_profile_photos_set_updated_at",
      ]);
      const attributes = listingDelta("function_attributes");
      assert.deepEqual(namesOf(attributes.added), [...NEW_FUNCTIONS]);
      assert.deepEqual(attributes.removed, []);
      assert.deepEqual(namesOf(listingDelta("function_bodies").removed), [
        "policy_parameters_approvable(text,uuid,jsonb)",
      ]);
      for (const fn of NEW_FUNCTIONS) {
        const [secdef, config, acl] = sql(
          `select prosecdef::text || '|' || coalesce(array_to_string(proconfig, ';'), '') || '|' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        ).split("|");
        assert.match(config, /^search_path=pg_catalog, pg_temp/, fn);
        if (fn.startsWith("profile_photo_")) {
          assert.equal(secdef, "false", fn);
          assert.equal(acl, "postgres=X/postgres", fn);
        } else if (
          fn.startsWith("attorney_profile_photo_content") ||
          fn.startsWith("public_attorney_photo_digests")
        ) {
          assert.equal(secdef, "true", fn);
          assert.equal(
            acl,
            "postgres=X/postgres;anon=X/postgres;authenticated=X/postgres",
            fn,
          );
        } else {
          assert.equal(secdef, "true", fn);
          assert.equal(acl, "postgres=X/postgres;authenticated=X/postgres", fn);
        }
      }
      assert.equal(
        sql(
          "select name from public.policy_types where code = 'profile_photo';",
        ),
        "Attorney profile photo",
      );
      assert.equal(
        sql(
          "select count(*) from public.policy_versions where policy_type_code = 'profile_photo';",
          INVENTORY_DB,
        ),
        "0",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// PH: the photo
// ---------------------------------------------------------------------------

async function photoChecks() {
  await check(
    "PH-1 without a profile_photo configuration uploads are unavailable (configuration_unavailable) and nothing is written; the requirements read says none",
    () => {
      assert.equal(save(world.P1, png(1)), "configuration_unavailable|");
      assert.equal(photoRow(world.P1), "none");
      assert.equal(
        call(
          world.P1,
          "select outcome from public.attorney_profile_photo_requirements();",
        ),
        "none",
      );
    },
  );
  await check(
    "PH-2 the configuration is validated (exact keys and types); with a version requiring review and an acknowledgment, a save without the acknowledgment is invalid and one with it is pending review; the bytes are refused unless their signature, size and dimensions are allowed, and a stored digest must match the bytes",
    () => {
      const approvable = (parameters) =>
        sql(
          `select public.policy_parameters_approvable('profile_photo', null, ${lit(parameters)}::jsonb);`,
        );
      assert.equal(
        approvable({
          schema: "rosuno.profile_photo.v1",
          review_required: true,
          acknowledgment_text: "[final text pending counsel]",
        }),
        "t",
      );
      assert.equal(
        approvable({
          schema: "rosuno.profile_photo.v1",
          review_required: true,
        }),
        "f",
      );
      assert.equal(
        approvable({
          schema: "rosuno.profile_photo.v1",
          review_required: "yes",
          acknowledgment_text: null,
        }),
        "f",
      );
      world.photoPolicy = policy("profile_photo", null, {
        schema: "rosuno.profile_photo.v1",
        review_required: true,
        acknowledgment_text: "[final text pending counsel]",
      });
      assert.equal(
        call(
          world.P1,
          "select outcome || '|' || review_required || '|' || acknowledgment_text from public.attorney_profile_photo_requirements();",
        ),
        "selected|true|[final text pending counsel]",
      );
      assert.equal(save(world.P1, png(2), { ack: false }), "invalid|");
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      assert.equal(save(world.P1, svg), "invalid|");
      assert.equal(save(world.P1, png(3), { type: "image/gif" }), "invalid|");
      assert.equal(save(world.P1, png(4, 900001)), "invalid|");
      assert.equal(save(world.P1, png(5), { w: 64 }), "invalid|");
      assert.equal(photoRow(world.P1), "none");
      const bytes = png(6);
      assert.equal(save(world.P1, bytes), `applied|${digest(bytes)}`);
      assert.equal(photoRow(world.P1), `pending_review|${digest(bytes)}`);
      world.p1 = digest(bytes);
      assert.equal(
        refused(
          `update public.attorney_profile_photos set sha256 = '${"0".repeat(64)}' where attorney_id = '${world.P1.profile}';`,
        ).sqlstate,
        "23514",
      );
    },
  );
  await check(
    "PH-3 a pending photo is not public: anon, a client, another attorney and staff without the capability get nothing; the owner at aal2 and verification staff who may see the profile get it privately; the public digests list nothing",
    () => {
      const sha = world.p1;
      assert.equal(contentAs("anon", null, world.P1, sha), "none");
      assert.equal(
        contentAs("authenticated", world.X, world.P1, sha, { aal: "aal1" }),
        "none",
      );
      assert.equal(contentAs("authenticated", world.P2, world.P1, sha), "none");
      assert.equal(contentAs("authenticated", world.N, world.P1, sha), "none");
      assert.match(
        contentAs("authenticated", world.P1, world.P1, sha),
        /^image\/png\|private\|/,
      );
      assert.equal(
        contentAs("authenticated", world.P1, world.P1, sha, { aal: "aal1" }),
        "none",
      );
      assert.match(
        contentAs("authenticated", world.G, world.P1, sha),
        /\|private\|/,
      );
      assert.match(
        contentAs("authenticated", world.SJ, world.P1, sha),
        /\|private\|/,
      );
      assert.equal(digests([world.P1.profile]), "");
      assert.equal(
        call(
          world.SJ,
          `select state || '|' || sha256 from public.staff_attorney_profile_photo(${lit(world.P1.profile)});`,
        ),
        `pending_review|${sha}`,
      );
      assert.equal(
        call(
          world.N,
          `select count(*) from public.staff_attorney_profile_photo(${lit(world.P1.profile)});`,
        ),
        "0",
      );
    },
  );
  await check(
    "PH-4 the staff decision: a jurisdiction-scoped reviewer, a stale digest, a staff member's own profile and an attorney are refused; global verification staff publish it, and a decided photo is not decided again",
    () => {
      const sha = world.p1;
      assert.equal(decide(world.SJ, world.P1, sha, "publish"), "denied");
      assert.equal(
        decide(world.G, world.P1, "a".repeat(64), "publish"),
        "conflict",
      );
      assert.equal(decide(world.P1, world.P1, sha, "publish"), "denied");
      assert.equal(
        decide(world.G, world.P1, sha, "publish", { aal: "aal1" }),
        "denied",
      );
      assert.equal(decide(world.G, world.P1, sha, "publish"), "applied");
      assert.equal(decide(world.G, world.P1, sha, "reject"), "locked");
      assert.equal(photoRow(world.P1), `published|${sha}`);
      // The staff member's own photo cannot be decided by themselves.
      const own = png(7);
      assert.equal(save(world.SX, own), `applied|${digest(own)}`);
      assert.equal(
        call(
          world.SX,
          `select public.staff_decide_profile_photo(${lit(world.SXprofile)}, ${lit(digest(own))}, 'publish', null);`,
        ),
        "denied",
      );
    },
  );
  await check(
    "PH-5 a published photo is public only while the attorney is publicly listed: listed gives public (and a public digest); an attorney not listed anywhere, one listed only in a waitlisted jurisdiction and a suspended one give no public row",
    () => {
      assert.match(
        contentAs("anon", null, world.P1, world.p1),
        /^image\/png\|public\|/,
      );
      assert.equal(
        digests([world.P1.profile]),
        `${world.P1.profile}:${world.p1}`,
      );
      for (const [n, row] of [world.P2, world.PW, world.P3].entries()) {
        const bytes = png(20 + n);
        const answer = save(row, bytes);
        assert.equal(answer, `applied|${digest(bytes)}`, row.name);
        assert.equal(decide(world.G, row, digest(bytes), "publish"), "applied");
        row.sha = digest(bytes);
      }
      sql(
        `update public.attorney_profiles set profile_state = 'suspended' where id = '${world.P3.profile}';`,
      );
      for (const row of [world.P2, world.PW, world.P3]) {
        assert.equal(contentAs("anon", null, row, row.sha), "none", row.name);
        assert.equal(digests([row.profile]), "", row.name);
      }
      // A suspended attorney cannot save a photo.
      assert.equal(save(world.P3, png(9)), "denied|");
      // Suspending a listed attorney hides the published photo at once, and
      // reinstating them shows it again.
      sql(
        `update public.attorney_profiles set profile_state = 'suspended' where id = '${world.P1.profile}';`,
      );
      assert.equal(contentAs("anon", null, world.P1, world.p1), "none");
      sql(
        `update public.attorney_profiles set profile_state = 'approved' where id = '${world.P1.profile}';`,
      );
      assert.match(contentAs("anon", null, world.P1, world.p1), /\|public\|/);
    },
  );
  await check(
    "PH-6 removal deletes the bytes; every photo audit event names digests, sizes and states only, never the bytes",
    () => {
      assert.equal(
        call(world.P2, "select public.attorney_remove_profile_photo();"),
        "applied",
      );
      assert.equal(photoRow(world.P2), "none");
      assert.equal(
        call(world.P2, "select public.attorney_remove_profile_photo();"),
        "unchanged",
      );
      const snapshots = sql(
        "select coalesce(string_agg(coalesce(before_snapshot::text, '') || after_snapshot::text, ' '), '') from public.audit_events where action_code like 'attorney_profile_photo.%';",
      );
      assert.doesNotMatch(snapshots, /content|base64|iVBOR/);
      assert.ok(
        Number(
          sql(
            "select count(*) from public.audit_events where action_code = 'attorney_profile_photo.removed';",
          ),
        ) >= 1,
      );
    },
  );
  await check(
    "PH-7 no API role reads or writes the relation directly; anon and service_role execute no attorney or staff function; a session at aal1 is denied and writes nothing; at most 10 saves in 24 hours",
    () => {
      for (const statement of [
        "select count(*) from public.attorney_profile_photos;",
        "insert into public.attorney_profile_photos default values;",
        "update public.attorney_profile_photos set state = state;",
        "delete from public.attorney_profile_photos;",
      ]) {
        for (const [role, account] of [
          ["anon", null],
          ["authenticated", world.P1],
          ["service_role", null],
        ]) {
          assert.equal(
            as(role, account?.auth ?? null, statement, aal2),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
      for (const statement of [
        SAVE(png(10)),
        "select public.attorney_remove_profile_photo();",
        "select count(*) from public.attorney_profile_photo_status();",
        "select count(*) from public.attorney_profile_photo_requirements();",
        "select public.staff_decide_profile_photo(null, null, null, null);",
        "select count(*) from public.staff_attorney_profile_photo(null);",
      ]) {
        for (const role of ["anon", "service_role"]) {
          assert.equal(
            as(role, null, statement),
            "ERROR 42501",
            `${role} ${statement}`,
          );
        }
      }
      const before = sql("select count(*) from public.audit_events;");
      assert.equal(save(world.P1, png(11), {}, { aal: "aal1" }), "denied|");
      assert.equal(
        call(
          world.P1,
          "select count(*) from public.attorney_profile_photo_status();",
          { aal: "aal1" },
        ),
        "0",
      );
      assert.equal(sql("select count(*) from public.audit_events;"), before);
      const busy = attorney("Fin Synthetic", [world.J]);
      for (let n = 0; n < 10; n += 1) {
        assert.match(save(busy, png(40 + n)), /^applied\|/);
      }
      assert.equal(save(busy, png(60)), "rate_limited|");
    },
  );
  await check(
    "PH-8 (hosted E2E r116 R1) the application's photo read serves the exact stored bytes from the content the database answers (PostgreSQL's base64, a line feed after every 76 characters, also after a last full line): publicly while listed and privately to the owner",
    async () => {
      // The raw content_base64 text, carried as hex so its line feeds survive.
      const raw = (role, account, row, sha, options = aal2) => {
        const answer = as(
          role,
          account?.auth ?? null,
          `select coalesce((select media_type || '|' || cache_class || '|' || encode(convert_to(content_base64, 'UTF8'), 'hex') from public.attorney_profile_photo_content(${lit(row.profile)}, ${lit(sha)})), 'none');`,
          options,
        );
        const [media_type, cache_class, hex] = answer.split("|");
        return {
          media_type,
          cache_class,
          content_base64: Buffer.from(hex, "hex").toString("utf8"),
        };
      };
      const serve = (row, sha, answer) =>
        readAttorneyPhoto(
          {
            reads: async () => ({
              content: async () => ({ kind: "rows", rows: [answer] }),
            }),
          },
          row.profile,
          `${sha}.png`,
        );
      // 285 bytes: five full lines of whole groups, so PostgreSQL ends the
      // text with a line feed; 286 bytes: a short last line with padding.
      for (const [n, size] of [
        [0, 277],
        [1, 278],
      ]) {
        const row = attorney(`Gus${n} Synthetic`, [world.J]);
        const bytes = png(70 + n, size);
        assert.equal(save(row, bytes), `applied|${digest(bytes)}`);
        const sha = digest(bytes);
        const own = raw("authenticated", row, row, sha);
        assert.equal(own.cache_class, "private");
        assert.match(own.content_base64, /^(?:[A-Za-z0-9+/]{76}\n)+/);
        assert.equal(own.content_base64.endsWith("\n"), n === 0);
        const ownView = await serve(row, sha, own);
        assert.equal(ownView.status, "ready");
        assert.equal(ownView.cacheClass, "private");
        assert.deepEqual(Buffer.from(ownView.bytes), bytes);
        assert.equal(decide(world.G, row, sha, "publish"), "applied");
        const pub = raw("anon", null, row, sha);
        assert.equal(pub.cache_class, "public");
        assert.equal(pub.content_base64, own.content_base64);
        const pubView = await serve(row, sha, pub);
        assert.equal(pubView.status, "ready");
        assert.equal(pubView.cacheClass, "public");
        assert.equal(pubView.mediaType, "image/png");
        assert.deepEqual(Buffer.from(pubView.bytes), bytes);
      }
      // The photo published earlier in this proof, too.
      const listed = raw("anon", null, world.P1, world.p1);
      assert.equal(listed.cache_class, "public");
      assert.ok(listed.content_base64.includes("\n"));
      const listedView = await serve(world.P1, world.p1, listed);
      assert.equal(listedView.status, "ready");
      assert.deepEqual(Buffer.from(listedView.bytes), png(6));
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
    await photoChecks();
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
