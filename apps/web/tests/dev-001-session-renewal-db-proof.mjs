// DEV-001 disposable PostgreSQL proof: the server's observation of a provider
// session whose token was silently renewed (scheduling_observe_session,
// replaced forward only). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-session-renewal-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54396). The roles anon,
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
// Preparation mode (before the migration is committed): set
// DEV_001_SESSION_RENEWAL_REPOSITORY_ROOT to a directory whose
// supabase/migrations holds every committed migration plus the draft; the
// draft must then be the newest file, and its register row is not checked.
//
// Every account, Attorney Profile, provider session and Instant intent is
// synthetic test data planted by the owner role in this disposable cluster.
// Request sessions are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (aal2 with a
// session_id and an exp claim unless a probe says otherwise).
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
const PORT = 54396;
const DB = "rosuno_dev001_session_renewal_proof";
const BASE_DB = "rosuno_dev001_session_renewal_proof_base";
const INVENTORY_DB = "rosuno_dev001_session_renewal_proof_inventory";
const PREPARATION = process.env.DEV_001_SESSION_RENEWAL_REPOSITORY_ROOT;
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261201010000_dev_001_staff_member_identities.sql";
const OWN_MIGRATION = "20261201020000_dev_001_session_renewal_observation.sql";
const OWN_SHA256 =
  "0c6be95ad040c649f21b2a0671a6edb976c18e4524566943fff9d386419df89d";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const FUNCTION = "scheduling_observe_session(uuid)";

const report = {
  proof:
    "DEV-001 renewed provider session observation disposable local PostgreSQL proof",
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
  return `'${String(value).replaceAll("'", "''")}'`;
}

// The session lines of one request: a role, a JWT subject and the JWT
// claims, aal2 with the provider session's session_id and exp claims unless
// the options say otherwise (aal "aal1", or claims null for none).
function sessionLines(role, sub, { aal = "aal2", session = null } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
    );
    if (aal !== null) {
      const claims = { sub, role, aal };
      if (session !== null) {
        claims.session_id = session.id;
        claims.exp = session.exp;
      }
      lines.push(
        `select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) is not null;`,
      );
    }
  }
  return lines;
}

// One statement as a request, in its own transaction: the output without the
// session lines' "t", or "ERROR <sqlstate>".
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
  if (result.status !== 0) {
    return `ERROR ${sqlstateOf(result.stderr)}`;
  }
  return result.stdout
    .split("\n")
    .filter((line) => line !== "t")
    .join("\n")
    .trim();
}

const uid = () => randomUUID();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const nowSeconds = () => Math.floor(Date.now() / 1000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    path.join(os.tmpdir(), "rosuno-dev-001-session-renewal-db-proof-"),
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

// The migration set, its order and (in the repository) its registration.
function applyMigrations() {
  const files = migrationFiles();
  const own = files.indexOf(OWN_MIGRATION);
  assert.ok(own > 0, `${OWN_MIGRATION} is present`);
  assert.equal(
    files[own - 1],
    PREVIOUS_MIGRATION,
    "the session renewal migration directly follows the staff member identities migration",
  );
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION)),
  );
  if (PREPARATION) {
    assert.equal(own, files.length - 1, "the draft is the newest migration");
    report.migrations.registration =
      "not checked in preparation mode (DEV_001_SESSION_RENEWAL_REPOSITORY_ROOT is set); the register row, the Program reference and every later migration are checked when the proof runs in the repository";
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
    assert.equal(row.sequence, 81);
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
    process.stderr.write(`[dev-001-session-renewal-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-session-renewal-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic accounts (test data only)
// ---------------------------------------------------------------------------

const world = {};

function attorney(stage = "approved") {
  const auth = uid();
  const user = uid();
  const profile = uid();
  sql(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     insert into public.attorney_profiles (id, user_id, profile_state) values ('${profile}', '${user}', '${stage}');`,
  );
  return { auth, user, profile };
}

const TOUCH = "select public.scheduling_touch_session();";
const END = "select public.scheduling_end_session();";
const touch = (account, session, options = {}) =>
  as("authenticated", account.auth, TOUCH, { session, ...options });
const newSession = (seconds = 120) => ({
  id: uid(),
  exp: nowSeconds() + seconds,
});
const sessionRow = (session) =>
  JSON.parse(
    sql(
      `select coalesce(row_to_json(s)::text, 'null') from public.application_sessions s where auth_session_reference = '${sha256(session.id)}';`,
    ) || "null",
  );
const ms = (timestamp) => Date.parse(timestamp);

function seed() {
  world.A = attorney();
  world.B = attorney();
}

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
  // Every function's identity, attributes, privileges and comment (the body
  // is compared separately).
  function_attributes:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || pg_get_function_result(p.oid) || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || p.proowner::regrole::text || ':' || coalesce(array_to_string(p.proacl, ';'), '') || ':' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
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

async function migrationChecks() {
  await check(
    "MIG-1 the session renewal migration directly follows the staff member identities migration, its bytes are the pinned bytes, it is registered as sequence 81 (depends on the identities migration, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly one create or replace of scheduling_observe_session(p_user uuid) with the same result, language, volatility, security mode and search_path",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 1);
      const outside = text
        .replace(body, "as <body>;")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      assert.deepEqual(outside, [
        "create or replace function public.scheduling_observe_session(p_user uuid) returns table (outcome text, session_id uuid, session_expires_at timestamptz) language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as <body>",
      ]);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only in the body of scheduling_observe_session(uuid): no relation, column, constraint, index, trigger, policy, type, view, capability code or table grant changes, every function keeps its identity, result, volatility, security mode, configuration, owner, privileges and comment, and no other function body changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "function_bodies") {
          assert.equal(delta.added.length, 1, name);
          assert.equal(delta.removed.length, 1, name);
          assert.ok(delta.added[0].startsWith(`${FUNCTION}:`), delta.added[0]);
          assert.ok(
            delta.removed[0].startsWith(`${FUNCTION}:`),
            delta.removed[0],
          );
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      // Still executable by no API role.
      assert.equal(
        sql(
          `select coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${FUNCTION}'::regprocedure;`,
        ),
        "postgres=X/postgres",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// OBS: renewed, ended, revoked and foreign sessions
// ---------------------------------------------------------------------------

async function observationChecks() {
  await check(
    "OBS-1 a provider session whose stored expiry passed while it was not observed is observed again by its renewed token (the same session_id, a later exp): the stored expiry moves forward to the renewed token's first, the one application session is kept and its start is audited once; the expired token itself is still refused (no_session) and an older token never moves the expiry back",
    async () => {
      const session = newSession(2);
      assert.equal(touch(world.A, session), "observed");
      const first = sessionRow(session);
      assert.equal(ms(first.expires_at), session.exp * 1000);
      await delay(3200);
      assert.equal(touch(world.A, session), "no_session");
      const renewed = { id: session.id, exp: nowSeconds() + 300 };
      assert.equal(touch(world.A, renewed), "observed");
      const after = sessionRow(session);
      assert.equal(after.id, first.id);
      assert.equal(ms(after.expires_at), renewed.exp * 1000);
      assert.equal(after.ended_at, null);
      assert.equal(
        touch(world.A, { id: session.id, exp: nowSeconds() + 60 }),
        "observed",
      );
      assert.equal(ms(sessionRow(session).expires_at), renewed.exp * 1000);
      assert.equal(
        sql(
          `select count(*) from public.application_sessions where auth_session_reference = '${sha256(session.id)}';`,
        ),
        "1",
      );
      assert.equal(
        sql(
          `select count(*) from public.audit_events where action_code = 'application_session.started' and resource_id = '${first.id}';`,
        ),
        "1",
      );
      world.renewed = renewed;
    },
  );
  await check(
    "OBS-2 a session that has ended (signed out) or been revoked is final: a renewed token of it answers no_session and its stored expiry does not move",
    async () => {
      const ended = newSession(2);
      assert.equal(touch(world.A, ended), "observed");
      assert.equal(
        as("authenticated", world.A.auth, END, { session: ended }),
        "ended",
      );
      await delay(2500);
      const before = sessionRow(ended).expires_at;
      assert.equal(
        touch(world.A, { id: ended.id, exp: nowSeconds() + 300 }),
        "no_session",
      );
      assert.equal(sessionRow(ended).expires_at, before);
      const revoked = newSession(120);
      assert.equal(touch(world.A, revoked), "observed");
      sql(
        `update public.application_sessions set revoked_at = clock_timestamp() where auth_session_reference = '${sha256(revoked.id)}';`,
      );
      const fixed = sessionRow(revoked).expires_at;
      assert.equal(
        touch(world.A, { id: revoked.id, exp: nowSeconds() + 600 }),
        "no_session",
      );
      assert.equal(sessionRow(revoked).expires_at, fixed);
    },
  );
  await check(
    "OBS-3 the other refusals are unchanged: another User's provider session is denied (renewed or not), a token without a session_id or with an expired exp answers no_session, and the heartbeat still needs aal2 (aal1 and missing claims are denied)",
    () => {
      assert.equal(touch(world.B, world.renewed), "denied");
      assert.equal(
        touch(world.B, { id: world.renewed.id, exp: nowSeconds() + 900 }),
        "denied",
      );
      assert.equal(touch(world.A, null), "no_session");
      assert.equal(
        touch(world.A, { id: uid(), exp: nowSeconds() - 5 }),
        "no_session",
      );
      assert.equal(touch(world.A, newSession(), { aal: "aal1" }), "denied");
      assert.equal(touch(world.A, newSession(), { aal: null }), "denied");
    },
  );
  await check(
    "OBS-4 re-observing a renewed session never revives an Instant intent whose server lease lapsed while it was unobserved: the intent's expiry is unchanged and Instant mode reads off",
    async () => {
      const session = newSession(2);
      assert.equal(touch(world.A, session), "observed");
      const row = sessionRow(session);
      assert.ok(
        ms(row.started_at) < ms(row.expires_at),
        "the observed session starts before it expires",
      );
      // Planted by the owner (triggers bypassed): an intent bound to the
      // session whose lease ends before the session's own expiry. DEV-001
      // pass 11 (test reliability): halfway between the session's start and
      // its expiry, so the lease always ends after it began (the expiry
      // check) and before the session's expiry, whatever the sub-second of
      // the whole-second session expiry; a fixed second before the expiry
      // could land before the start (seen once).
      sql(
        `set session_replication_role = replica;
         insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at) values ('${world.A.profile}', '${row.id}', '${row.started_at}', timestamptz '${row.started_at}' + (timestamptz '${row.expires_at}' - timestamptz '${row.started_at}') / 2);
         set session_replication_role = origin;`,
      );
      const lease = sql(
        `select expires_at from public.instant_availability_intents where application_session_id = '${row.id}';`,
      );
      await delay(3200);
      const renewed = { id: session.id, exp: nowSeconds() + 300 };
      assert.equal(touch(world.A, renewed), "observed");
      assert.equal(
        sql(
          `select expires_at from public.instant_availability_intents where application_session_id = '${row.id}';`,
        ),
        lease,
      );
      const status = as(
        "authenticated",
        world.A.auth,
        "select coalesce((select instant_on::text from public.attorney_instant_status()), 'none');",
        { session: renewed },
      );
      assert.ok(status === "false" || status === "none", status);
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
    await observationChecks();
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
