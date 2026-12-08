// DEV-001 disposable PostgreSQL proof: the per-notification read marker
// (notification_reads, notification_mark_read, notification_unread_count) of
// the notification bell's unread count (pass 8). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-notification-reads-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54408). The roles anon,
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
// DEV_001_NOTIFICATION_READS_REPOSITORY_ROOT to a directory whose
// supabase/migrations holds every committed migration plus the draft; the
// draft must then be the newest file, and its register row is not checked
// (the register is checked when the proof runs in the repository).
//
// Every account, profile and Notification is synthetic test data planted by
// the owner role in this disposable cluster, never a product value: the
// Notifications are emitted through the S10 outbox itself (notification_emit,
// an in-app and an email Notification per event, with synthetic source event
// ids). Request sessions are modelled as PostgREST sets them from a verified
// JWT: request.jwt.claim.sub and the JSON request.jwt.claims (aal2 unless a
// probe says otherwise); anonymous and service_role requests run without a
// subject.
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
const PORT = 54408;
const DB = "rosuno_dev001_notification_reads_proof";
const BASE_DB = "rosuno_dev001_notification_reads_proof_base";
const INVENTORY_DB = "rosuno_dev001_notification_reads_proof_inventory";
const PREPARATION_VARIABLE = "DEV_001_NOTIFICATION_READS_REPOSITORY_ROOT";
const PREPARATION = process.env[PREPARATION_VARIABLE];
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261206010000_dev_001_client_talk_now_consultation.sql";
const OWN_MIGRATION = "20261206020000_dev_001_notification_reads.sql";
const OWN_SHA256 =
  "6a452d43a58c95f5bd4ddaf982ff245c5b838a26e107e6c6d5bf3418913a599f";
const OWN_SEQUENCE = 94;
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-notification-reads-proof";
const TMP_PREFIX = "rosuno-dev-001-notification-reads-db-proof-";

const TABLE = "notification_reads";
const MARK = "notification_mark_read(uuid[])";
const COUNT = "notification_unread_count()";
const GUARD = "notification_reads_guard()";
const NEW_FUNCTIONS = Object.freeze([GUARD, MARK, COUNT].sort());

const report = {
  proof: "DEV-001 notification read marker disposable local PostgreSQL proof",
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
// Synthetic accounts and Notifications (test data only)
// ---------------------------------------------------------------------------

// One statement as a request, in its own committed transaction: its output
// without the session lines' "t" (an empty result is ""), or "ERROR <sqlstate>".
function answerAs(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "commit;",
      "",
    ].join("\n"),
  );
  if (result.status !== 0) {
    return `ERROR ${sqlstateOf(result.stderr)}`;
  }
  return result.stdout
    .split("\n")
    .filter((line) => line !== "t")
    .join("\n")
    .trim();
}

const world = {};

function newAccount(accountState = "active") {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', '${accountState}');`,
  );
  return { auth, user };
}

function newClient() {
  const account = newAccount();
  sql(
    `insert into public.client_profiles (id, user_id) values ('${uid()}', '${account.user}');`,
  );
  return account;
}

function newAttorney() {
  const account = newAccount();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state) values ('${uid()}', '${account.user}', 'approved');`,
  );
  return account;
}

function newStaff() {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  return account;
}

// Emits n Notification events to the recipient through the S10 outbox (an
// in-app and an email Notification each), oldest first.
function emit(account, n = 1, type = "request_accepted") {
  const source = {
    request_accepted: "consultation_request.accepted",
    request_awaiting_decision: "consultation_request.awaiting_attorney",
  }[type];
  sql(
    Array.from(
      { length: n },
      () =>
        `select public.notification_emit('${account.user}', '${type}', '${source}', '${uid()}');`,
    ).join("\n"),
  );
}

const inAppIds = (account, extra = "") =>
  sql(
    `select coalesce(string_agg(id::text, ',' order by created_at desc, id desc), '') from public.notifications where recipient_user_id = '${account.user}' and channel = 'in_app' ${extra};`,
  )
    .split(",")
    .filter(Boolean);
const emailIds = (account) =>
  sql(
    `select coalesce(string_agg(id::text, ','), '') from public.notifications where recipient_user_id = '${account.user}' and channel = 'email';`,
  )
    .split(",")
    .filter(Boolean);
const markers = (ids) =>
  Number(
    sql(
      `select count(*) from public.notification_reads where notification_id = any (${idArray(ids)});`,
    ),
  );
const allMarkers = () =>
  Number(sql("select count(*) from public.notification_reads;"));

const idArray = (ids) =>
  ids === null
    ? "null::uuid[]"
    : `array[${ids.map((id) => `${lit(id)}::uuid`).join(", ")}]::uuid[]`;
const MARK_SQL = (ids) =>
  `select coalesce(string_agg(marked::text, ','), '') from public.notification_mark_read(${ids}) ;`;
const COUNT_SQL =
  "select coalesce(string_agg(unread_count::text, ','), '') from public.notification_unread_count() ;";
const markAs = (account, ids, options = {}) =>
  answerAs("authenticated", account.auth, MARK_SQL(idArray(ids)), options);
const countAs = (account, options = {}) =>
  answerAs("authenticated", account.auth, COUNT_SQL, options);
const AAL1 = Object.freeze({ aal: "aal1" });

// Everything of the Notifications, the audit trail and the jobs that a mark
// or a count must leave as it was.
const untouched = () =>
  sql(
    "select md5(coalesce(string_agg(n::text, ',' order by n.id), '')) || '|' || (select count(*) from public.audit_events) || '|' || (select count(*) from public.operational_jobs) from public.notifications n;",
  );

function seed() {
  world.client = newClient();
  world.other = newClient();
  world.attorney = newAttorney();
  world.staff = newStaff();
  world.bare = newAccount();
  world.suspended = newClient();
  emit(world.client, 3);
  emit(world.other, 2);
  emit(world.attorney, 2, "request_awaiting_decision");
  emit(world.suspended, 1);
  sql(
    `update public.users set account_state = 'suspended' where id = '${world.suspended.user}';`,
  );
}

// ---------------------------------------------------------------------------
// MIG: the migration, the catalog it leaves, privileges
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
  internal_triggers:
    "select coalesce(string_agg(t.tgrelid::regclass::text || ':' || t.tgfoid::regproc::text || ':' || coalesce(c.conname, ''), '|' order by t.tgrelid::regclass::text, t.tgfoid::regproc::text, c.conname), '') from pg_trigger t left join pg_constraint c on c.oid = t.tgconstraint where t.tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, '|' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  views:
    "select coalesce(string_agg(viewname, '|' order by viewname), '') from pg_views where schemaname = 'public';",
  sequences:
    "select coalesce(string_agg(sequencename, '|' order by sequencename), '') from pg_sequences where schemaname = 'public';",
  policy_types:
    "select coalesce(string_agg(code, '|' order by code), '') from public.policy_types;",
  capability_codes:
    "select coalesce(string_agg(capability_code, '|' order by capability_code), '') from public.capability_definitions;",
  table_grants:
    "select coalesce(string_agg(table_schema || '.' || table_name || ':' || grantee || ':' || privilege_type, '|' order by table_schema, table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema in ('public', 'auth') and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');",
  default_privileges:
    "select coalesce(string_agg(defaclrole::regrole::text || ':' || defaclobjtype::text || ':' || array_to_string(defaclacl, ';'), '|' order by defaclrole::regrole::text, defaclobjtype), '') from pg_default_acl;",
  functions:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ';'), '') || ':' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace in ('public'::regnamespace, 'auth'::regnamespace) and p.prokind in ('f', 'p');",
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

const namesOf = (entries) => entries.map((e) => e.split(":")[0]).sort();

const executors = (signature) =>
  sql(
    `select coalesce(string_agg(r.rolname, ',' order by r.rolname), '') from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.rolname, 'public.${signature}', 'execute');`,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the notification reads migration directly follows the client Talk Now consultation migration, its bytes are the pinned bytes, it is registered as sequence 94 (chained, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments, bodies and literals it holds exactly the relation, row security, the guard and its two triggers, the table revocation, the two functions, their revocations from public, anon, authenticated and service_role, the two grants to authenticated and the comments: no insert, update, delete, policy or seed",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 3);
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
        "create table <definition>",
        "alter table public.notification_reads enable row level security",
        "create function public.notification_reads_guard() … as <body>",
        "create trigger notification_reads_guard before insert or update or delete on public.notification_reads for each row execute function public.notification_reads_guard()",
        "create trigger notification_reads_no_truncate before truncate on public.notification_reads for each statement execute function public.notification_reads_guard()",
        "revoke all on table public.notification_reads from public, anon, authenticated, service_role",
        "create function public.notification_mark_read(p_notification_ids uuid[]) … as <body>",
        "create function public.notification_unread_count() … as <body>",
        "revoke all on function public.notification_reads_guard() from public, anon, authenticated, service_role",
        "revoke all on function public.notification_mark_read(uuid[]) from public, anon, authenticated, service_role",
        "grant execute on function public.notification_mark_read(uuid[]) to authenticated",
        "revoke all on function public.notification_unread_count() from public, anon, authenticated, service_role",
        "grant execute on function public.notification_unread_count() to authenticated",
        "comment on table public.notification_reads is <text>",
        "comment on function public.notification_reads_guard() is <text>",
        "comment on function public.notification_mark_read(uuid[]) is <text>",
        "comment on function public.notification_unread_count() is <text>",
      ]);
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the new relation (row security on, its two columns, primary key, foreign key to notifications restricting update and delete with its internal triggers, primary key index, guard and no-truncate triggers on itself only, no policy, no table grant to any API role) and the three new functions; no existing relation, column, constraint, index, trigger, policy, type, view, sequence, policy type, capability, grant, default privilege or function changes, and nothing is seeded",
    () => {
      assert.deepEqual(listingDelta("relations"), {
        added: [`i:${TABLE}_pkey:false:false`, `r:${TABLE}:true:false`],
        removed: [],
      });
      const columns = listingDelta("columns");
      assert.deepEqual(columns.removed, []);
      assert.deepEqual(columns.added, [
        `${TABLE}.notification_id:uuid:NO:`,
        `${TABLE}.read_at:timestamp with time zone:NO:statement_timestamp()`,
      ]);
      assert.deepEqual(listingDelta("constraints"), {
        added: [
          `${TABLE}.${TABLE}_notification_id_fkey:FOREIGN KEY (notification_id) REFERENCES notifications(id) ON UPDATE RESTRICT ON DELETE RESTRICT`,
          `${TABLE}.${TABLE}_pkey:PRIMARY KEY (notification_id)`,
        ],
        removed: [],
      });
      const indexes = listingDelta("indexes");
      assert.deepEqual(indexes.removed, []);
      assert.equal(indexes.added.length, 1);
      assert.match(
        indexes.added[0],
        /^CREATE UNIQUE INDEX notification_reads_pkey ON public\.notification_reads USING btree \(notification_id\)$/,
      );
      const triggers = listingDelta("triggers");
      assert.deepEqual(triggers.removed, []);
      assert.deepEqual(namesOf(triggers.added), [
        `${TABLE}.${TABLE}_guard`,
        `${TABLE}.${TABLE}_no_truncate`,
      ]);
      // The foreign key's own internal triggers: two on the referencing
      // relation, two on notifications; nothing else internal is added.
      assert.deepEqual(listingDelta("internal_triggers"), {
        added: [
          `${TABLE}:"RI_FKey_check_ins":${TABLE}_notification_id_fkey`,
          `${TABLE}:"RI_FKey_check_upd":${TABLE}_notification_id_fkey`,
          `notifications:"RI_FKey_restrict_del":${TABLE}_notification_id_fkey`,
          `notifications:"RI_FKey_restrict_upd":${TABLE}_notification_id_fkey`,
        ],
        removed: [],
      });
      for (const name of [
        "policies",
        "views",
        "sequences",
        "policy_types",
        "capability_codes",
        "table_grants",
        "default_privileges",
      ]) {
        assert.deepEqual(listingDelta(name), { added: [], removed: [] }, name);
      }
      assert.deepEqual(listingDelta("types"), {
        added: [`_${TABLE}`, TABLE],
        removed: [],
      });
      const functions = listingDelta("functions");
      assert.deepEqual(functions.removed, []);
      assert.deepEqual(
        namesOf(
          functions.added.map((f) =>
            f.replace(/\(([^)]*)\)/, (m) => m.replaceAll(":", ";")),
          ),
        ).map((n) => n.replaceAll(";", ":")),
        [...NEW_FUNCTIONS],
      );
      assert.equal(
        sql(`select count(*) from public.${TABLE};`, INVENTORY_DB),
        "0",
      );
      return { functions: NEW_FUNCTIONS };
    },
  );

  await check(
    "MIG-3 the functions' attributes and privileges: the guard is security invoker with the pinned search_path, executable by no API role; the mark is volatile, security definer with the pinned search_path and a 3-second lock timeout, executable by authenticated only; the count is stable, security definer with the pinned search_path, executable by authenticated only; each has exactly its argument list and result and a DEV-001 comment; no API role holds any privilege on the relation, and row security is on with no policy",
    () => {
      const shape = (signature) =>
        sql(
          `select provolatile::text || '#' || prosecdef::text || '#' || array_to_string(proconfig, ';') || '#' || pg_get_function_identity_arguments(oid) || '#' || pg_get_function_result(oid) || '#' || left(obj_description(oid, 'pg_proc'), 7) from pg_proc where oid = 'public.${signature}'::regprocedure;`,
        );
      assert.equal(
        shape(GUARD),
        "v#false#search_path=pg_catalog, pg_temp##trigger#DEV-001",
      );
      assert.equal(
        shape(MARK),
        "v#true#search_path=pg_catalog, pg_temp;lock_timeout=3s#p_notification_ids uuid[]#TABLE(marked integer)#DEV-001",
      );
      assert.equal(
        shape(COUNT),
        "s#true#search_path=pg_catalog, pg_temp##TABLE(unread_count integer)#DEV-001",
      );
      assert.equal(executors(GUARD), "");
      assert.equal(executors(MARK), "authenticated");
      assert.equal(executors(COUNT), "authenticated");
      for (const signature of NEW_FUNCTIONS) {
        assert.equal(
          sql(
            `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${signature}'::regprocedure and a.grantee = 0)::text;`,
          ),
          "false",
          signature,
        );
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const privilege of ["select", "insert", "update", "delete"]) {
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
        sql(`select count(*) from pg_policies where tablename = '${TABLE}';`),
        "0",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// GUARD, AUTH and DATA
// ---------------------------------------------------------------------------

function refusedState(statement) {
  const result = psql(statement);
  assert.notEqual(result.status, 0, statement);
  return sqlstateOf(result.stderr);
}

async function behaviourChecks() {
  await check(
    "GUARD-1 the relation holds for every role, the owner included: only an in-app Notification is marked (an email Notification and an unknown id are refused), a marker is set once (a second is a primary key conflict), never changed, deleted or truncated; API roles can neither read nor write it directly",
    () => {
      const [first] = inAppIds(world.other);
      assert.equal(
        refusedState(
          `insert into public.notification_reads (notification_id) values ('${emailIds(world.other)[0]}');`,
        ),
        "23514",
      );
      assert.equal(
        refusedState(
          `insert into public.notification_reads (notification_id) values ('${uid()}');`,
        ),
        "23514",
      );
      sql(
        `begin; insert into public.notification_reads (notification_id) values ('${first}');
         savepoint s;
         select 1;
         rollback;`,
      );
      assert.equal(
        refusedState(
          `begin; insert into public.notification_reads (notification_id) values ('${first}'); insert into public.notification_reads (notification_id) values ('${first}'); commit;`,
        ),
        "23505",
      );
      for (const statement of [
        `update public.notification_reads set read_at = now() where notification_id = '${first}';`,
        `delete from public.notification_reads where notification_id = '${first}';`,
        "truncate public.notification_reads;",
      ]) {
        assert.equal(
          refusedState(
            `begin; insert into public.notification_reads (notification_id) values ('${first}'); ${statement} commit;`,
          ),
          "55000",
          statement,
        );
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          answerAs(
            role,
            role === "authenticated" ? world.other.auth : null,
            `select count(*) from public.${TABLE};`,
          ),
          "ERROR 42501",
          role,
        );
        assert.equal(
          answerAs(
            role,
            role === "authenticated" ? world.other.auth : null,
            `insert into public.${TABLE} (notification_id) values ('${first}');`,
          ),
          "ERROR 42501",
          role,
        );
      }
      assert.equal(allMarkers(), 0);
    },
  );

  await check(
    "AUTH-1 the count and the mark answer the notification center's own caller only: a client (aal1 or aal2) and an attorney at aal2 are answered; an attorney at aal1 or without claims, a suspended User, a User without a profile answered only their own (none), and a request without a subject get no row and write nothing; anon and service_role may not execute either function",
    () => {
      const before = untouched();
      assert.equal(countAs(world.client, AAL1), "3");
      assert.equal(countAs(world.client), "3");
      assert.equal(countAs(world.attorney), "2");
      assert.equal(countAs(world.staff), "0");
      assert.equal(countAs(world.bare), "0");
      for (const [account, options] of [
        [world.attorney, AAL1],
        [world.attorney, { aal: null }],
        [world.suspended, {}],
      ]) {
        assert.equal(countAs(account, options), "", JSON.stringify(options));
        assert.equal(
          markAs(account, inAppIds(account), options),
          "",
          JSON.stringify(options),
        );
      }
      assert.equal(
        answerAs("authenticated", null, COUNT_SQL, { aal: null }),
        "",
      );
      assert.equal(
        answerAs(
          "authenticated",
          null,
          MARK_SQL(idArray(inAppIds(world.client))),
          {
            aal: null,
          },
        ),
        "",
      );
      for (const role of ["anon", "service_role"]) {
        assert.equal(answerAs(role, null, COUNT_SQL), "ERROR 42501", role);
        assert.equal(
          answerAs(role, null, MARK_SQL(idArray(inAppIds(world.client)))),
          "ERROR 42501",
          role,
        );
      }
      assert.equal(allMarkers(), 0);
      assert.equal(untouched(), before);
    },
  );

  await check(
    "DATA-1 recipient-only and idempotent: a client marking its own in-app Notifications writes one marker each and its count falls to match; marking them again writes nothing; another client's, the attorney's, an email Notification and an unknown id given by that client (alone or mixed with its own) write nothing for anyone and leave every other count unchanged; the attorney at aal2 marks its own the same way",
    () => {
      const own = inAppIds(world.client);
      const others = [
        ...inAppIds(world.other),
        ...inAppIds(world.attorney),
        ...emailIds(world.client),
        ...emailIds(world.other),
        uid(),
      ];
      assert.equal(markAs(world.client, others, AAL1), "0");
      assert.equal(markers(others), 0);
      assert.equal(countAs(world.other), "2");
      assert.equal(countAs(world.attorney), "2");
      assert.equal(markAs(world.client, [own[0], ...others], AAL1), "1");
      assert.equal(countAs(world.client, AAL1), "2");
      assert.equal(markAs(world.client, own, AAL1), "2");
      assert.equal(countAs(world.client, AAL1), "0");
      assert.equal(markAs(world.client, own, AAL1), "0");
      assert.equal(markers(own), 3);
      assert.equal(markers(others), 0);
      assert.equal(countAs(world.other), "2");
      assert.equal(countAs(world.attorney), "2");
      assert.equal(markAs(world.attorney, inAppIds(world.attorney)), "2");
      assert.equal(countAs(world.attorney), "0");
      assert.equal(countAs(world.other), "2");
      // A new event after marking is unread again.
      emit(world.client, 1);
      assert.equal(countAs(world.client, AAL1), "1");
      return { markers: allMarkers() };
    },
  );

  await check(
    "DATA-2 the count is the notification center's own window: of the newest 100 in-app Notifications (the center's order), those without a marker; with 105 unread it answers 100, and marking exactly the 100 the center shows brings it to 0 although the 5 oldest stay unmarked; the count equals the center's rows without a marker",
    () => {
      const heavy = newClient();
      emit(heavy, 105);
      assert.equal(countAs(heavy, AAL1), "100");
      const shown = rowsAs(
        "authenticated",
        heavy.auth,
        "select notification_id from public.notification_center();",
        AAL1,
      );
      assert.equal(shown.length, 100);
      assert.deepEqual(shown, inAppIds(heavy).slice(0, 100));
      assert.equal(markAs(heavy, shown.slice(0, 40), AAL1), "40");
      const unmarkedShown = Number(
        sql(
          `select count(*) from unnest(${idArray(shown)}) as s(id) where not exists (select 1 from public.notification_reads r where r.notification_id = s.id);`,
        ),
      );
      assert.equal(countAs(heavy, AAL1), String(unmarkedShown));
      assert.equal(unmarkedShown, 60);
      assert.equal(markAs(heavy, shown, AAL1), "60");
      assert.equal(countAs(heavy, AAL1), "0");
      assert.equal(markers(inAppIds(heavy).slice(100)), 0);
    },
  );

  await check(
    "DATA-3 malformed input writes nothing: a null array, a two-dimensional array and more than 100 ids get no row; an empty array marks nothing (0); exactly 100 ids are accepted",
    () => {
      const fresh = newClient();
      emit(fresh, 2);
      const own = inAppIds(fresh);
      const filler = (n) => Array.from({ length: n }, () => uid());
      assert.equal(
        answerAs("authenticated", fresh.auth, MARK_SQL("null::uuid[]"), AAL1),
        "",
      );
      assert.equal(
        answerAs(
          "authenticated",
          fresh.auth,
          MARK_SQL(`array[[${lit(own[0])}::uuid], [${lit(own[1])}::uuid]]`),
          AAL1,
        ),
        "",
      );
      assert.equal(markAs(fresh, [...own, ...filler(99)], AAL1), "");
      assert.equal(markers(own), 0);
      assert.equal(markAs(fresh, [], AAL1), "0");
      assert.equal(markAs(fresh, [...own, ...filler(98)], AAL1), "2");
      assert.equal(markers(own), 2);
    },
  );

  await check(
    "DATA-4 the existing semantics are unchanged: marking changes no Notification (state, delivered, acknowledged, flags), writes no audit event and no job; the center answers the same rows before and after; an acknowledgement-required Notification is still acknowledged after it was marked (audited as before), and a marker can follow an acknowledgement; the count writes nothing",
    () => {
      const ack = newClient();
      // Acknowledgement configuration for this probe: a development
      // notification policy version requiring acknowledgement of
      // request_accepted (test values only).
      sql(
        `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
         values ('${uid()}', 'notification', null, null, 'synthetic-dev001-notification-reads', '{"acknowledgement_required_types": ["request_accepted"]}'::jsonb, 'draft', now() - interval '1 hour', true);`,
      );
      emit(ack, 2);
      const [newer, older] = inAppIds(ack);
      assert.equal(
        sql(
          `select string_agg(ack_required::text, ',') from public.notifications where id in ('${newer}', '${older}');`,
        ),
        "true,true",
      );
      const center = () =>
        rowsAs(
          "authenticated",
          ack.auth,
          "select row_to_json(c)::text from public.notification_center() c;",
          AAL1,
        );
      const centerBefore = center();
      const before = untouched();
      assert.equal(markAs(ack, [newer], AAL1), "1");
      assert.equal(countAs(ack, AAL1), "1");
      assert.equal(untouched(), before);
      assert.deepEqual(center(), centerBefore);
      const audits = Number(sql("select count(*) from public.audit_events;"));
      assert.equal(
        answerAs(
          "authenticated",
          ack.auth,
          `select public.notification_acknowledge('${newer}');`,
          AAL1,
        ),
        "acknowledged",
      );
      assert.equal(
        Number(sql("select count(*) from public.audit_events;")),
        audits + 1,
      );
      assert.equal(
        answerAs(
          "authenticated",
          ack.auth,
          `select public.notification_acknowledge('${older}');`,
          AAL1,
        ),
        "acknowledged",
      );
      assert.equal(countAs(ack, AAL1), "1");
      assert.equal(markAs(ack, [older], AAL1), "1");
      assert.equal(countAs(ack, AAL1), "0");
      assert.equal(
        sql(
          `select string_agg(state, ',' order by id) from public.notifications where id in ('${newer}', '${older}');`,
        ),
        "acknowledged,acknowledged",
      );
      const settled = untouched();
      countAs(ack, AAL1);
      countAs(world.client, AAL1);
      assert.equal(untouched(), settled);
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
