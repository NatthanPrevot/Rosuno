// DEV-001 disposable PostgreSQL proof: the staff member identity read
// (staff_member_identities) of the staff capability administration pages.
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-staff-identities-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54395). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users with an email column and an auth.uid() that reads
// request.jwt.claim.sub), the hosted platform's default privileges, and a
// no-op public.rls_auto_enable() are synthetic objects of this cluster only.
// Every migration is applied unmodified, in order, each in one transaction,
// to three databases: the main one (every migration; its environment is
// recorded as development), a base one that stops before this migration,
// and an inventory one migrated exactly through it, so the catalog the
// migration leaves can be compared with the catalog before it without any
// later migration's own objects. The migration is pinned by SHA-256.
//
// Preparation mode (before the migration is committed): set
// DEV_001_STAFF_IDENTITIES_REPOSITORY_ROOT to a directory whose
// supabase/migrations holds every committed migration plus the draft; the
// draft must then be the newest file, and its register row is not checked
// (the register is checked when the proof runs in the repository).
//
// Every account, email address, Staff Profile, Client Profile, Attorney
// Profile and capability grant is synthetic test data planted by the owner
// role in this disposable cluster, never a product value. Request sessions
// are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (aal2 unless a probe
// says otherwise); anonymous and service_role requests run without a subject.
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
const PORT = 54395;
const DB = "rosuno_dev001_staff_identities_proof";
const BASE_DB = "rosuno_dev001_staff_identities_proof_base";
const INVENTORY_DB = "rosuno_dev001_staff_identities_proof_inventory";
const PREPARATION = process.env.DEV_001_STAFF_IDENTITIES_REPOSITORY_ROOT;
const REPOSITORY_ROOT =
  PREPARATION ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261130010000_dev_001_site_appearance.sql";
const OWN_MIGRATION = "20261201010000_dev_001_staff_member_identities.sql";
const OWN_SHA256 =
  "eaa44b2df44df9f8024437325cc28c0a37de2be143ab31661d3d0b2bb07f9d9c";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const FUNCTION = "staff_member_identities(uuid[])";
const READ = (ids) =>
  `select coalesce(string_agg(user_id || '|' || coalesce(email, '-') || '|' || coalesce(display_name, '-'), E'\\n' order by user_id), '') from public.staff_member_identities(${ids}) ;`;

const report = {
  proof: "DEV-001 staff member identity read disposable local PostgreSQL proof",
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
const idArray = (ids) =>
  ids === null
    ? "null::uuid[]"
    : `array[${ids.map((id) => `${lit(id)}::uuid`).join(", ")}]::uuid[]`;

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
    path.join(os.tmpdir(), "rosuno-dev-001-staff-identities-db-proof-"),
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
    "the staff identities migration directly follows the site appearance migration",
  );
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION)),
  );
  if (PREPARATION) {
    assert.equal(own, files.length - 1, "the draft is the newest migration");
    report.migrations.registration =
      "not checked in preparation mode (DEV_001_STAFF_IDENTITIES_REPOSITORY_ROOT is set); the register row, the Program reference and every later migration are checked when the proof runs in the repository";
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
    assert.equal(row.sequence, 80);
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
    process.stderr.write(`[dev-001-staff-identities-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-staff-identities-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic accounts (test data only)
// ---------------------------------------------------------------------------

const world = {};

function newAccount(email, displayName = null, accountState = "active") {
  const auth = uid();
  const user = uid();
  sql(
    `insert into auth.users (id, email) values ('${auth}', ${lit(email)});
     insert into public.users (id, auth_user_id, display_name, account_state) values ('${user}', '${auth}', ${lit(displayName)}, '${accountState}');`,
  );
  return { auth, user, email, displayName };
}

// A staff member (Staff Profile in the given state) holding the given grants:
// { capability, jurisdiction, expires, revoked, scope } describe each grant.
function staffWith(email, grants, { staffState = "active", name = null } = {}) {
  const account = newAccount(email, name);
  sql(
    [
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', '${staffState}');`,
      ...grants.map(
        ({
          capability = "manage_staff_capabilities",
          jurisdiction = null,
          expires = null,
          revoked = null,
          scope = null,
        }) =>
          `insert into public.capability_grants (user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at, resource_scope) values ('${account.user}', '${capability}', '${world.grantor?.user ?? account.user}', ${lit(jurisdiction)}, now() - interval '2 days', ${expires ?? "null"}, ${revoked ?? "null"}, ${scope === null ? "null" : `${lit(scope)}::jsonb`});`,
      ),
    ].join("\n"),
  );
  return account;
}

const AAL1 = Object.freeze({ aal: "aal1" });

function seed() {
  world.grantor = staffWith("grantor@staff.invalid", [], {
    name: "Synthetic Grantor",
  });
  world.jurisdiction = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${world.jurisdiction}', 'SYN_DEV001_IDENTITIES', 'Synthetic identities', 'synthetic', 'unsupported');`,
  );
  // A: holder (global grant), no display name. B: a second holder with a
  // display name. C: a grant scoped to a jurisdiction. D: an expired grant.
  // E: a revoked grant. F: a holder whose Staff Profile is deactivated.
  // G: active staff without the grant. R: a resource-scoped grant.
  world.A = staffWith("holder-a@staff.invalid", [{}]);
  world.B = staffWith("holder-b@staff.invalid", [{}], {
    name: "Synthetic Holder B",
  });
  world.C = staffWith("scoped@staff.invalid", [
    { jurisdiction: world.jurisdiction },
  ]);
  world.D = staffWith("expired@staff.invalid", [
    { expires: "now() - interval '1 day'" },
  ]);
  world.E = staffWith("revoked@staff.invalid", [
    { revoked: "now() - interval '1 hour'" },
  ]);
  world.F = staffWith("deactivated@staff.invalid", [{}], {
    staffState: "deactivated",
    name: "Synthetic Deactivated",
  });
  world.G = staffWith("plain@staff.invalid", [
    { capability: "view_operations" },
  ]);
  world.R = staffWith("resource@staff.invalid", [
    { scope: JSON.stringify({ resource_type: "synthetic" }) },
  ]);
  // A client and an attorney (not staff).
  world.client = newAccount("client@member.invalid", "Synthetic Client");
  sql(
    `insert into public.client_profiles (id, user_id) values ('${uid()}', '${world.client.user}');`,
  );
  world.attorney = newAccount("attorney@member.invalid", "Synthetic Attorney");
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state) values ('${uid()}', '${world.attorney.user}', 'applicant');`,
  );
  // A User with no profile at all.
  world.bare = newAccount("bare@member.invalid", "Synthetic Bare");
  world.staff = [
    world.grantor,
    world.A,
    world.B,
    world.C,
    world.D,
    world.E,
    world.F,
    world.G,
    world.R,
  ];
}

const line = (account) =>
  `${account.user}|${account.email}|${account.displayName ?? "-"}`;
const expected = (accounts) => accounts.map(line).sort().join("\n");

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
    "MIG-1 the staff identities migration directly follows the site appearance migration, its bytes are the pinned bytes, it is registered as sequence 80 (depends on the site appearance migration, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside its function body it holds exactly the creation of the one function, its revocation, its grant to authenticated and its comment",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const { literal, statements } = statementsOf(
        fs.readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8"),
      );
      assert.deepEqual(statements, [
        "create function public.staff_member_identities(p_user_ids uuid[]) returns table ( user_id uuid, email text, display_name text ) language plpgsql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "revoke all on function public.staff_member_identities(uuid[]) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_member_identities(uuid[]) to authenticated",
        "comment on function public.staff_member_identities(uuid[]) is <comment>",
      ]);
      assert.match(literal, /^DEV-001 staff capability administration: /);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it by exactly the one function staff_member_identities(uuid[]); no relation, column, constraint, index, trigger, policy, type, view, sequence, policy type, capability code, table grant or default privilege is added or removed, and every existing function's definition, privileges and comment is unchanged",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name === "functions") {
          assert.equal(delta.removed.length, 0, `${name} removed`);
          assert.equal(delta.added.length, 1, `${name} added`);
          assert.ok(delta.added[0].startsWith(`${FUNCTION}:`), delta.added[0]);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
    },
  );
  await check(
    "MIG-3 the function has exactly its argument list and result, is stable, language plpgsql, security definer with the pinned search_path pg_catalog, pg_temp, carries a DEV-001 comment, and is executable by authenticated only (anon, service_role and public hold nothing); every relation in its body is schema-qualified",
    () => {
      const row = sql(
        `select pg_get_function_identity_arguments(p.oid) || '#' || pg_get_function_result(p.oid) || '#' || p.provolatile::text || '#' || l.lanname || '#' || p.prosecdef::text || '#' || array_to_string(p.proconfig, ';') || '#' || left(obj_description(p.oid, 'pg_proc'), 13) from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.${FUNCTION}'::regprocedure;`,
      );
      assert.equal(
        row,
        "p_user_ids uuid[]#TABLE(user_id uuid, email text, display_name text)#s#plpgsql#true#search_path=pg_catalog, pg_temp#DEV-001 staff",
      );
      // Every holder of EXECUTE other than the owner: authenticated alone
      // (no grant to public, anon or service_role).
      const executors = sql(
        `select string_agg(case when a.grantee = 0 then 'public' else a.grantee::regrole::text end, ',' order by 1) from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${FUNCTION}'::regprocedure and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner;`,
      );
      assert.equal(executors, "authenticated");
      const definition = sql(
        `select pg_get_functiondef('public.${FUNCTION}'::regprocedure);`,
      );
      for (const relation of definition.matchAll(
        /\b(?:from|join)\s+([a-z_."]+)/gi,
      )) {
        assert.match(relation[1], /^(?:public|auth)\./, relation[1]);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// AUTH and DATA: who is answered, and what
// ---------------------------------------------------------------------------

async function behaviourChecks() {
  const everyone = [
    ...world.staff,
    world.client,
    world.attorney,
    world.bare,
  ].map((account) => account.user);
  await check(
    "AUTH-1 a holder of a global manage_staff_capabilities grant at aal2 is answered; the same holder at aal1 or without claims, a jurisdiction-scoped, expired, revoked or resource-scoped grant, a holder whose Staff Profile is deactivated, active staff without the grant, a client, an attorney and a User without a profile get the empty result; anon and service_role may not execute it",
    () => {
      const ids = idArray(everyone);
      assert.notEqual(as("authenticated", world.A.auth, READ(ids)), "");
      assert.notEqual(as("authenticated", world.B.auth, READ(ids)), "");
      for (const [account, options] of [
        [world.A, AAL1],
        [world.A, { aal: null }],
        [world.C, {}],
        [world.D, {}],
        [world.E, {}],
        [world.R, {}],
        [world.F, {}],
        [world.G, {}],
        [world.client, {}],
        [world.attorney, {}],
        [world.bare, {}],
      ]) {
        assert.equal(
          as("authenticated", account.auth, READ(ids), options),
          "",
          `${account.email} ${JSON.stringify(options)}`,
        );
      }
      assert.equal(as("anon", null, READ(ids)), "ERROR 42501");
      assert.equal(as("service_role", null, READ(ids)), "ERROR 42501");
      assert.equal(
        as("authenticated", null, READ(ids), { aal: null }),
        "",
        "no subject",
      );
    },
  );
  await check(
    "DATA-1 for a holder the read answers exactly the staff members among the given Users (active or deactivated Staff Profiles), each with the Auth user's email address and the recorded display name as recorded (none answered as null), ordered by User id and once each; a client's, an attorney's or a profile-less User's identifier answers nothing",
    () => {
      const ids = idArray([
        ...everyone,
        world.A.user,
        world.client.user,
        uid(),
      ]);
      const answered = as("authenticated", world.A.auth, READ(ids));
      assert.equal(answered, expected(world.staff));
      for (const outsider of [world.client, world.attorney, world.bare]) {
        assert.equal(
          as("authenticated", world.A.auth, READ(idArray([outsider.user]))),
          "",
          outsider.email,
        );
        assert.ok(!answered.includes(outsider.email), outsider.email);
      }
      assert.equal(
        as("authenticated", world.A.auth, READ(idArray([world.F.user]))),
        line(world.F),
      );
      return { answered: answered.split("\n").length };
    },
  );
  await check(
    "DATA-2 a null array, an empty array and more than 100 identifiers answer nothing instead of an error; exactly 100 identifiers are answered; the read writes nothing (the audit trail and every relation it reads are unchanged)",
    () => {
      const before = sql(
        "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.users) || '|' || (select count(*) from public.staff_profiles) || '|' || (select count(*) from public.capability_grants);",
      );
      assert.equal(as("authenticated", world.A.auth, READ(idArray(null))), "");
      assert.equal(
        as("authenticated", world.A.auth, READ("array[]::uuid[]")),
        "",
      );
      const filler = (n) => Array.from({ length: n }, () => uid());
      assert.equal(
        as(
          "authenticated",
          world.A.auth,
          READ(idArray([world.B.user, ...filler(100)])),
        ),
        "",
      );
      assert.equal(
        as(
          "authenticated",
          world.A.auth,
          READ(idArray([world.B.user, ...filler(99)])),
        ),
        line(world.B),
      );
      const after = sql(
        "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.users) || '|' || (select count(*) from public.staff_profiles) || '|' || (select count(*) from public.capability_grants);",
      );
      assert.equal(after, before);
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
