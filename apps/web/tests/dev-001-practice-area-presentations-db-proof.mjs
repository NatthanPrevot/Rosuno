// DEV-001 disposable PostgreSQL proof: the practice-area presentations of
// migration 20261205020000_dev_001_practice_area_presentations (pass 7;
// PASS6-SPEC §1.3, the integrator's decision J-5): the relation, its guard
// and row policy, practice_area_examples_valid,
// staff_set_practice_area_presentation and public_practice_area_presentations.
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-practice-area-presentations-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54406). The roles anon,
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
// Every account, staff grant, practice area and line of example copy is
// synthetic test data written by the probes, never a product value; the
// migration seeds nothing. Staff sessions are modelled as PostgREST sets them
// from a verified JWT (aal2 unless a probe says otherwise).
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

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54406;
const DB = "rosuno_dev001_practice_area_presentations_proof";
const BASE_DB = "rosuno_dev001_practice_area_presentations_proof_base";
const INVENTORY_DB =
  "rosuno_dev001_practice_area_presentations_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261205010000_dev_001_application_notifications.sql";
const OWN_MIGRATION = "20261205020000_dev_001_practice_area_presentations.sql";
const OWN_SHA256 =
  "4bc5d868b886bf3723baa692629fc47e02054db39108031a6a8afce64151512e";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof:
    "DEV-001 practice-area presentations, disposable local PostgreSQL proof",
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
      "rosuno-dev-001-practice-area-presentations-db-proof-",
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
    "the practice-area presentations migration directly follows the application notifications migration",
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
  assert.equal(row.sequence, 92);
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
      `[dev-001-practice-area-presentations-proof] PASS ${name}\n`,
    );
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-practice-area-presentations-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic people and practice areas (test data only)
// ---------------------------------------------------------------------------

const world = {};

function newAccount() {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');`,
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

function practiceArea(code, name, active = true) {
  const id = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${id}', ${lit(code)}, ${lit(name)}, ${active});`,
  );
  return id;
}

function seed() {
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  world.J = newJurisdiction("SYN_DEV001_PRES");
  world.editor = staffWith(["manage_jurisdiction_configuration", null]);
  world.scoped = staffWith(["manage_jurisdiction_configuration", world.J]);
  world.plain = staffWith();
  world.client = newAccount();
  sql(
    `insert into public.client_profiles (user_id) values ('${world.client.user}');`,
  );
  // Names chosen so the catalogue's "C" order differs from creation order.
  world.B = practiceArea("syn_pres_b", "Synthetic Beta Matters");
  world.A = practiceArea("syn_pres_a", "Synthetic Alpha Matters");
  world.C = practiceArea("syn_pres_c", "Synthetic Gamma Matters");
  world.off = practiceArea("syn_pres_off", "Synthetic Inactive Matters", false);
}

// The arguments of one staff call, as SQL literals.
const arr = (items) =>
  items === null
    ? "null::text[]"
    : `array[${items.map((x) => lit(x)).join(", ")}]::text[]`;
const SET = (area, expected, summary, examples) =>
  `select outcome || '|' || coalesce(updated_at::text, '') from public.staff_set_practice_area_presentation(${lit(area)}::uuid, ${expected === null ? "null" : `${lit(expected)}::timestamptz`}, ${lit(summary)}::text, ${arr(examples)});`;
function set(person, area, expected, summary, examples, options = {}) {
  const line = as(
    "authenticated",
    person.auth,
    SET(area, expected, summary, examples),
    options,
  );
  const [outcome, version] = line.split("|");
  return { outcome, version: version || null, line };
}
const rowOf = (area) =>
  JSON.parse(
    sql(
      `select coalesce((select json_build_object('summary', summary, 'examples', examples, 'created_at', created_at, 'updated_at', updated_at) from public.practice_area_presentations where practice_area_id = '${area}'), 'null'::json)::text;`,
    ),
  );
const audits = (area) =>
  JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('actor', actor_user_id, 'type', actor_type, 'before', before_snapshot, 'after', after_snapshot, 'jurisdiction', jurisdiction_id) order by occurred_at, id), '[]'::json)::text from public.audit_events where action_code = 'practice_area_presentation.changed' and resource_type = 'practice_area' and resource_id = '${area}';`,
    ),
  );
const totals = () =>
  sql(
    "select (select count(*) from public.practice_area_presentations) || '|' || (select count(*) from public.audit_events);",
  );
const publicRead = (role, sub) =>
  rowsAs(
    role,
    sub,
    "select x.practice_area_id || '=' || coalesce(x.summary, 'null') || '=' || array_to_string(x.examples, '/') from public.public_practice_area_presentations() as x;",
  );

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
    "select coalesce(string_agg(indexname || ':' || indexdef, '|' order by indexname), '') from pg_indexes where schemaname = 'public';",
  triggers:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), '|' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || array_to_string(roles, '+') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, '|' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  views:
    "select coalesce(string_agg(viewname, '|' order by viewname), '') from pg_views where schemaname = 'public';",
  policy_types:
    "select coalesce(string_agg(code, '|' order by code), '') from public.policy_types;",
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
const TABLE = "practice_area_presentations";
const NEW_FUNCTIONS = Object.freeze(
  [
    "practice_area_examples_valid(text[])",
    "practice_area_presentations_guard()",
    "public_practice_area_presentations()",
    "staff_set_practice_area_presentation(uuid,timestamp with time zone,text,text[])",
  ].sort(),
);
const executors = (signature, db = DB) =>
  sql(
    `select coalesce(string_agg(r.rolname, ',' order by r.rolname), '') from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.rolname, 'public.${signature}', 'execute');`,
    db,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the practice-area presentations migration directly follows the application notifications migration, its bytes are the pinned bytes, it is registered as sequence 92 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments, bodies and literals it holds exactly the relation, its guard, policy and grants, the four functions, their privileges and comments: no insert, update, delete or seed",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 4);
      const outside = text
        .replace(body, "as <body>;")
        .replace(/'(?:[^']|'')*'/g, "<text>")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .map((s) => s.replace(/ returns [\s\S]* as <body>$/, " … as <body>"))
        .map((s) =>
          s.startsWith("create table") ? "create table <definition>" : s,
        );
      assert.deepEqual(outside, [
        "create function public.practice_area_examples_valid(p_examples text[]) … as <body>",
        "create table <definition>",
        "alter table public.practice_area_presentations enable row level security",
        "create function public.practice_area_presentations_guard() … as <body>",
        "create trigger practice_area_presentations_guard before update or delete on public.practice_area_presentations for each row execute function public.practice_area_presentations_guard()",
        "create trigger practice_area_presentations_no_truncate before truncate on public.practice_area_presentations for each statement execute function public.practice_area_presentations_guard()",
        "create trigger practice_area_presentations_set_updated_at before update on public.practice_area_presentations for each row execute function public.set_updated_at()",
        "create policy practice_area_presentations_select on public.practice_area_presentations for select to authenticated using (public.has_staff_capability(<text>, null, false))",
        "revoke all on table public.practice_area_presentations from public, anon, authenticated, service_role",
        "grant select on table public.practice_area_presentations to authenticated",
        "create function public.staff_set_practice_area_presentation( p_practice_area_id uuid, p_expected_updated_at timestamptz, p_summary text, p_examples text[] ) … as <body>",
        "create function public.public_practice_area_presentations() … as <body>",
        "revoke all on function public.practice_area_examples_valid(text[]) from public, anon, authenticated, service_role",
        "revoke all on function public.practice_area_presentations_guard() from public, anon, authenticated, service_role",
        "revoke all on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[]) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[]) to authenticated",
        "revoke all on function public.public_practice_area_presentations() from public, anon, authenticated, service_role",
        "grant execute on function public.public_practice_area_presentations() to anon, authenticated",
        "comment on table public.practice_area_presentations is <text>",
        "comment on function public.practice_area_examples_valid(text[]) is <text>",
        "comment on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[]) is <text>",
        "comment on function public.public_practice_area_presentations() is <text>",
      ]);
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the new relation (row security on, its five columns, primary key, foreign key to practice_areas restricting update and delete, two checks, primary key index, guard, no-truncate and updated-at triggers on itself only, one SELECT policy to authenticated, SELECT granted to authenticated only) and the four new functions; no existing relation, column, constraint, index, trigger, policy, type, view, policy type, capability, grant or function changes, and nothing is seeded",
    () => {
      const relations = listingDelta("relations");
      assert.deepEqual(relations, {
        added: [`i:${TABLE}_pkey:false:false`, `r:${TABLE}:true:false`],
        removed: [],
      });
      const columns = listingDelta("columns");
      assert.deepEqual(columns.removed, []);
      assert.deepEqual(
        columns.added.map((c) => c.split(":").slice(0, 3).join(":")).sort(),
        [
          `${TABLE}.created_at:timestamp with time zone:NO`,
          `${TABLE}.examples:ARRAY:NO`,
          `${TABLE}.practice_area_id:uuid:NO`,
          `${TABLE}.summary:text:YES`,
          `${TABLE}.updated_at:timestamp with time zone:NO`,
        ],
      );
      const constraints = listingDelta("constraints");
      assert.deepEqual(constraints.removed, []);
      assert.deepEqual(namesOf(constraints.added), [
        `${TABLE}.${TABLE}_examples_check`,
        `${TABLE}.${TABLE}_pkey`,
        `${TABLE}.${TABLE}_practice_area_id_fkey`,
        `${TABLE}.${TABLE}_summary_check`,
      ]);
      assert.ok(
        constraints.added.some((c) =>
          c.includes(
            "FOREIGN KEY (practice_area_id) REFERENCES practice_areas(id) ON UPDATE RESTRICT ON DELETE RESTRICT",
          ),
        ),
      );
      const indexes = listingDelta("indexes");
      assert.deepEqual(indexes.removed, []);
      assert.deepEqual(namesOf(indexes.added), [`${TABLE}_pkey`]);
      const triggers = listingDelta("triggers");
      assert.deepEqual(triggers.removed, []);
      assert.deepEqual(namesOf(triggers.added), [
        `${TABLE}.${TABLE}_guard`,
        `${TABLE}.${TABLE}_no_truncate`,
        `${TABLE}.${TABLE}_set_updated_at`,
      ]);
      const policies = listingDelta("policies");
      assert.deepEqual(policies.removed, []);
      assert.deepEqual(policies.added, [
        `${TABLE}.${TABLE}_select:SELECT:authenticated:has_staff_capability('manage_jurisdiction_configuration'::text, NULL::uuid, false):`,
      ]);
      assert.deepEqual(listingDelta("types"), {
        added: [`_${TABLE}`, TABLE],
        removed: [],
      });
      for (const name of ["views", "policy_types", "capability_codes"]) {
        assert.deepEqual(listingDelta(name), { added: [], removed: [] }, name);
      }
      assert.deepEqual(listingDelta("table_grants"), {
        added: [`${TABLE}:authenticated:SELECT`],
        removed: [],
      });
      for (const name of [
        "function_attributes",
        "function_comments",
        "function_bodies",
      ]) {
        const delta = listingDelta(name);
        assert.deepEqual(delta.removed, [], name);
        assert.deepEqual(
          namesOf(delta.added).map((n) => n.replaceAll(", ", ",")),
          [...NEW_FUNCTIONS],
          name,
        );
      }
      assert.equal(
        sql(`select count(*) from public.${TABLE};`, INVENTORY_DB),
        "0",
      );
      return { functions: NEW_FUNCTIONS };
    },
  );

  await check(
    "MIG-3 the functions' attributes and privileges: the validator (immutable) and the guard are security invoker and executable by no API role; the staff change is volatile, security definer with the pinned search_path and a 3-second lock timeout, executable by authenticated only; the public read is volatile (counted by the public read rate limit, DEV-001 pass 18g), security definer with the pinned search_path, executable by anon and authenticated only; the table is written by no API role",
    () => {
      const attributes = (signature) =>
        sql(
          `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') from pg_proc where oid = 'public.${signature}'::regprocedure;`,
        );
      assert.equal(
        attributes("practice_area_examples_valid(text[])"),
        "i:false:search_path=pg_catalog, pg_temp",
      );
      assert.equal(
        attributes("practice_area_presentations_guard()"),
        "v:false:search_path=pg_catalog, pg_temp",
      );
      assert.equal(
        attributes(
          "staff_set_practice_area_presentation(uuid, timestamptz, text, text[])",
        ),
        "v:true:search_path=pg_catalog, pg_temp;lock_timeout=3s",
      );
      // DEV-001 (release 6 pass 18g, owner decision #57): the public read is
      // volatile now that the public read rate limit counts it first.
      assert.equal(
        attributes("public_practice_area_presentations()"),
        "v:true:search_path=pg_catalog, pg_temp",
      );
      assert.equal(executors("practice_area_examples_valid(text[])"), "");
      assert.equal(executors("practice_area_presentations_guard()"), "");
      assert.equal(
        executors(
          "staff_set_practice_area_presentation(uuid, timestamptz, text, text[])",
        ),
        "authenticated",
      );
      assert.equal(
        executors("public_practice_area_presentations()"),
        "anon,authenticated",
      );
      for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            sql(
              `select has_table_privilege('${role}', 'public.${TABLE}', '${privilege}')::text;`,
            ),
            "false",
            `${role} ${privilege}`,
          );
        }
      }
      assert.equal(
        sql(
          `select has_table_privilege('anon', 'public.${TABLE}', 'SELECT')::text || has_table_privilege('authenticated', 'public.${TABLE}', 'SELECT')::text;`,
        ),
        "falsetrue",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// P: the rule, the staff change, the row policy and the public read
// ---------------------------------------------------------------------------

async function presentationChecks() {
  await check(
    "P-1 the examples rule admits up to four distinct examples of 3 to 120 characters of professional text and refuses five, a null item, a duplicate, a short or long item, outer whitespace, a control character, a nested array and a null array",
    () => {
      const valid = (expression) =>
        sql(`select public.practice_area_examples_valid(${expression})::text;`);
      const long = "x".repeat(121);
      const cases = {
        "'{}'::text[]": "true",
        [arr(["My landlord kept my deposit"])]: "true",
        [arr(["Aaa", "Bbb", "Ccc", "Ddd"])]: "true",
        [arr(["x".repeat(120)])]: "true",
        [arr(["Aaa", "Bbb", "Ccc", "Ddd", "Eee"])]: "false",
        "array['Aaa', null]::text[]": "false",
        [arr(["Aaa", "Aaa"])]: "false",
        [arr(["Ab"])]: "false",
        [arr([long])]: "false",
        [arr([" Leading space"])]: "false",
        [arr(["Trailing space "])]: "false",
        "array[E'Bell\\u0007here']::text[]": "false",
        "array[array['Aaa', 'Bbb']]::text[]": "false",
        "null::text[]": "false",
      };
      const seen = {};
      for (const [expression, expected] of Object.entries(cases)) {
        seen[expression] = valid(expression);
        assert.equal(seen[expression], expected, expression);
      }
      return Object.keys(seen).length;
    },
  );

  await check(
    "P-2 the staff change at the version the caller saw: a first save (no version) is created with one audit event holding the public copy; the same values change nothing; new values at the current version are applied with one audit event holding the copy before and after; clearing keeps the row; a missing, stale or unexpected version is a conflict and changes nothing",
    () => {
      const before = totals();
      const first = set(
        world.editor,
        world.A,
        null,
        "Disputes over rent and repairs",
        ["My landlord kept my deposit", "Repairs are not being made"],
      );
      assert.equal(first.outcome, "created", first.line);
      assert.ok(first.version);
      const row = rowOf(world.A);
      assert.equal(row.summary, "Disputes over rent and repairs");
      assert.deepEqual(row.examples, [
        "My landlord kept my deposit",
        "Repairs are not being made",
      ]);
      assert.equal(Date.parse(row.updated_at), Date.parse(first.version));
      assert.deepEqual(audits(world.A), [
        {
          actor: world.editor.user,
          type: "staff",
          before: null,
          after: {
            summary: "Disputes over rent and repairs",
            examples: [
              "My landlord kept my deposit",
              "Repairs are not being made",
            ],
          },
          jurisdiction: null,
        },
      ]);
      const same = set(
        world.editor,
        world.A,
        first.version,
        row.summary,
        row.examples,
      );
      assert.equal(same.outcome, "unchanged", same.line);
      assert.equal(audits(world.A).length, 1);
      const stale = set(
        world.editor,
        world.A,
        "2000-01-01T00:00:00Z",
        "Other",
        [],
      );
      assert.equal(stale.outcome, "conflict", stale.line);
      const missing = set(world.editor, world.A, null, "Other", []);
      assert.equal(missing.outcome, "conflict", missing.line);
      const unexpected = set(world.editor, world.B, first.version, "Other", []);
      assert.equal(unexpected.outcome, "conflict", unexpected.line);
      assert.equal(rowOf(world.B), null);
      const changed = set(world.editor, world.A, first.version, null, [
        "Repairs are not being made",
      ]);
      assert.equal(changed.outcome, "applied", changed.line);
      assert.notEqual(changed.version, first.version);
      const trail = audits(world.A);
      assert.equal(trail.length, 2);
      assert.deepEqual(trail[1].before, {
        summary: "Disputes over rent and repairs",
        examples: ["My landlord kept my deposit", "Repairs are not being made"],
      });
      assert.deepEqual(trail[1].after, {
        summary: null,
        examples: ["Repairs are not being made"],
      });
      const cleared = set(world.editor, world.A, changed.version, null, []);
      assert.equal(cleared.outcome, "applied", cleared.line);
      assert.deepEqual(
        { summary: rowOf(world.A).summary, examples: rowOf(world.A).examples },
        { summary: null, examples: [] },
      );
      assert.equal(
        Date.parse(rowOf(world.A).created_at),
        Date.parse(row.created_at),
      );
      // Clearing an area that has no row changes nothing.
      const nothing = set(world.editor, world.C, null, null, []);
      assert.equal(nothing.outcome, "unchanged", nothing.line);
      assert.equal(rowOf(world.C), null);
      const [rows, events] = totals().split("|").map(Number);
      const [rows0, events0] = before.split("|").map(Number);
      assert.equal(rows - rows0, 1);
      assert.equal(events - events0, 3);
      return { created: first.outcome, applied: changed.outcome };
    },
  );

  await check(
    "P-3 refusals change nothing: malformed input is invalid; a caller without the global catalogue grant (a jurisdiction-scoped grant, no grant, a client) or a staff member at aal1 is denied; an unknown area is not_found; anon cannot call it; the relation refuses direct writes from API roles, deletion, truncation and a change of its area or creation time",
    () => {
      const before = totals();
      const outcomes = {
        no_area: set(world.editor, null, null, "Summary", []).outcome,
        blank_summary: set(world.editor, world.B, null, "", []).outcome,
        long_summary: set(world.editor, world.B, null, "x".repeat(121), [])
          .outcome,
        spaced_summary: set(world.editor, world.B, null, " Summary", [])
          .outcome,
        null_examples: set(world.editor, world.B, null, "Summary", null)
          .outcome,
        five_examples: set(world.editor, world.B, null, null, [
          "Aaa",
          "Bbb",
          "Ccc",
          "Ddd",
          "Eee",
        ]).outcome,
        scoped: set(world.scoped, world.B, null, "Summary", []).outcome,
        plain: set(world.plain, world.B, null, "Summary", []).outcome,
        client: set(world.client, world.B, null, "Summary", []).outcome,
        aal1: set(world.editor, world.B, null, "Summary", [], { aal: "aal1" })
          .outcome,
        unknown: set(world.editor, uid(), null, "Summary", []).outcome,
        anon: as("anon", null, SET(world.B, null, "Summary", [])),
      };
      assert.deepEqual(outcomes, {
        no_area: "invalid",
        blank_summary: "invalid",
        long_summary: "invalid",
        spaced_summary: "invalid",
        null_examples: "invalid",
        five_examples: "invalid",
        scoped: "denied",
        plain: "denied",
        client: "denied",
        aal1: "denied",
        unknown: "not_found",
        anon: "ERROR 42501",
      });
      assert.equal(totals(), before);
      assert.equal(
        as(
          "authenticated",
          world.editor.auth,
          `insert into public.${TABLE} (practice_area_id, summary) values ('${world.B}', 'Direct');`,
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "authenticated",
          world.editor.auth,
          `update public.${TABLE} set summary = 'Direct';`,
        ),
        "ERROR 42501",
      );
      assert.equal(
        as("service_role", null, `delete from public.${TABLE};`),
        "ERROR 42501",
      );
      for (const statement of [
        `delete from public.${TABLE} where practice_area_id = '${world.A}';`,
        `truncate public.${TABLE};`,
        `update public.${TABLE} set practice_area_id = '${world.B}' where practice_area_id = '${world.A}';`,
        `update public.${TABLE} set created_at = now() - interval '1 day' where practice_area_id = '${world.A}';`,
      ]) {
        const result = psql(`begin; ${statement} rollback;`);
        assert.notEqual(result.status, 0, statement);
        assert.equal(sqlstateOf(result.stderr), "55000", statement);
      }
      // The practice area itself cannot be deleted from under its copy.
      const fk = psql(
        `begin; set local session_replication_role = origin; delete from public.practice_areas where id = '${world.A}'; rollback;`,
      );
      assert.notEqual(fk.status, 0);
      assert.equal(totals(), before);
      return outcomes;
    },
  );

  await check(
    "P-4 the row policy: only a holder of the global catalogue grant at aal2 reads the rows (with inactive areas' copy and withheld text as entered); a jurisdiction-scoped grant, no grant, a client, the same staff member at aal1 and anon read none",
    () => {
      const read = (person, options) =>
        rowsAs(
          "authenticated",
          person.auth,
          `select practice_area_id::text from public.${TABLE} order by practice_area_id;`,
          options,
        );
      const all = sql(
        `select string_agg(practice_area_id::text, ',' order by practice_area_id) from public.${TABLE};`,
      ).split(",");
      assert.deepEqual(read(world.editor), all);
      assert.deepEqual(read(world.scoped), []);
      assert.deepEqual(read(world.plain), []);
      assert.deepEqual(read(world.client), []);
      assert.deepEqual(read(world.editor, { aal: "aal1" }), []);
      assert.equal(
        as("anon", null, `select count(*) from public.${TABLE};`),
        "ERROR 42501",
      );
      return { rows: all.length };
    },
  );

  await check(
    "P-5 the public read (anon and authenticated alike) answers the active areas' copy in the catalogue's name order, never an inactive area; a summary carrying a banned claim is withheld and such an example is dropped with the others kept in order; an area left with neither is not answered",
    () => {
      const B = set(world.editor, world.B, null, "Money owed and contracts", [
        "A customer will not pay me",
        "Find the best attorney for this",
        "A contract was broken",
      ]);
      assert.equal(B.outcome, "created", B.line);
      const A = rowOf(world.A);
      const a = set(world.editor, world.A, A.updated_at, "Rent and repairs", [
        "My landlord kept my deposit",
      ]);
      assert.equal(a.outcome, "applied", a.line);
      const C = set(
        world.editor,
        world.C,
        null,
        "Rosuno recommends this area",
        ["Our best match for you"],
      );
      assert.equal(C.outcome, "created", C.line);
      const off = set(world.editor, world.off, null, "Inactive copy", [
        "This area is inactive",
      ]);
      assert.equal(off.outcome, "created", off.line);
      const expected = [
        `${world.A}=Rent and repairs=My landlord kept my deposit`,
        `${world.B}=Money owed and contracts=A customer will not pay me/A contract was broken`,
      ];
      assert.deepEqual(publicRead("anon", null), expected);
      assert.deepEqual(
        publicRead("authenticated", world.client.auth),
        expected,
      );
      // An inactive area's copy stays stored for the staff, but is not public.
      assert.equal(rowOf(world.off).summary, "Inactive copy");
      return expected.length;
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
    await presentationChecks();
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
