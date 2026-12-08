// DEV-001 disposable PostgreSQL proof: release 6, pass 18e (the security
// review of the release-6 migrations, findings M1 and L1; within
// DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS and DEC-20261201-MFA-ACTIVATION):
// migration 20261218010000_dev_001_recovery_freshness (an authenticator
// recovery check supports a reset only when performed and recorded within the
// last 24 hours and recorded after the attorney's latest earlier reset; the
// enrolment marker is backfilled for every account holding a verified factor
// or ever authenticated with an authenticator code). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-pass18e-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54438). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users, an auth.uid() that reads request.jwt.claim.sub, and
// auth.mfa_factors, auth.sessions and auth.mfa_amr_claims shaped as the
// identity provider's own), the hosted platform's default privileges, and a
// no-op public.rls_auto_enable() are synthetic objects of this cluster only.
// Every migration is applied unmodified, in order, each in one transaction.
// The migration is pinned by SHA-256.
//
// Every account, profile, factor, session, claim and check is synthetic test
// data created by the owner role in this disposable cluster. A stale check
// (recorded long ago) is planted by the owner directly, since no function can
// record one; nothing else is planted. Request sessions are modelled as
// PostgREST sets them from a verified JWT.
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
const PORT = 54438;
const DB = "rosuno_dev001_release6_18e_proof";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261217040000_dev_001_attorney_consultation_payment.sql";
const FRESHNESS = "20261218010000_dev_001_recovery_freshness.sql";
const OWN_MIGRATIONS = Object.freeze([FRESHNESS]);
const OWN_SHA256 = Object.freeze({
  [FRESHNESS]:
    "51593ac390db71c625d6c12ab356768c2b3d3be4a5c658c10e9aa00035ad328b",
});
const OWN_SEQUENCES = Object.freeze({
  [FRESHNESS]: 120,
});
const OWN_DECISIONS = Object.freeze({
  [FRESHNESS]: [
    "DEC-20261201-MFA-ACTIVATION",
    "DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS",
  ],
});
// DEV-001 (release 6 pass 18g): the first migration applied only after this
// proof's own checks (applyLater). Owner decisions #54 and #55
// (20261219010000) replace the single-method recording and the reset these
// checks exercise, and #57 (20261219020000) makes the public reads volatile.
const CHANNELS = "20261219010000_dev_001_recovery_channels.sql";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const report = {
  proof:
    "DEV-001 release 6 pass 18e authenticator recovery check freshness and enrolment marker backfill, disposable local PostgreSQL proof",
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

// The session lines of one request: a role, a JWT subject and the JWT claims
// (with the token's issue time when given; a string iat models a malformed
// claim).
function sessionLines(role, sub, { aal = "aal1", iat } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    const claims = { sub, role, aal, ...(iat === undefined ? {} : { iat }) };
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
      `select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) is not null;`,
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
create table auth.mfa_amr_claims (
  id uuid primary key,
  session_id uuid not null references auth.sessions (id) on delete cascade,
  authentication_method text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, authentication_method)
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-18e-db-proof-"),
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

// The migration's order and registration.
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
  const last = files.indexOf(FRESHNESS);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(last + 1), [], FRESHNESS);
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
    process.stderr.write(`[dev-001-release6-18e-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-release6-18e-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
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

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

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
  const first = files.indexOf(FRESHNESS);
  for (const file of files.slice(0, first)) {
    applyFile(file);
  }
  sql("select public.record_deployment_environment('development', null);");
  world.recordBefore = sql(
    "select md5(pg_get_functiondef('public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)'::regprocedure));",
  );
  world.resetBefore = sql(
    "select md5(pg_get_functiondef('public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)'::regprocedure));",
  );
  // The accounts the backfill reads (before the migration applies).
  world.amr = newAccount({ enrolled: false });
  const amrSession = uid();
  sql(
    `insert into auth.sessions (id, user_id, aal) values ('${amrSession}', '${world.amr.auth}', 'aal2');
     insert into auth.mfa_amr_claims (id, session_id, authentication_method) values ('${uid()}', '${amrSession}', 'password'), ('${uid()}', '${amrSession}', 'totp');`,
  );
  world.verified = newAccount({ enrolled: false });
  factor(world.verified, "verified");
  world.passwordOnly = newAccount({ enrolled: false });
  const passwordSession = uid();
  sql(
    `insert into auth.sessions (id, user_id, aal) values ('${passwordSession}', '${world.passwordOnly.auth}', 'aal1');
     insert into auth.mfa_amr_claims (id, session_id, authentication_method) values ('${uid()}', '${passwordSession}', 'password');`,
  );
  world.unverified = newAccount({ enrolled: false });
  factor(world.unverified, "unverified");
  world.marked = newAccount({ enrolled: true });
  world.markedAt = sql(
    `select mfa_enrolled_at from public.users where id = '${world.marked.user}';`,
  );
  const relations = () =>
    sql(
      "select string_agg(c.relname, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'auth') and c.relkind in ('r', 'v', 'm', 'p');",
    );
  const routines = () =>
    sql(
      "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'auth');",
    );
  const triggers = () =>
    sql("select count(*) from pg_trigger where not tgisinternal;");
  world.relationsBefore = relations();
  world.routinesBefore = routines();
  world.triggersBefore = triggers();
  world.policiesBefore = sql("select count(*) from pg_policies;");
  report.migrations.notices = {};
  for (const file of OWN_MIGRATIONS) {
    report.migrations.notices[file] = applyFile(file);
  }
  world.relationsAfter = relations();
  world.routinesAfter = routines();
  world.triggersAfter = triggers();
  world.policiesAfter = sql("select count(*) from pg_policies;");
  // DEV-001 (release 6 pass 18g): the later migrations before 20261219010000
  // here; that one and every later one in applyLater.
  assert.ok(files.indexOf(CHANNELS) > first);
  for (const file of files.slice(first + 1, files.indexOf(CHANNELS))) {
    applyFile(file);
  }
  world.files = files;
}

// DEV-001 (release 6 pass 18g): every migration from 20261219010000 on,
// applied after this proof's own checks.
function applyLater() {
  for (const file of world.files.slice(world.files.indexOf(CHANNELS))) {
    applyFile(file);
  }
  report.migrations.applied = world.files.length;
}

async function laterChecks() {
  await check(
    "LATER-1 (DEV-001 release 6 pass 18g) every later registered migration, from 20261219010000 on, applies unmodified after this proof's own checks; the two-channel recovery it introduces is proven by the pass 18g proof",
    () => {
      assert.equal(
        sql(
          "select count(*) from pg_proc where proname in ('staff_record_authenticator_phone_check', 'public_read_admit') and pronamespace = 'public'::regnamespace;",
        ),
        "2",
      );
    },
  );
}

const markerOf = (account) =>
  sql(
    `select coalesce(mfa_enrolled_at::text, 'null') from public.users where id = '${account.user}';`,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the migration follows 20261217040000, is registered with its sequence, dependency, decisions and the Program references, is byte-pinned by SHA-256 and applies unmodified on the full chain; it replaces exactly the two recovery functions and adds no relation, routine, trigger or policy (none on an auth relation)",
    () => {
      assert.equal(
        report.migrations.sha256[FRESHNESS],
        OWN_SHA256[FRESHNESS],
        `${FRESHNESS} SHA-256`,
      );
      assert.notEqual(
        sql(
          "select md5(pg_get_functiondef('public.staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)'::regprocedure));",
        ),
        world.recordBefore,
      );
      assert.notEqual(
        sql(
          "select md5(pg_get_functiondef('public.staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)'::regprocedure));",
        ),
        world.resetBefore,
      );
      assert.equal(world.relationsAfter, world.relationsBefore);
      assert.equal(world.routinesAfter, world.routinesBefore);
      assert.equal(world.triggersAfter, world.triggersBefore);
      assert.equal(world.policiesAfter, world.policiesBefore);
      assert.equal(
        sql(
          "select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'auth' and not t.tgisinternal;",
        ),
        "0",
      );
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the two replaced functions keep their shape: security definer, volatile, search_path pg_catalog, pg_temp with the 3s lock timeout, executable by authenticated only (never public, anon or service_role), and each names the 24-hour freshness constant",
    () => {
      for (const signature of [
        "staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)",
        "staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)",
      ]) {
        const shape = JSON.parse(
          sql(
            `select json_build_object('definer', p.prosecdef, 'volatility', p.provolatile, 'config', p.proconfig, 'authenticated', has_function_privilege('authenticated', p.oid, 'execute'), 'anon', has_function_privilege('anon', p.oid, 'execute'), 'service_role', has_function_privilege('service_role', p.oid, 'execute'), 'public', exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0), 'body', p.prosrc)::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
          ),
        );
        assert.equal(shape.definer, true, signature);
        assert.equal(shape.volatility, "v", signature);
        assert.deepEqual(
          shape.config,
          ["search_path=pg_catalog, pg_temp", "lock_timeout=3s"],
          signature,
        );
        assert.equal(shape.authenticated, true, signature);
        assert.equal(shape.anon, false, signature);
        assert.equal(shape.service_role, false, signature);
        assert.equal(shape.public, false, signature);
        assert.ok(
          shape.body.includes(
            "AUTHENTICATOR_RECOVERY_CHECK_FRESHNESS (engineering default)",
          ),
          signature,
        );
        assert.ok(
          shape.body.includes(
            "c_freshness constant interval := interval '24 hours';",
          ),
          signature,
        );
      }
    },
  );
}

async function backfillChecks() {
  await check(
    "BF-1 the backfill records the enrolment marker for an account that once authenticated with an authenticator code (a totp amr claim) and holds no factor now, and for an account holding a verified factor",
    () => {
      assert.notEqual(markerOf(world.amr), "null");
      assert.notEqual(markerOf(world.verified), "null");
      assert.equal(
        sql(
          `select count(*) from auth.mfa_factors where user_id = '${world.amr.auth}';`,
        ),
        "0",
      );
    },
  );
  await check(
    "BF-2 it records nothing for a password-only account or an account with only an unverified factor, and leaves an already recorded marker unchanged",
    () => {
      assert.equal(markerOf(world.passwordOnly), "null");
      assert.equal(markerOf(world.unverified), "null");
      assert.equal(markerOf(world.marked), world.markedAt);
    },
  );
  await check(
    "BF-3 the marker's guard still refuses any other writer: setting it without the recording flag fails",
    () => {
      assert.equal(
        refused(
          `update public.users set mfa_enrolled_at = now() where id = '${world.passwordOnly.user}';`,
        ),
        "42501",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------

const PHONE = "bar_record_phone_callback";
const EMAIL = "bar_record_email_confirmation";

// One identity check recorded by a staff member, performed `performed` ago
// (an SQL interval expression): [outcome, check id].
const recordCheck = (
  staff,
  attorneyProfileId,
  kind,
  performed = "now() - interval '10 minutes'",
  outcome = "succeeded",
) =>
  as(
    "authenticated",
    staff.auth,
    `select outcome || '|' || coalesce(check_id::text, '') from public.staff_record_authenticator_recovery_check(${lit(attorneyProfileId)}, ${lit(kind)}, 'Synthetic state bar record reference (placeholder)', ${lit(kind === EMAIL ? "synthetic-attorney@example.invalid" : "+1 555 0100 (synthetic)")}, ${performed}, ${lit(outcome)}, 'Synthetic notes: the attorney confirmed the request.');`,
    { aal: "aal2" },
  ).split("|");

const resetChecked = (staff, attorneyProfileId, phone, email) =>
  as(
    "authenticated",
    staff.auth,
    `select outcome from public.staff_reset_attorney_authenticator_checked(${lit(attorneyProfileId)}, ${lit(phone)}, ${lit(email)}, 'Synthetic policy reference (placeholder)', 'Synthetic reason: authenticator device lost.');`,
    { aal: "aal2" },
  );

// A check recorded long ago, planted by the owner (no function records one).
function plantedCheck(lawyer, kind, recordedAgo, performedAgo = recordedAgo) {
  const id = uid();
  sql(
    `insert into public.authenticator_recovery_checks (id, attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at, outcome, notes, created_at)
     values ('${id}', '${lawyer.profile}', '${lawyer.user}', '${world.resetter.user}', '${kind}', 'Synthetic state bar record reference (placeholder)', 'synthetic contact', now() - interval '${performedAgo}', 'succeeded', 'Synthetic notes.', now() - interval '${recordedAgo}');`,
  );
  return id;
}

const counts = (lawyer) =>
  sql(
    `select (select count(*) from public.authenticator_recovery_checks where attorney_user_id = '${lawyer.user}') || '|' || (select count(*) from public.authenticator_resets where attorney_user_id = '${lawyer.user}') || '|' || (select count(*) from auth.mfa_factors where user_id = '${lawyer.auth}') || '|' || (select count(*) from public.audit_events where resource_id = '${lawyer.profile}');`,
  );

async function freshnessChecks() {
  world.resetter = staffMember(["reset_attorney_authenticator"]);
  world.A = attorney("Synthetic Backdated Attorney");
  world.B = attorney("Synthetic Stale Attorney");
  world.C = attorney("Synthetic Repeat Attorney");
  world.D = attorney("Synthetic Fresh Attorney");
  for (const lawyer of [world.A, world.B, world.C, world.D]) {
    factor(lawyer);
  }
  await check(
    "FR-1 a backdated check is refused: performed more than 24 hours ago (25 hours, or the reviewer's 2024-01-01) answers check_too_old and records nothing; performed in the future stays invalid; 23 hours ago is recorded",
    () => {
      const before = counts(world.A);
      assert.deepEqual(
        recordCheck(
          world.resetter,
          world.A.profile,
          PHONE,
          "now() - interval '25 hours'",
        ),
        ["check_too_old", ""],
      );
      assert.deepEqual(
        recordCheck(
          world.resetter,
          world.A.profile,
          EMAIL,
          "'2024-01-01T00:00:00Z'::timestamptz",
        ),
        ["check_too_old", ""],
      );
      assert.deepEqual(
        recordCheck(
          world.resetter,
          world.A.profile,
          PHONE,
          "now() + interval '1 hour'",
        ),
        ["invalid", ""],
      );
      assert.equal(counts(world.A), before);
      const [outcome] = recordCheck(
        world.resetter,
        world.A.profile,
        PHONE,
        "now() - interval '23 hours'",
      );
      assert.equal(outcome, "created");
    },
  );
  await check(
    "FR-2 an old check is refused only once the caller is admitted: an aal1 staff session or a staff member without the capability answers denied for a backdated check, never check_too_old",
    () => {
      const other = staffMember(["manage_client_accounts"]);
      assert.equal(
        as(
          "authenticated",
          other.auth,
          `select outcome from public.staff_record_authenticator_recovery_check(${lit(world.A.profile)}, ${lit(PHONE)}, 'Synthetic source', 'synthetic contact', now() - interval '3 days', 'succeeded', 'Synthetic notes.');`,
          { aal: "aal2" },
        ),
        "denied",
      );
      assert.equal(
        as(
          "authenticated",
          world.resetter.auth,
          `select outcome from public.staff_record_authenticator_recovery_check(${lit(world.A.profile)}, ${lit(PHONE)}, 'Synthetic source', 'synthetic contact', now() - interval '3 days', 'succeeded', 'Synthetic notes.');`,
          { aal: "aal1" },
        ),
        "denied",
      );
    },
  );
  await check(
    "FR-3 a stale check is refused at reset: a pair whose phone check was recorded (or performed) more than 24 hours ago answers check_stale, and nothing is removed, recorded or audited",
    () => {
      const oldRecorded = plantedCheck(world.B, PHONE, "30 hours", "30 hours");
      const [emailOutcome, email] = recordCheck(
        world.resetter,
        world.B.profile,
        EMAIL,
      );
      assert.equal(emailOutcome, "created");
      const before = counts(world.B);
      assert.equal(
        resetChecked(world.resetter, world.B.profile, oldRecorded, email),
        "check_stale",
      );
      // Recorded within the window but performed earlier than it.
      const oldPerformed = plantedCheck(world.B, PHONE, "1 hour", "26 hours");
      assert.equal(
        resetChecked(world.resetter, world.B.profile, oldPerformed, email),
        "check_stale",
      );
      // A stale email check with a fresh phone check.
      const [phoneOutcome, phone] = recordCheck(
        world.resetter,
        world.B.profile,
        PHONE,
      );
      assert.equal(phoneOutcome, "created");
      const oldEmail = plantedCheck(world.B, EMAIL, "25 hours", "25 hours");
      assert.equal(
        resetChecked(world.resetter, world.B.profile, phone, oldEmail),
        "check_stale",
      );
      // Counts after the refusals: only the checks recorded here were added.
      assert.equal(counts(world.B).split("|")[1], before.split("|")[1]);
      assert.equal(counts(world.B).split("|")[2], "1");
      // The fresh pair resets.
      assert.equal(
        resetChecked(world.resetter, world.B.profile, phone, email),
        "created",
      );
    },
  );
  await check(
    "FR-4 a check recorded before the attorney's latest previous reset is refused: an unused succeeded check left from before a reset, paired with a new check after it, answers check_stale",
    () => {
      const [, leftover] = recordCheck(world.resetter, world.C.profile, PHONE);
      const [, phone] = recordCheck(world.resetter, world.C.profile, PHONE);
      const [, email] = recordCheck(world.resetter, world.C.profile, EMAIL);
      assert.equal(
        resetChecked(world.resetter, world.C.profile, phone, email),
        "created",
      );
      factor(world.C);
      const [outcome, newEmail] = recordCheck(
        world.resetter,
        world.C.profile,
        EMAIL,
      );
      assert.equal(outcome, "created");
      const before = counts(world.C);
      assert.equal(
        resetChecked(world.resetter, world.C.profile, leftover, newEmail),
        "check_stale",
      );
      assert.equal(counts(world.C), before);
      // Both checks fresh and recorded after the reset: accepted.
      const [, newPhone] = recordCheck(world.resetter, world.C.profile, PHONE);
      assert.equal(
        resetChecked(world.resetter, world.C.profile, newPhone, newEmail),
        "created",
      );
    },
  );
  await check(
    "FR-5 a fresh pair is accepted and the earlier rules still come first: both checks recorded now reset the authenticator (factors removed, one reset, one audit event); a used check answers check_already_used and a missing kind checks_required",
    () => {
      const [, phone] = recordCheck(world.resetter, world.D.profile, PHONE);
      const [, email] = recordCheck(world.resetter, world.D.profile, EMAIL);
      assert.equal(
        resetChecked(world.resetter, world.D.profile, phone, email),
        "created",
      );
      assert.equal(
        sql(
          `select count(*) from auth.mfa_factors where user_id = '${world.D.auth}';`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select count(*) from public.audit_events where action_code = 'attorney.authenticator_reset' and resource_id = '${world.D.profile}';`,
        ),
        "1",
      );
      factor(world.D);
      assert.equal(
        resetChecked(world.resetter, world.D.profile, phone, email),
        "check_already_used",
      );
      assert.equal(
        resetChecked(world.resetter, world.D.profile, email, phone),
        "checks_required",
      );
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
    await migrationChecks();
    await backfillChecks();
    await freshnessChecks();
    // DEV-001 (release 6 pass 18g): the later migrations, then their check.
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
