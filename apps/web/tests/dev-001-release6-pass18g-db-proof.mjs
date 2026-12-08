// DEV-001 disposable PostgreSQL proof: release 6, pass 18g (owner decisions
// #54, #55 and #57, DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS):
// migrations 20261219010000_dev_001_recovery_channels (one administrator
// completes an authenticator recovery with a staff phone call-back and an
// automated single-use email code stored only as a hash; the reset creates a
// 72-hour single-use replacement grant, and after a reset a session counts as
// second-factor only when verified with the factor approved through that
// grant) and 20261219020000_dev_001_public_read_rate_limits (the anonymous
// public reads are counted per source in one-minute windows and refused over
// the limit with SQLSTATE PT429). DEV-001 release 6 pass 18h: both
// migrations corrected before any application (the counters never serialize
// one source's concurrent requests and are pruned off the request path
// without waiting; the direct caller is cf-connecting-ip only, an IPv6
// address by its /64, with a shared high-limit fallback; the website server
// without a visitor value is counted in its own bucket; the account email
// needs a confirmation older than 30 days and a settled email identity; a
// factor added after a redeemed replacement counts; the email code check
// locks the account before the challenge). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-pass18g-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54439). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users with the identity provider's email and phone columns,
// auth.identities with its email identity, an auth.uid() that reads
// request.jwt.claim.sub, and auth.mfa_factors,
// auth.sessions (with the provider's factor_id) and auth.mfa_amr_claims shaped
// as the identity provider's own), the hosted platform's default privileges,
// and a no-op public.rls_auto_enable() are synthetic objects of this cluster
// only. Every migration is applied unmodified, in order, each in one
// transaction. The two migrations are pinned by SHA-256.
//
// Every account, profile, factor, session, code, token and rate-limit counter
// is synthetic test data created in this disposable cluster. Where the
// passing of time is under proof (an expired code or link, an old counter
// window), the owner moves the row's times with triggers bypassed; nothing
// else is planted. Factors and sessions the identity provider would create
// (an authenticator set up and verified) are inserted by the owner as the
// provider would. Request sessions are modelled as PostgREST sets them from a
// verified JWT (role, subject, claims with aal, iat and session_id) and its
// request headers.
//
// The JSON report goes to stdout; exit 0 means PASS, 1 FAIL, 2 cleanup
// failure.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
const PORT = 54439;
const DB = "rosuno_dev001_release6_18g_proof";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261218010000_dev_001_recovery_freshness.sql";
const CHANNELS = "20261219010000_dev_001_recovery_channels.sql";
const LIMITS = "20261219020000_dev_001_public_read_rate_limits.sql";
const OWN_MIGRATIONS = Object.freeze([CHANNELS, LIMITS]);
const OWN_SHA256 = Object.freeze({
  [CHANNELS]:
    "631ca238032f37081d3cf24a4e2fe9023b389d04071cec23d077e683d725186a",
  [LIMITS]: "2e31966fe2e63374c2911df4a0cebd13c717312d7c76d1ab0cceb902a3197864",
});
const OWN_SEQUENCES = Object.freeze({
  [CHANNELS]: 121,
  [LIMITS]: 122,
});
const DECISION = "DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS";
const OWN_DECISIONS = Object.freeze({
  [CHANNELS]: [
    "DEC-20261201-MFA-ACTIVATION",
    "DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS",
    DECISION,
  ],
  [LIMITS]: [DECISION],
});
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

// The anonymous public reads the rate-limit migration wraps (owner decision
// #57): every one counts the request first.
const PUBLIC_READS = Object.freeze([
  "public_discovery_filters",
  "public_attorney_directory",
  "public_attorney_directory_filtered",
  "public_discovery_offer_options",
  "public_directory_card_details",
  "public_directory_card_ratings",
  "public_attorney_booking_starts",
  "public_attorney_profile",
  "public_attorney_offers",
  "public_attorney_reviews",
  "public_attorney_practice_areas",
  "public_practice_area_presentations",
  "public_attorney_photo_digests",
  "attorney_profile_photo_content",
  "public_site_appearance",
  "public_site_appearance_asset",
]);

const report = {
  proof:
    "DEV-001 release 6 pass 18g authenticator recovery channels, replacement grant and public read rate limits, disposable local PostgreSQL proof",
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
    timeout: 300000,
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
// (aal, the token's issue time iat and its session_id when given), and the
// request headers PostgREST forwards when given.
function sessionLines(
  role,
  sub,
  { aal = "aal1", iat, session, claims, headers } = {},
) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    const all = {
      sub,
      role,
      aal,
      ...(iat === undefined ? {} : { iat }),
      ...(session === undefined ? {} : { session_id: session }),
    };
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
      `select set_config('request.jwt.claims', ${lit(JSON.stringify(all))}, true) is not null;`,
    );
  } else if (claims !== undefined) {
    lines.push(
      `select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) is not null;`,
    );
  }
  if (headers !== undefined) {
    lines.push(
      `select set_config('request.headers', ${lit(JSON.stringify(headers))}, true) is not null;`,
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

// The full result of one request: status, stdout and stderr.
function requestAs(role, sub, statement, options = {}) {
  return psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      "commit;",
      "",
    ].join("\n"),
  );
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
create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz,
  email_change text default '',
  email_change_sent_at timestamptz,
  phone text,
  phone_confirmed_at timestamptz,
  phone_change text default '',
  phone_change_sent_at timestamptz
);
create table auth.identities (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (provider_id, provider)
);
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
  factor_id uuid,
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-18g-db-proof-"),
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

// The psql sessions held open by the concurrency checks (ended at teardown
// if a check failed before ending them).
const openSessions = new Set();

function teardown() {
  if (state === null) {
    return true;
  }
  for (const child of openSessions) {
    child.stdin.destroy();
    child.kill("SIGKILL");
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

// The migrations' order and registration.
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
  const last = files.indexOf(LIMITS);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(last + 1), [], LIMITS);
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
    process.stderr.write(`[dev-001-release6-18g-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-release6-18g-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic people and records (test data only)
// ---------------------------------------------------------------------------

const world = {};
let accounts = 0;

// An account; its email is confirmed 40 days ago unless told otherwise, with
// the identity provider's email identity for it (created and last updated
// `identityAgo` ago; none when null), and a phone number is on it only when
// given (confirmed `phoneAgo` ago).
function newAccount({
  enrolled = true,
  emailAgo = "40 days",
  identityAgo = "40 days",
  phone = null,
  phoneAgo = "40 days",
} = {}) {
  const auth = uid();
  const user = uid();
  accounts += 1;
  const email = `synthetic-${accounts}@example.invalid`;
  sql(
    `insert into auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at)
       values ('${auth}', ${lit(email)}, ${emailAgo === null ? "null" : `now() - interval '${emailAgo}'`}, ${lit(phone)}, ${phone === null ? "null" : `now() - interval '${phoneAgo}'`});
     ${identityAgo === null ? "" : `insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at) values ('${auth}', '${auth}', ${lit(JSON.stringify({ sub: auth, email }))}, 'email', now() - interval '${identityAgo}', now() - interval '${identityAgo}');`}
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     ${enrolled ? ENROLLED(user) : ""}`,
  );
  return { auth, user, email };
}

function staffMember(capabilities) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  for (const capability of capabilities) {
    sql(
      `insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${account.user}', ${lit(capability)}, '${account.user}', null, now() - interval '1 day', null, null);`,
    );
  }
  return account;
}

function attorney(name, options = {}) {
  const account = newAccount(options);
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 6);`,
  );
  return { ...account, profile, name };
}

// A factor the identity provider holds for the account.
function factor(account, status = "verified") {
  const id = uid();
  sql(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status) values ('${id}', '${account.auth}', 'synthetic', 'totp', '${status}');`,
  );
  return id;
}

// A session the identity provider holds: its assurance and, at aal2, the
// factor that verified it.
function authSession(account, aal = "aal2", factorId = null) {
  const id = uid();
  sql(
    `insert into auth.sessions (id, user_id, aal, factor_id) values ('${id}', '${account.auth}', '${aal}', ${lit(factorId)});`,
  );
  return id;
}

const factorCount = (account) =>
  sql(
    `select count(*) from auth.mfa_factors where user_id = '${account.auth}';`,
  );

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

const relations = () =>
  sql(
    "select string_agg(c.relname, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'auth') and c.relkind in ('r', 'v', 'm', 'p');",
  ).split(",");

const policies = () => sql("select count(*) from pg_policies;");

// The wrapped reads' shape: signature, volatility, security, settings and
// privileges.
const readShapes = () =>
  JSON.parse(
    sql(
      `select json_object_agg(p.oid::regprocedure::text, json_build_object('volatility', p.provolatile, 'definer', p.prosecdef, 'config', p.proconfig, 'acl', p.proacl::text, 'owner', p.proowner::regrole::text, 'result', pg_get_function_result(p.oid)))::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in (${PUBLIC_READS.map(lit).join(", ")});`,
    ),
  );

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
  const first = files.indexOf(CHANNELS);
  for (const file of files.slice(0, first)) {
    applyFile(file);
  }
  sql("select public.record_deployment_environment('development', null);");
  world.relationsBefore = relations();
  world.policiesBefore = policies();
  report.migrations.notices = {};
  report.migrations.notices[CHANNELS] = applyFile(CHANNELS);
  world.relationsChannels = relations();
  world.readsBefore = readShapes();
  report.migrations.notices[LIMITS] = applyFile(LIMITS);
  world.relationsLimits = relations();
  world.readsAfter = readShapes();
  world.policiesAfter = policies();
  for (const file of files.slice(files.indexOf(LIMITS) + 1)) {
    applyFile(file);
  }
  report.migrations.applied = files.length;
}

const added = (after, before) => after.filter((r) => !before.includes(r));

const routineShape = (signature) =>
  JSON.parse(
    sql(
      `select json_build_object('definer', p.prosecdef, 'volatility', p.provolatile, 'config', p.proconfig, 'authenticated', has_function_privilege('authenticated', p.oid, 'execute'), 'anon', has_function_privilege('anon', p.oid, 'execute'), 'service_role', has_function_privilege('service_role', p.oid, 'execute'), 'public', exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
    ),
  );

const tablePrivileges = (table) =>
  sql(
    `select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name = '${table}' and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role');`,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the two migrations follow 20261218010000 in order, are registered with their sequences (121, 122), dependencies, decisions and the Program references in a valid lifecycle, are byte-pinned by SHA-256 and apply unmodified on the full chain without notices; the first adds exactly the email-code and replacement-grant tables, the second exactly the rate-limit counter and site-key tables, and neither adds a row policy",
    () => {
      assert.deepEqual(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices[CHANNELS], []);
      assert.deepEqual(report.migrations.notices[LIMITS], []);
      assert.deepEqual(
        added(world.relationsChannels, world.relationsBefore).sort(),
        ["authenticator_email_challenges", "authenticator_replacement_grants"],
      );
      assert.deepEqual(
        added(world.relationsLimits, world.relationsChannels).sort(),
        ["public_read_rate_windows", "public_read_site_keys"],
      );
      assert.equal(world.policiesAfter, world.policiesBefore);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the four new tables have row security on and no privilege for public, anon, authenticated or service_role; the counters are unlogged and hold only a bucket digest, a window, a backend shard and a count; the email-code and grant tables carry their row guard and truncate guard (a truncate of the grants is refused with 55000)",
    () => {
      for (const table of [
        "authenticator_email_challenges",
        "authenticator_replacement_grants",
        "public_read_rate_windows",
        "public_read_site_keys",
      ]) {
        assert.equal(
          sql(
            `select relrowsecurity from pg_class where oid = 'public.${table}'::regclass;`,
          ),
          "t",
          table,
        );
        assert.equal(tablePrivileges(table), "0", table);
      }
      assert.equal(
        sql(
          "select relpersistence from pg_class where oid = 'public.public_read_rate_windows'::regclass;",
        ),
        "u",
      );
      assert.equal(
        sql(
          "select string_agg(attname, ',' order by attnum) from pg_attribute where attrelid = 'public.public_read_rate_windows'::regclass and attnum > 0 and not attisdropped;",
        ),
        "bucket,window_start,shard,hits",
      );
      for (const table of [
        "authenticator_email_challenges",
        "authenticator_replacement_grants",
      ]) {
        assert.equal(
          sql(
            `select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'public.${table}'::regclass and not tgisinternal;`,
          ),
          `${table}_guard,${table}_no_truncate`,
          table,
        );
      }
      assert.equal(
        refused("truncate public.authenticator_replacement_grants;"),
        "55000",
      );
    },
  );
  await check(
    "MIG-3 every new or replaced recovery function keeps the definer rules: fixed search_path, no actor argument, the 3s lock timeout on the writes; the staff functions and the attorney's link functions are executable by authenticated only, the two arming functions by service_role only, and the internal assurance and contact functions by no API role",
    () => {
      const expect = {
        "staff_record_authenticator_phone_check(uuid, text, text, text, timestamptz, text, text)":
          ["authenticated", true, "v", true],
        "staff_begin_authenticator_email_check(uuid, text, text, text)": [
          "authenticated",
          true,
          "v",
          true,
        ],
        "staff_verify_authenticator_email_code(uuid, text)": [
          "authenticated",
          true,
          "v",
          true,
        ],
        "staff_record_authenticator_recovery_check(uuid, text, text, text, timestamptz, text, text)":
          ["authenticated", true, "v", true],
        "staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)":
          ["authenticated", true, "v", true],
        "authenticator_email_challenge_arm(uuid, text)": [
          "service_role",
          true,
          "v",
          true,
        ],
        "authenticator_replacement_grant_arm(uuid, text)": [
          "service_role",
          true,
          "v",
          true,
        ],
        "account_replacement_enrolment_status(text)": [
          "authenticated",
          true,
          "s",
          false,
        ],
        "account_replacement_enrolment_begin(text)": [
          "authenticated",
          true,
          "v",
          true,
        ],
        "account_redeem_replacement_enrolment(text)": [
          "authenticated",
          true,
          "v",
          true,
        ],
        "account_authenticator_replacement()": [
          "authenticated",
          true,
          "s",
          false,
        ],
        "account_session_reset_cutoff_met()": [
          "authenticated",
          true,
          "s",
          false,
        ],
        "current_session_aal2()": [null, false, "s", false],
        "session_meets_authenticator_recovery()": [null, false, "s", false],
        "account_recovery_contact(uuid, text)": [null, false, "s", false],
      };
      for (const [
        signature,
        [role, definer, volatility, lock],
      ] of Object.entries(expect)) {
        const shape = routineShape(signature);
        assert.equal(shape.definer, definer, signature);
        assert.equal(shape.volatility, volatility, signature);
        assert.ok(
          shape.config[0] === "search_path=pg_catalog, pg_temp" ||
            shape.config[0] === "search_path=pg_catalog",
          signature,
        );
        assert.equal(shape.config.includes("lock_timeout=3s"), lock, signature);
        for (const r of ["authenticated", "anon", "service_role"]) {
          assert.equal(shape[r], r === role, `${signature} ${r}`);
        }
        assert.equal(shape.public, false, signature);
      }
    },
  );
  await check(
    "MIG-4 the sixteen anonymous public reads are each counted first (perform public.public_read_admit('<name>')) and now volatile; signature, result, owner, security definer, search_path and privileges are unchanged; public_read_admit and public_read_rate_windows_prune are security invoker and executable by no API role; public_read_site_key is executable by service_role only and the site key is generated inside the database (64 hex characters)",
    () => {
      assert.deepEqual(
        Object.keys(world.readsAfter).sort(),
        Object.keys(world.readsBefore).sort(),
      );
      assert.equal(Object.keys(world.readsAfter).length, PUBLIC_READS.length);
      for (const [signature, before] of Object.entries(world.readsBefore)) {
        const after = world.readsAfter[signature];
        assert.equal(after.volatility, "v", signature);
        for (const key of ["definer", "config", "acl", "owner", "result"]) {
          assert.deepEqual(after[key], before[key], `${signature} ${key}`);
        }
        assert.equal(after.definer, true, signature);
        const name = signature.replace(/\(.*$/, "");
        const body = sql(
          `select prosrc from pg_proc where oid = 'public.${signature}'::regprocedure;`,
        );
        // The first statement: after "begin" (plpgsql), or first (sql).
        const lines = body
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
        const begin = lines.indexOf("begin");
        const first = lines[begin + 1];
        assert.ok(
          first ===
            `perform public.public_read_admit('${name}'); -- DEV-001 release 6 pass 18g` ||
            (begin === -1 &&
              first ===
                `select public.public_read_admit('${name}'); -- DEV-001 release 6 pass 18g`),
          `${signature}: ${first}`,
        );
        assert.equal(body.split("public_read_admit(").length, 2, signature);
      }
      const admit = routineShape("public_read_admit(text)");
      assert.equal(admit.definer, false);
      assert.equal(admit.volatility, "v");
      assert.equal(
        admit.authenticated || admit.anon || admit.service_role,
        false,
      );
      assert.equal(admit.public, false);
      // DEV-001 pass 18h: the pruning is internal as well.
      const prune = routineShape("public_read_rate_windows_prune()");
      assert.equal(prune.definer, false);
      assert.equal(prune.volatility, "v");
      assert.equal(
        prune.authenticated || prune.anon || prune.service_role || prune.public,
        false,
      );
      assert.equal(
        refusedAs(
          "anon",
          null,
          "select public.public_read_rate_windows_prune();",
        ),
        "42501",
      );
      const key = routineShape("public_read_site_key()");
      assert.equal(key.definer, true);
      assert.equal(key.service_role, true);
      assert.equal(key.authenticated || key.anon || key.public, false);
      assert.match(
        as("service_role", null, "select public.public_read_site_key();", {
          claims: { role: "service_role" },
        }),
        /^[0-9a-f]{64}$/,
      );
      assert.equal(
        refusedAs("anon", null, "select public.public_read_site_key();"),
        "42501",
      );
      return { reads: Object.keys(world.readsAfter).length };
    },
  );
}

// ---------------------------------------------------------------------------
// Recovery checks (owner decision #54)
// ---------------------------------------------------------------------------

const POLICY = "Synthetic policy reference (placeholder)";
const REASON = "Synthetic reason: authenticator device lost.";
const NOTES = "Synthetic notes: the attorney confirmed the request.";
const BAR_REF = "Synthetic state bar record reference (placeholder)";

const asStaff = (statement, staff = world.staff, aal = "aal2") =>
  as("authenticated", staff.auth, statement, { aal });

// A phone call-back recorded by the staff member: [outcome, check id].
const recordPhone = (
  lawyer,
  {
    source = "bar_record",
    reference = BAR_REF,
    phone = "+1 555 0100",
    performed = "now() - interval '10 minutes'",
    outcome = "succeeded",
    staff = world.staff,
    aal = "aal2",
  } = {},
) =>
  asStaff(
    `select outcome || '|' || coalesce(check_id::text, '') from public.staff_record_authenticator_phone_check(${lit(lawyer.profile)}, ${lit(source)}, ${lit(reference)}, ${lit(phone)}, ${performed}, ${lit(outcome)}, ${lit(NOTES)});`,
    staff,
    aal,
  ).split("|");

// An email code started by the staff member: [outcome, challenge id].
const beginEmail = (
  lawyer,
  { kind = "account_email", email = null, reference = null, staff } = {},
) =>
  asStaff(
    `select outcome || '|' || coalesce(challenge_id::text, '') from public.staff_begin_authenticator_email_check(${lit(lawyer.profile)}, ${lit(kind)}, ${lit(email)}, ${lit(reference)});`,
    staff,
  ).split("|");

const codeHashOf = (challenge, code) => sha256(`${challenge}:${code}`);

// The website server arms the code: only its hash reaches the database.
const armEmail = (challenge, hash) =>
  as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(destination, '') from public.authenticator_email_challenge_arm(${lit(challenge)}, ${lit(hash)});`,
    { claims: { role: "service_role" } },
  ).split("|");

const verifyEmail = (challenge, code, staff) =>
  asStaff(
    `select outcome || '|' || coalesce(check_id::text, '') from public.staff_verify_authenticator_email_code(${lit(challenge)}, ${lit(code)});`,
    staff,
  ).split("|");

// A random 8-digit code (as the website server draws it).
const newCode = () =>
  String(randomBytes(4).readUInt32BE(0) % 100000000).padStart(8, "0");

// The full email check: begin, arm, verify. Answers the check id.
function emailCheck(lawyer, staff = world.staff) {
  const [begun, challenge] = beginEmail(lawyer, { staff });
  assert.equal(begun, "created");
  const code = newCode();
  assert.equal(armEmail(challenge, codeHashOf(challenge, code))[0], "armed");
  const [verified, check] = verifyEmail(challenge, code, staff);
  assert.equal(verified, "created");
  return check;
}

const resetChecked = (lawyer, phone, email, staff) =>
  asStaff(
    `select outcome || '|' || coalesce(reset_id::text, '') from public.staff_reset_attorney_authenticator_checked(${lit(lawyer.profile)}, ${lit(phone)}, ${lit(email)}, ${lit(POLICY)}, ${lit(REASON)});`,
    staff,
  ).split("|");

// Moves a row's times, triggers bypassed (time passing; owner only).
function backdate(table, where, assignments) {
  sql(
    `begin; set local session_replication_role = replica; update public.${table} set ${assignments} where ${where}; commit;`,
  );
}

const challengeRow = (challenge) =>
  JSON.parse(
    sql(
      `select row_to_json(c)::text from public.authenticator_email_challenges c where id = '${challenge}';`,
    ),
  );

async function recoveryCheckChecks() {
  world.staff = staffMember(["reset_attorney_authenticator"]);
  world.other = staffMember(["manage_client_accounts"]);
  await check(
    "PH-1 the phone call-back records its source type: a bar-record call-back needs the record reference and the number; the account's own verified phone needs neither (Rosuno reads the number confirmed more than 30 days ago) and is refused when the number is newer; an aal1 staff session or a staff member without the capability is denied",
    () => {
      const lawyer = attorney("Synthetic Phone Attorney", {
        phone: "15550100777",
        phoneAgo: "45 days",
      });
      const [created, bar] = recordPhone(lawyer);
      assert.equal(created, "created");
      assert.equal(
        recordPhone(lawyer, { reference: null })[0],
        "invalid",
        "bar record without a reference",
      );
      const [own, ownCheck] = recordPhone(lawyer, {
        source: "account_verified_phone",
        reference: null,
        phone: null,
      });
      assert.equal(own, "created");
      assert.equal(
        recordPhone(lawyer, {
          source: "account_verified_phone",
          reference: null,
        })[0],
        "invalid",
        "a typed number with the account phone",
      );
      assert.equal(
        sql(
          `select string_agg(source_type || ':' || contact_used || ':' || check_kind, ',' order by source_type) from public.authenticator_recovery_checks where id in ('${bar}', '${ownCheck}');`,
        ),
        "account_verified_phone:15550100777:bar_record_phone_callback,bar_record:+1 555 0100:bar_record_phone_callback",
      );
      const recent = attorney("Synthetic Recent Phone Attorney", {
        phone: "15550100888",
        phoneAgo: "10 days",
      });
      assert.equal(
        recordPhone(recent, {
          source: "account_verified_phone",
          reference: null,
          phone: null,
        })[0],
        "account_phone_unavailable",
      );
      assert.equal(recordPhone(lawyer, { aal: "aal1" })[0], "denied");
      assert.equal(recordPhone(lawyer, { staff: world.other })[0], "denied");
    },
  );
  await check(
    "EM-1 the email code is stored only as a hash: the staff member starts it (no code in the database), only service_role arms it with the SHA-256 of challenge:code (authenticated and anon are refused), the arm answers the destination once and a second arm is refused; the code itself appears in no row or audit event, and the website's hash vector equals the database's",
    () => {
      const lawyer = attorney("Synthetic Email Attorney");
      world.emailLawyer = lawyer;
      const [begun, challenge] = beginEmail(lawyer);
      assert.equal(begun, "created");
      assert.equal(challengeRow(challenge).code_hash, null);
      const code = newCode();
      const hash = codeHashOf(challenge, code);
      assert.equal(
        refusedAs(
          "authenticated",
          world.staff.auth,
          `select * from public.authenticator_email_challenge_arm(${lit(challenge)}, ${lit(hash)});`,
          { aal: "aal2" },
        ),
        "42501",
      );
      assert.equal(
        refusedAs(
          "anon",
          null,
          `select * from public.authenticator_email_challenge_arm(${lit(challenge)}, ${lit(hash)});`,
        ),
        "42501",
      );
      assert.deepEqual(armEmail(challenge, hash), ["armed", lawyer.email]);
      assert.deepEqual(armEmail(challenge, hash), ["not_armable", ""]);
      const row = challengeRow(challenge);
      assert.equal(row.code_hash, hash);
      assert.ok(!JSON.stringify(row).includes(code));
      assert.equal(
        sql(
          `select count(*) from public.audit_events where coalesce(before_snapshot::text, '') || coalesce(after_snapshot::text, '') like ${lit(`%${code}%`)};`,
        ),
        "0",
      );
      assert.equal(
        sql(
          "select encode(sha256(convert_to('00000000-0000-4000-8000-000000000001' || ':' || '12345678', 'UTF8')), 'hex');",
        ),
        "91338c523940c64c00c960e47eb2750e0fd034a3999b83651eef18ca62d51c64",
      );
      world.emailChallenge = challenge;
      world.emailCode = code;
    },
  );
  await check(
    "EM-2 verifying: a wrong code is counted (wrong_code, attempts 1); the right code records a succeeded email_code check with its source type and destination; the code then answers code_already_used; a code never sent answers code_not_sent; a malformed code is invalid",
    () => {
      const challenge = world.emailChallenge;
      const wrong = world.emailCode === "00000000" ? "11111111" : "00000000";
      assert.deepEqual(verifyEmail(challenge, wrong), ["wrong_code", ""]);
      assert.equal(challengeRow(challenge).attempts, 1);
      const [created, check] = verifyEmail(challenge, world.emailCode);
      assert.equal(created, "created");
      assert.equal(
        sql(
          `select check_kind || ':' || source_type || ':' || contact_used || ':' || outcome || ':' || (email_challenge_id = '${challenge}') from public.authenticator_recovery_checks where id = '${check}';`,
        ),
        `email_code:account_email:${world.emailLawyer.email}:succeeded:true`,
      );
      assert.equal(
        verifyEmail(challenge, world.emailCode)[0],
        "code_already_used",
      );
      const [, unsent] = beginEmail(world.emailLawyer);
      assert.equal(verifyEmail(unsent, "12345678")[0], "code_not_sent");
      assert.equal(verifyEmail(unsent, "1234")[0], "invalid");
    },
  );
  await check(
    "EM-3 five wrong codes end the code: the fifth answers too_many_attempts, records a failed email_code check and voids the code, after which even the right code answers code_void; the code row is never deleted and its hash never changed (owner edits refused with 55000)",
    () => {
      const lawyer = attorney("Synthetic Attempts Attorney");
      const [, challenge] = beginEmail(lawyer);
      const code = "24681357";
      assert.equal(
        armEmail(challenge, codeHashOf(challenge, code))[0],
        "armed",
      );
      for (let i = 1; i <= 4; i += 1) {
        assert.equal(
          verifyEmail(challenge, "13572468")[0],
          "wrong_code",
          `${i}`,
        );
      }
      assert.deepEqual(verifyEmail(challenge, "13572468"), [
        "too_many_attempts",
        "",
      ]);
      const row = challengeRow(challenge);
      assert.equal(row.attempts, 5);
      assert.notEqual(row.voided_at, null);
      assert.equal(
        sql(
          `select count(*) from public.authenticator_recovery_checks where email_challenge_id = '${challenge}' and outcome = 'failed';`,
        ),
        "1",
      );
      assert.equal(verifyEmail(challenge, code)[0], "code_void");
      assert.equal(
        refused(
          `delete from public.authenticator_email_challenges where id = '${challenge}';`,
        ),
        "55000",
      );
      assert.equal(
        refused(
          `update public.authenticator_email_challenges set code_hash = ${lit("0".repeat(64))} where id = '${challenge}';`,
        ),
        "55000",
      );
    },
  );
  await check(
    "EM-4 an expired code (armed for 15 minutes, now past) answers code_expired and is voided; a code started more than 10 minutes before arming can no longer be armed",
    () => {
      const lawyer = attorney("Synthetic Expiry Attorney");
      const [, challenge] = beginEmail(lawyer);
      const code = "97531864";
      assert.equal(
        armEmail(challenge, codeHashOf(challenge, code))[0],
        "armed",
      );
      backdate(
        "authenticator_email_challenges",
        `id = '${challenge}'`,
        "created_at = now() - interval '30 minutes', armed_at = now() - interval '29 minutes', expires_at = now() - interval '14 minutes'",
      );
      assert.equal(verifyEmail(challenge, code)[0], "code_expired");
      assert.notEqual(challengeRow(challenge).voided_at, null);
      const [, late] = beginEmail(lawyer);
      backdate(
        "authenticator_email_challenges",
        `id = '${late}'`,
        "created_at = now() - interval '11 minutes'",
      );
      assert.equal(armEmail(late, codeHashOf(late, code))[0], "not_armable");
    },
  );
  await check(
    "EM-5 at most 5 codes an hour per attorney: the sixth start answers rate_limited and records nothing; each new start voids the previous unverified code",
    () => {
      const lawyer = attorney("Synthetic Busy Attorney");
      const ids = [];
      for (let i = 1; i <= 5; i += 1) {
        const [outcome, id] = beginEmail(lawyer);
        assert.equal(outcome, "created", `${i}`);
        ids.push(id);
      }
      assert.deepEqual(beginEmail(lawyer), ["rate_limited", ""]);
      assert.equal(
        sql(
          `select count(*) || ':' || count(*) filter (where voided_at is null) from public.authenticator_email_challenges where attorney_user_id = '${lawyer.user}';`,
        ),
        "5:1",
      );
      assert.equal(challengeRow(ids[4]).voided_at, null);
    },
  );
  await check(
    "EM-6 the destination is proven, never typed for the account: an account email changed recently answers account_email_unavailable; a bar-record email needs its reference; an account email changed after the start is refused at arming (contact_changed)",
    () => {
      const changed = attorney("Synthetic Changed Email Attorney", {
        emailAgo: "40 days",
      });
      sql(
        `update auth.users set email_change_sent_at = now() - interval '2 days' where id = '${changed.auth}';`,
      );
      assert.equal(beginEmail(changed)[0], "account_email_unavailable");
      assert.equal(
        beginEmail(changed, {
          kind: "bar_record_email",
          email: "bar-listed@example.invalid",
        })[0],
        "invalid",
      );
      const [bar, barChallenge] = beginEmail(changed, {
        kind: "bar_record_email",
        email: "bar-listed@example.invalid",
        reference: BAR_REF,
      });
      assert.equal(bar, "created");
      assert.deepEqual(armEmail(barChallenge, codeHashOf(barChallenge, "1")), [
        "armed",
        "bar-listed@example.invalid",
      ]);
      const moved = attorney("Synthetic Moved Email Attorney");
      const [, challenge] = beginEmail(moved);
      sql(
        `update auth.users set email = 'moved@example.invalid' where id = '${moved.auth}';`,
      );
      assert.deepEqual(armEmail(challenge, codeHashOf(challenge, "1")), [
        "contact_changed",
        "",
      ]);
    },
  );
  await check(
    "EM-8 (pass 18h) the account email is offered only when confirmed more than 30 days ago, with no change pending or requested in the last 30 days, and with exactly one email identity naming it that was created and last updated more than 30 days ago; otherwise account_email_unavailable (the staff read shows no account email) and the bar-listed email is used; a settled account at 31 days is accepted",
    () => {
      const unavailable = (lawyer) => {
        assert.equal(beginEmail(lawyer)[0], "account_email_unavailable");
        assert.equal(
          asStaff(
            `select coalesce(public.staff_attorney_authenticator(${lit(lawyer.profile)}) ->> 'account_email', 'none');`,
          ),
          "none",
        );
      };
      unavailable(
        attorney("Synthetic Recently Confirmed Attorney", {
          emailAgo: "10 days",
        }),
      );
      unavailable(
        attorney("Synthetic Just Confirmed Attorney", { emailAgo: "29 days" }),
      );
      unavailable(
        attorney("Synthetic Unconfirmed Attorney", { emailAgo: null }),
      );
      unavailable(
        attorney("Synthetic Updated Identity Attorney", {
          identityAgo: "5 days",
        }),
      );
      unavailable(
        attorney("Synthetic No Identity Attorney", { identityAgo: null }),
      );
      const pending = attorney("Synthetic Pending Change Attorney");
      sql(
        `update auth.users set email_change = 'next@example.invalid' where id = '${pending.auth}';`,
      );
      unavailable(pending);
      // An administrative change: the address and its identity rewritten,
      // with no email_change_sent_at.
      const relabelled = attorney("Synthetic Relabelled Email Attorney");
      sql(
        `update auth.identities set identity_data = jsonb_set(identity_data, '{email}', '"other@example.invalid"') where user_id = '${relabelled.auth}';`,
      );
      unavailable(relabelled);
      const twice = attorney("Synthetic Two Identities Attorney");
      sql(
        `insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at) values ('second-${twice.auth}', '${twice.auth}', ${lit(JSON.stringify({ email: twice.email }))}, 'email', now() - interval '40 days', now() - interval '40 days');`,
      );
      unavailable(twice);
      const settled = attorney("Synthetic Settled Email Attorney", {
        emailAgo: "31 days",
        identityAgo: "31 days",
      });
      assert.equal(
        asStaff(
          `select public.staff_attorney_authenticator(${lit(settled.profile)}) ->> 'account_email';`,
        ),
        settled.email,
      );
      const [created, challenge] = beginEmail(settled);
      assert.equal(created, "created");
      assert.deepEqual(armEmail(challenge, codeHashOf(challenge, "1")), [
        "armed",
        settled.email,
      ]);
    },
  );
  await check(
    "EM-7 the earlier single-method recording is closed: staff_record_authenticator_recovery_check answers superseded (alternative_policy_unavailable for the alternative path) and records nothing",
    () => {
      const lawyer = world.emailLawyer;
      const before = sql(
        `select count(*) from public.authenticator_recovery_checks where attorney_user_id = '${lawyer.user}';`,
      );
      for (const [kind, expected] of [
        ["bar_record_phone_callback", "superseded"],
        ["bar_record_email_confirmation", "superseded"],
        ["alternative", "alternative_policy_unavailable"],
      ]) {
        assert.equal(
          asStaff(
            `select outcome from public.staff_record_authenticator_recovery_check(${lit(lawyer.profile)}, ${lit(kind)}, ${lit(BAR_REF)}, 'synthetic contact', now() - interval '5 minutes', 'succeeded', ${lit(NOTES)});`,
          ),
          expected,
          kind,
        );
      }
      assert.equal(
        sql(
          `select count(*) from public.authenticator_recovery_checks where attorney_user_id = '${lawyer.user}';`,
        ),
        before,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// Reset and replacement grant (owner decision #55)
// ---------------------------------------------------------------------------

const newToken = () => randomBytes(32).toString("base64url");

const armGrant = (reset, linkToken) =>
  as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(destination, '') || '|' || coalesce((expires_at > now() + interval '71 hours 50 minutes' and expires_at <= now() + interval '72 hours')::text, '') from public.authenticator_replacement_grant_arm(${lit(reset)}, ${lit(sha256(linkToken))});`,
    { claims: { role: "service_role" } },
  ).split("|");

// The attorney's request after the reset: iat one second after the reset.
const iatAfter = (reset) =>
  Number(
    sql(
      `select floor(extract(epoch from created_at))::bigint + 1 from public.authenticator_resets where id = '${reset}';`,
    ),
  );

const asLawyer = (lawyer, statement, options = {}) =>
  as("authenticated", lawyer.auth, statement, options);

const linkCall = (lawyer, fn, linkToken, options = {}) =>
  asLawyer(lawyer, `select public.${fn}(${lit(linkToken)});`, options);

// The aal2-gated probe: an attorney write that needs current_session_aal2
// (already_recorded when it holds, denied when it does not).
const aal2Probe = (lawyer, options) =>
  asLawyer(lawyer, "select public.account_record_mfa_enrolment();", options);

// current_session_aal2 itself, evaluated with the request's claims.
const sessionAal2 = (lawyer, options) =>
  as("postgres", lawyer.auth, "select public.current_session_aal2();", options);

// A full recovery for an attorney: both checks, then the reset; armed.
function recover(lawyer) {
  const [, phone] = recordPhone(lawyer);
  const email = emailCheck(lawyer);
  const [outcome, reset] = resetChecked(lawyer, phone, email);
  assert.equal(outcome, "created");
  const linkToken = newToken();
  assert.equal(armGrant(reset, linkToken)[0], "armed");
  return { reset, linkToken, phone, email };
}

async function replacementChecks() {
  world.A = attorney("Synthetic Recovered Attorney");
  world.B = attorney("Synthetic Other Attorney");
  const oldFactor = factor(world.A);
  const oldSession = authSession(world.A, "aal2", oldFactor);
  await check(
    "RS-1 one administrator completes the recovery: the same staff member records the call-back, runs the email code and resets; a legacy phone check without a source type, or a legacy email confirmation, is not accepted (checks_required)",
    () => {
      assert.equal(
        aal2Probe(world.A, { aal: "aal2", session: oldSession }),
        "already_recorded",
      );
      const legacy = uid();
      sql(
        `insert into public.authenticator_recovery_checks (id, attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at, outcome, notes)
         values ('${legacy}', '${world.A.profile}', '${world.A.user}', '${world.staff.user}', 'bar_record_phone_callback', ${lit(BAR_REF)}, 'synthetic contact', now() - interval '5 minutes', 'succeeded', 'Synthetic notes.');`,
      );
      const [, phone] = recordPhone(world.A);
      const email = emailCheck(world.A);
      assert.equal(resetChecked(world.A, legacy, email)[0], "checks_required");
      const legacyEmail = uid();
      sql(
        `insert into public.authenticator_recovery_checks (id, attorney_id, attorney_user_id, staff_user_id, check_kind, contact_source, contact_used, performed_at, outcome, notes)
         values ('${legacyEmail}', '${world.A.profile}', '${world.A.user}', '${world.staff.user}', 'bar_record_email_confirmation', ${lit(BAR_REF)}, 'synthetic contact', now() - interval '5 minutes', 'succeeded', 'Synthetic notes.');`,
      );
      assert.equal(
        resetChecked(world.A, phone, legacyEmail)[0],
        "checks_required",
      );
      world.Aphone = phone;
      world.Aemail = email;
    },
  );
  await check(
    "RS-2 the reset removes the factors and sessions and creates one 72-hour replacement grant for the address the email check proved, unarmed (no token stored) until the website server arms it with the token's SHA-256 (service_role only, once, within 15 minutes); the pending replacement reads not_sent, then sent; the plaintext token is stored nowhere and the hash vector agrees",
    () => {
      const [outcome, reset] = resetChecked(
        world.A,
        world.Aphone,
        world.Aemail,
      );
      assert.equal(outcome, "created");
      world.Areset = reset;
      assert.equal(factorCount(world.A), "0");
      assert.equal(
        sql(
          `select count(*) from auth.sessions where user_id = '${world.A.auth}';`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select destination_address || ':' || (token_hash is null) || ':' || (expires_at - created_at between interval '71 hours 59 minutes' and interval '72 hours') from public.authenticator_replacement_grants where reset_id = '${reset}';`,
        ),
        `${world.A.email}:true:true`,
      );
      const pending = () =>
        asLawyer(
          world.A,
          "select link_state from public.account_authenticator_replacement();",
        );
      assert.equal(pending(), "not_sent");
      const linkToken = newToken();
      assert.equal(
        refusedAs(
          "authenticated",
          world.staff.auth,
          `select * from public.authenticator_replacement_grant_arm(${lit(reset)}, ${lit(sha256(linkToken))});`,
          { aal: "aal2" },
        ),
        "42501",
      );
      assert.deepEqual(armGrant(reset, linkToken), [
        "armed",
        world.A.email,
        "true",
      ]);
      assert.equal(armGrant(reset, newToken())[0], "not_armable");
      assert.equal(pending(), "sent");
      world.Atoken = linkToken;
      assert.equal(
        sql(
          `select (token_hash = ${lit(sha256(linkToken))}) || ':' || (strpos(row_to_json(g)::text, ${lit(linkToken)}) = 0) from public.authenticator_replacement_grants g where reset_id = '${reset}';`,
        ),
        "true:true",
      );
      assert.equal(
        sql(
          `select count(*) from public.audit_events where coalesce(before_snapshot::text, '') || coalesce(after_snapshot::text, '') like ${lit(`%${linkToken}%`)};`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select encode(sha256(convert_to(${lit("T".repeat(43))}, 'UTF8')), 'hex');`,
        ),
        "8a652abf7512959a7ecf7abe32a2bb4634c0b03fc93008b0365ed67933bff00c",
      );
    },
  );
  await check(
    "RP-1 a password-only (aal1) session cannot get second-factor privileges after the reset: the aal2-gated attorney write is denied and current_session_aal2 is false, for a new aal1 token and for an aal2 claim issued before the reset",
    () => {
      const iat = iatAfter(world.Areset);
      assert.equal(aal2Probe(world.A, { aal: "aal1", iat }), "denied");
      assert.equal(sessionAal2(world.A, { aal: "aal1", iat }), "f");
      assert.equal(
        aal2Probe(world.A, {
          aal: "aal2",
          iat: iat - 3600,
          session: oldSession,
        }),
        "denied",
      );
      assert.equal(
        asLawyer(world.A, "select public.account_session_reset_cutoff_met();", {
          aal: "aal1",
          iat,
        }),
        "f",
      );
    },
  );
  await check(
    "RP-2 a factor set up outside the link is ignored: an aal2 session verified with a factor enrolled after the reset (not through the link) gets no second-factor privilege; starting the link removes that factor",
    () => {
      const iat = iatAfter(world.Areset);
      const outside = factor(world.A);
      const session = authSession(world.A, "aal2", outside);
      const options = { aal: "aal2", iat, session };
      assert.equal(aal2Probe(world.A, options), "denied");
      assert.equal(sessionAal2(world.A, options), "f");
      assert.equal(
        linkCall(
          world.A,
          "account_replacement_enrolment_status",
          world.Atoken,
          {
            aal: "aal1",
            iat,
          },
        ),
        "ready",
      );
      assert.equal(
        linkCall(world.A, "account_replacement_enrolment_begin", world.Atoken, {
          aal: "aal1",
          iat,
        }),
        "ready",
      );
      assert.equal(factorCount(world.A), "0");
    },
  );
  await check(
    "RP-3 the link is bound to its attorney and reset: another attorney's account answers not_found for the token (status, begin and redeem) and changes nothing; a malformed token is not_found",
    () => {
      for (const fn of [
        "account_replacement_enrolment_status",
        "account_replacement_enrolment_begin",
        "account_redeem_replacement_enrolment",
      ]) {
        assert.equal(
          linkCall(world.B, fn, world.Atoken, { aal: "aal2" }),
          "not_found",
          fn,
        );
        assert.equal(
          linkCall(world.A, fn, "short", { aal: "aal1" }),
          "not_found",
          fn,
        );
      }
      assert.equal(
        sql(
          `select consumed_at is null from public.authenticator_replacement_grants where reset_id = '${world.Areset}';`,
        ),
        "t",
      );
    },
  );
  await check(
    "RP-4 redeeming needs the new factor's own session: aal1, an aal2 claim without session_id, or a session verified with an unverified factor answers factor_required and consumes nothing",
    () => {
      const iat = iatAfter(world.Areset);
      assert.equal(
        linkCall(
          world.A,
          "account_redeem_replacement_enrolment",
          world.Atoken,
          {
            aal: "aal1",
            iat,
          },
        ),
        "factor_required",
      );
      assert.equal(
        linkCall(
          world.A,
          "account_redeem_replacement_enrolment",
          world.Atoken,
          {
            aal: "aal2",
            iat,
          },
        ),
        "factor_required",
      );
      const pendingFactor = factor(world.A, "unverified");
      const session = authSession(world.A, "aal2", pendingFactor);
      assert.equal(
        linkCall(
          world.A,
          "account_redeem_replacement_enrolment",
          world.Atoken,
          {
            aal: "aal2",
            iat,
            session,
          },
        ),
        "factor_required",
      );
      sql(`delete from auth.mfa_factors where id = '${pendingFactor}';`);
    },
  );
  await check(
    "RP-5 the link redeemed makes the new factor work: the factor set up through the link verifies the session, redeeming records it as the approved factor, consumes the grant once and removes any other factor; that session now meets aal2 (the gated write succeeds), while a session verified with a factor that predates the redemption (other than the approved one) still does not",
    () => {
      const iat = iatAfter(world.Areset);
      const approved = factor(world.A);
      const stray = factor(world.A);
      const session = authSession(world.A, "aal2", approved);
      const options = { aal: "aal2", iat, session };
      assert.equal(
        linkCall(
          world.A,
          "account_redeem_replacement_enrolment",
          world.Atoken,
          options,
        ),
        "redeemed",
      );
      assert.equal(
        sql(
          `select (approved_factor_id = '${approved}') || ':' || (consumed_at is not null) from public.authenticator_replacement_grants where reset_id = '${world.Areset}';`,
        ),
        "true:true",
      );
      assert.equal(
        sql(
          `select string_agg(id::text, ',') from auth.mfa_factors where user_id = '${world.A.auth}';`,
        ),
        approved,
      );
      assert.equal(sessionAal2(world.A, options), "t");
      assert.equal(aal2Probe(world.A, options), "already_recorded");
      // DEV-001 pass 18h: a verified factor the provider still held from
      // before the redemption (planted with an earlier creation time) never
      // counts.
      const strayFactor = factor(world.A);
      sql(
        `update auth.mfa_factors set created_at = (select consumed_at - interval '1 second' from public.authenticator_replacement_grants where reset_id = '${world.Areset}') where id = '${strayFactor}';`,
      );
      const straySession = authSession(world.A, "aal2", strayFactor);
      assert.equal(
        sessionAal2(world.A, { aal: "aal2", iat, session: straySession }),
        "f",
      );
      assert.equal(
        asLawyer(
          world.A,
          "select count(*) from public.account_authenticator_replacement();",
        ),
        "0",
      );
      world.Aapproved = { stray, session, iat };
    },
  );
  await check(
    "RP-6 the grant is single use: after redemption the link answers used for status, begin and redeem, and nothing changes",
    () => {
      const options = {
        aal: "aal2",
        iat: world.Aapproved.iat,
        session: world.Aapproved.session,
      };
      for (const fn of [
        "account_replacement_enrolment_status",
        "account_replacement_enrolment_begin",
        "account_redeem_replacement_enrolment",
      ]) {
        assert.equal(linkCall(world.A, fn, world.Atoken, options), "used", fn);
      }
      assert.equal(factorCount(world.A), "2");
    },
  );
  await check(
    "RP-7 an expired grant is refused: past its 72 hours the link answers expired for status, begin and redeem, the pending replacement reads expired, and the aal2 privilege stays withheld",
    () => {
      const lawyer = attorney("Synthetic Expired Link Attorney");
      factor(lawyer);
      const { reset, linkToken } = recover(lawyer);
      backdate(
        "authenticator_replacement_grants",
        `reset_id = '${reset}'`,
        "created_at = now() - interval '73 hours', expires_at = now() - interval '1 hour'",
      );
      const iat = iatAfter(reset);
      const fresh = factor(lawyer);
      const session = authSession(lawyer, "aal2", fresh);
      const options = { aal: "aal2", iat, session };
      for (const fn of [
        "account_replacement_enrolment_status",
        "account_replacement_enrolment_begin",
        "account_redeem_replacement_enrolment",
      ]) {
        assert.equal(linkCall(lawyer, fn, linkToken, options), "expired", fn);
      }
      assert.equal(
        asLawyer(
          lawyer,
          "select link_state from public.account_authenticator_replacement();",
          options,
        ),
        "expired",
      );
      assert.equal(aal2Probe(lawyer, options), "denied");
      world.expired = { lawyer, reset, linkToken };
    },
  );
  await check(
    "RP-8 an unredeemed link is re-issued only by a new authorized recovery: reusing the used checks answers check_already_used; new checks reset again with no factor to remove, recording the reset it re-issues; the earlier link answers superseded; with no unredeemed link and no factor the reset answers nothing_to_reset",
    () => {
      const { lawyer, reset, linkToken } = world.expired;
      const old = sql(
        `select phone_check_id || '|' || email_check_id from public.authenticator_resets where id = '${reset}';`,
      ).split("|");
      assert.equal(
        resetChecked(lawyer, old[0], old[1])[0],
        "check_already_used",
      );
      sql(`delete from auth.mfa_factors where user_id = '${lawyer.auth}';`);
      const [, phone] = recordPhone(lawyer);
      const email = emailCheck(lawyer);
      const [outcome, reissue] = resetChecked(lawyer, phone, email);
      assert.equal(outcome, "created");
      assert.equal(
        sql(
          `select factors_removed || ':' || (reissues_reset_id = '${reset}') from public.authenticator_resets where id = '${reissue}';`,
        ),
        "0:true",
      );
      assert.equal(
        linkCall(lawyer, "account_replacement_enrolment_status", linkToken, {
          aal: "aal1",
          iat: iatAfter(reissue),
        }),
        "superseded",
      );
      const none = attorney("Synthetic No Factor Attorney");
      const [, nonePhone] = recordPhone(none);
      const noneEmail = emailCheck(none);
      assert.equal(
        resetChecked(none, nonePhone, noneEmail)[0],
        "nothing_to_reset",
      );
    },
  );
  await check(
    "RP-9 the grant's facts are immutable: an owner edit of the expiry or a delete is refused (55000); an attorney with no reset keeps the earlier aal2 rule",
    () => {
      assert.equal(
        refused(
          `update public.authenticator_replacement_grants set expires_at = expires_at + interval '1 day' where reset_id = '${world.Areset}';`,
        ),
        "55000",
      );
      assert.equal(
        refused(
          `delete from public.authenticator_replacement_grants where reset_id = '${world.Areset}';`,
        ),
        "55000",
      );
      const lawyer = attorney("Synthetic Untouched Attorney");
      const own = factor(lawyer);
      const session = authSession(lawyer, "aal2", own);
      assert.equal(
        aal2Probe(lawyer, { aal: "aal2", session }),
        "already_recorded",
      );
      assert.equal(aal2Probe(lawyer, { aal: "aal1" }), "denied");
    },
  );
  await check(
    "RP-10 (pass 18h) the binding lasts for the reset window only: before redemption an aal2 session with a factor set up outside the link gets nothing; after redemption the attorney may rotate to a new authenticator (a verified factor created after the redemption), whose session meets aal2 and reads the reset cutoff as met, and with every factor removed may set up a new one (the reset then answers nothing_to_reset, no recovery needed); an unverified new factor, and a token issued before the reset, still get nothing",
    () => {
      const lawyer = attorney("Synthetic Rotating Attorney");
      factor(lawyer);
      const { reset, linkToken } = recover(lawyer);
      const iat = iatAfter(reset);
      // Before redemption: a factor set up outside the link is ignored.
      const early = factor(lawyer);
      const earlySession = authSession(lawyer, "aal2", early);
      assert.equal(
        aal2Probe(lawyer, { aal: "aal2", iat, session: earlySession }),
        "denied",
      );
      assert.equal(
        asLawyer(lawyer, "select public.account_session_reset_cutoff_met();", {
          aal: "aal2",
          iat,
          session: earlySession,
        }),
        "f",
      );
      assert.equal(
        linkCall(lawyer, "account_replacement_enrolment_begin", linkToken, {
          aal: "aal1",
          iat,
        }),
        "ready",
      );
      const approved = factor(lawyer);
      const approvedSession = authSession(lawyer, "aal2", approved);
      assert.equal(
        linkCall(lawyer, "account_redeem_replacement_enrolment", linkToken, {
          aal: "aal2",
          iat,
          session: approvedSession,
        }),
        "redeemed",
      );
      // After redemption: rotation to a new authenticator.
      const rotated = factor(lawyer);
      const rotatedSession = authSession(lawyer, "aal2", rotated);
      const rotatedOptions = { aal: "aal2", iat, session: rotatedSession };
      assert.equal(sessionAal2(lawyer, rotatedOptions), "t");
      assert.equal(aal2Probe(lawyer, rotatedOptions), "already_recorded");
      assert.equal(
        asLawyer(
          lawyer,
          "select public.account_session_reset_cutoff_met();",
          rotatedOptions,
        ),
        "t",
      );
      sql(`delete from auth.mfa_factors where id = '${approved}';`);
      assert.equal(sessionAal2(lawyer, rotatedOptions), "t");
      // A token issued before the reset never counts.
      assert.equal(
        sessionAal2(lawyer, { ...rotatedOptions, iat: iat - 3600 }),
        "f",
      );
      // An unverified new factor does not count.
      const unverified = factor(lawyer, "unverified");
      assert.equal(
        sessionAal2(lawyer, {
          aal: "aal2",
          iat,
          session: authSession(lawyer, "aal2", unverified),
        }),
        "f",
      );
      // Every factor removed: no recovery is needed (nothing_to_reset), and a
      // newly set-up authenticator counts.
      sql(`delete from auth.mfa_factors where user_id = '${lawyer.auth}';`);
      const [, phone] = recordPhone(lawyer);
      const email = emailCheck(lawyer);
      assert.equal(resetChecked(lawyer, phone, email)[0], "nothing_to_reset");
      const renewed = factor(lawyer);
      assert.equal(
        sessionAal2(lawyer, {
          aal: "aal2",
          iat,
          session: authSession(lawyer, "aal2", renewed),
        }),
        "t",
      );
      assert.equal(
        asLawyer(
          lawyer,
          "select count(*) from public.account_authenticator_replacement();",
        ),
        "0",
      );
    },
  );
  await check(
    "RP-11 (pass 18h) an unredeemed or expired replacement keeps the binding and a new recovery is possible with no factor: while the latest reset's link is expired, a new verified factor gets nothing and staff can recover again even though the account holds no factor (a re-issue)",
    () => {
      const lawyer = attorney("Synthetic Lapsed Link Attorney");
      factor(lawyer);
      const { reset } = recover(lawyer);
      backdate(
        "authenticator_replacement_grants",
        `reset_id = '${reset}'`,
        "created_at = now() - interval '73 hours', expires_at = now() - interval '1 hour'",
      );
      const iat = iatAfter(reset);
      const later = factor(lawyer);
      assert.equal(
        sessionAal2(lawyer, {
          aal: "aal2",
          iat,
          session: authSession(lawyer, "aal2", later),
        }),
        "f",
      );
      sql(`delete from auth.mfa_factors where user_id = '${lawyer.auth}';`);
      assert.equal(factorCount(lawyer), "0");
      const [, phone] = recordPhone(lawyer);
      const email = emailCheck(lawyer);
      const [outcome, reissue] = resetChecked(lawyer, phone, email);
      assert.equal(outcome, "created");
      assert.equal(
        sql(
          `select factors_removed || ':' || (reissues_reset_id = '${reset}') from public.authenticator_resets where id = '${reissue}';`,
        ),
        "0:true",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// Public read rate limits (owner decision #57)
// ---------------------------------------------------------------------------

const READ = "select count(*) from public.public_discovery_filters();";

// Starts the work early in a minute so one window holds it.
function freshMinute(margin = 40) {
  sql(
    `select pg_sleep(61 - extract(second from clock_timestamp())) where extract(second from clock_timestamp()) >= ${margin};`,
  );
}

const bucketOf = (klass, key) =>
  `sha256(convert_to(${lit(`${klass}:${key}`)}, 'UTF8'))`;

const CURRENT_WINDOW =
  "date_bin(interval '1 minute', clock_timestamp(), timestamptz '2000-01-01 00:00:00+00')";

// The source's count in the current window: the sum of its backends' rows.
const bucketHits = (klass, key) =>
  sql(
    `select coalesce(sum(hits), 0) from public.public_read_rate_windows where bucket = ${bucketOf(klass, key)} and window_start = ${CURRENT_WINDOW};`,
  );

const windowRows = () =>
  sql("select count(*) from public.public_read_rate_windows;");

// Plants the hits already counted for a source in the current window (in a
// shard no backend uses: process id 0).
function plantHits(klass, key, hits) {
  sql(
    `insert into public.public_read_rate_windows (bucket, window_start, shard, hits)
     values (${bucketOf(klass, key)}, ${CURRENT_WINDOW}, 0, ${hits})
     on conflict (bucket, window_start, shard) do update set hits = excluded.hits;`,
  );
}

// Plants `count` counter rows of a window that ended `minutes` ago.
function plantStale(key, count, minutes = 10) {
  sql(
    `insert into public.public_read_rate_windows (bucket, window_start, shard, hits)
     select ${bucketOf("direct", key)}, ${CURRENT_WINDOW} - interval '${minutes} minutes', g, 1
     from generate_series(1, ${count}) as g;`,
  );
}

const staleRows = (key) =>
  sql(
    `select count(*) from public.public_read_rate_windows where bucket = ${bucketOf("direct", key)};`,
  );

const visitor = () => randomBytes(32).toString("hex");

function burst(count, role, headers) {
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    lines.push(
      "begin;",
      ...sessionLines(role, null, { headers }),
      READ,
      "commit;",
    );
  }
  return psql(`${lines.join("\n")}\n`);
}

// One psql session kept open (asynchronously): its statements run as they
// arrive and its transaction stays open until finish() sends the tail.
function openSession(name, lines) {
  const child = spawn(path.join(BIN, "psql"), psqlArgs(DB), {
    env: childEnvironment(),
    cwd: state.tmp,
    stdio: ["pipe", "pipe", "pipe"],
    ...state.identity.spawn,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  openSessions.add(child);
  const done = new Promise((resolve) => {
    child.on("close", (status) => {
      openSessions.delete(child);
      resolve({ status, stdout, stderr });
    });
  });
  child.stdin.write(
    [
      `set application_name = ${lit(name)};`,
      ...lines,
      `select ${lit(`${name} ready`)};`,
      "",
    ].join("\n"),
  );
  return {
    done,
    finish: (tail = "commit;") => {
      child.stdin.end(`${tail}\n`);
      return done;
    },
  };
}

const pause = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// Waits until the named session has run everything sent and sits idle in its
// open transaction; answers its backend process id.
async function readySession(name) {
  for (let i = 0; i < 400; i += 1) {
    const row = sql(
      `select pid || '|' || state || '|' || query from pg_stat_activity where application_name = ${lit(name)};`,
    );
    const [pid, status, query] = row.split("|");
    if (
      status === "idle in transaction" &&
      query?.replace(/;\s*$/, "") === `select ${lit(`${name} ready`)}`
    ) {
      return pid;
    }
    await pause(50);
  }
  throw new Error(`session ${name} never became ready`);
}

// A request that must not wait on any lock longer than 300 ms: a lock wait
// would end it with SQLSTATE 55P03 instead.
function impatientRequest(role, headers, statement = READ) {
  const startedAt = Date.now();
  const result = psql(
    [
      "begin;",
      "set local lock_timeout = '300ms';",
      ...sessionLines(role, null, { headers }),
      statement,
      "commit;",
      "",
    ].join("\n"),
  );
  return { ...result, ms: Date.now() - startedAt };
}

async function rateLimitChecks() {
  world.siteKey = as(
    "service_role",
    null,
    "select public.public_read_site_key();",
    { claims: { role: "service_role" } },
  );
  await check(
    "RL-1 a burst over the limit is refused at the database: from one client address (cf-connecting-ip), 600 public reads in a minute are accepted and the 601st is refused with SQLSTATE PT429 (HTTP 429), the message to wait a minute and the hint public_read_rate_limit; another address is unaffected; a spoofed x-forwarded-for changes nothing (the burst address is still refused, and nothing is counted under the claimed address)",
    () => {
      freshMinute(30);
      const address = "198.51.100.7";
      const headers = { "cf-connecting-ip": address };
      const accepted = burst(600, "anon", headers);
      assert.equal(accepted.status, 0, accepted.stderr);
      assert.equal(bucketHits("direct", address), "600");
      const over = requestAs("anon", null, READ, { headers });
      assert.notEqual(over.status, 0);
      assert.equal(sqlstateOf(over.stderr), "PT429");
      assert.ok(
        over.stderr.includes(
          "Too many requests: please wait a minute and try again.",
        ),
      );
      assert.ok(over.stderr.includes("public_read_rate_limit"));
      assert.ok(
        over.stderr.includes(
          "The public read public_discovery_filters is limited to 600 requests a minute per source.",
        ),
      );
      assert.equal(bucketHits("direct", address), "600");
      // A spoofed x-forwarded-for (leftmost entry chosen by the client) is
      // never read.
      assert.equal(
        refusedAs("anon", null, READ, {
          headers: {
            "cf-connecting-ip": address,
            "x-forwarded-for": "203.0.113.200, 10.0.0.1",
          },
        }),
        "PT429",
      );
      assert.equal(bucketHits("direct", "203.0.113.200"), "0");
      assert.equal(
        as("anon", null, READ, {
          headers: { "cf-connecting-ip": "198.51.100.8" },
        }),
        "0",
      );
      assert.equal(bucketHits("direct", "198.51.100.8"), "1");
      world.burstAddress = address;
      return { accepted: 600, refused_sqlstate: "PT429" };
    },
  );
  await check(
    "RL-2 the window resets: once the counted minute has passed (the counter moved one minute back), the same address is accepted again and counted from 1",
    () => {
      const headers = { "cf-connecting-ip": world.burstAddress };
      sql(
        `update public.public_read_rate_windows set window_start = window_start - interval '1 minute' where bucket = ${bucketOf("direct", world.burstAddress)};`,
      );
      assert.equal(as("anon", null, READ, { headers }), "0");
      assert.equal(
        sql(
          `select string_agg(total::text, ',' order by window_start) from (select window_start, sum(hits) as total from public.public_read_rate_windows where bucket = ${bucketOf("direct", world.burstAddress)} group by window_start) as t;`,
        ),
        "600,1",
      );
    },
  );
  await check(
    "RL-3 a normal pattern is accepted and counted once per request: several reads in one transaction count once; a visitor browsing 25 pages is accepted",
    () => {
      freshMinute();
      const headers = { "cf-connecting-ip": "198.51.100.20" };
      assert.equal(
        as(
          "anon",
          null,
          `${READ} ${READ} select count(*) from public.public_attorney_directory(null, null, 'any', 1);`,
          { headers },
        ),
        "0",
      );
      assert.equal(bucketHits("direct", "198.51.100.20"), "1");
      const browsing = burst(25, "anon", {
        "cf-connecting-ip": "198.51.100.21",
      });
      assert.equal(browsing.status, 0, browsing.stderr);
      assert.equal(bucketHits("direct", "198.51.100.21"), "25");
    },
  );
  await check(
    "RL-4 the website server's own reads are limited per visitor, not per hosting address: with the site key and a visitor digest the read counts in that visitor's bucket (1200 a minute) and nothing for the server's address; the site key without a visitor digest (or with a malformed one) is counted in the one server bucket (30000 a minute), never left uncounted; a wrong site key counts as a direct client; a visitor over 1200 is refused while another visitor is accepted; the server bucket over 30000 is refused",
    () => {
      freshMinute();
      const server = "35.191.17.81";
      const one = visitor();
      assert.equal(
        as("anon", null, READ, {
          headers: {
            "x-rosuno-site-key": world.siteKey,
            "x-rosuno-visitor": one,
            "cf-connecting-ip": server,
          },
        }),
        "0",
      );
      assert.equal(bucketHits("visitor", one), "1");
      assert.equal(bucketHits("direct", server), "0");
      const serverBefore = Number(bucketHits("server", "site"));
      for (const extra of [{}, { "x-rosuno-visitor": "not-a-digest" }]) {
        assert.equal(
          as("anon", null, READ, {
            headers: {
              "x-rosuno-site-key": world.siteKey,
              "cf-connecting-ip": server,
              ...extra,
            },
          }),
          "0",
        );
      }
      assert.equal(bucketHits("server", "site"), String(serverBefore + 2));
      assert.equal(bucketHits("direct", server), "0");
      assert.equal(
        as("anon", null, READ, {
          headers: {
            "x-rosuno-site-key": "0".repeat(64),
            "x-rosuno-visitor": one,
            "cf-connecting-ip": server,
          },
        }),
        "0",
      );
      assert.equal(bucketHits("direct", server), "1");
      const busy = visitor();
      plantHits("visitor", busy, 1200);
      const over = requestAs("anon", null, READ, {
        headers: {
          "x-rosuno-site-key": world.siteKey,
          "x-rosuno-visitor": busy,
          "cf-connecting-ip": server,
        },
      });
      assert.equal(sqlstateOf(over.stderr), "PT429");
      assert.ok(over.stderr.includes("limited to 1200 requests a minute"));
      assert.equal(
        as("anon", null, READ, {
          headers: {
            "x-rosuno-site-key": world.siteKey,
            "x-rosuno-visitor": visitor(),
            "cf-connecting-ip": server,
          },
        }),
        "0",
      );
      plantHits("server", "site", 30000);
      const serverOver = requestAs("anon", null, READ, {
        headers: { "x-rosuno-site-key": world.siteKey },
      });
      assert.equal(sqlstateOf(serverOver.stderr), "PT429");
      assert.ok(
        serverOver.stderr.includes("limited to 30000 requests a minute"),
      );
      sql(
        `delete from public.public_read_rate_windows where bucket = ${bucketOf("server", "site")};`,
      );
    },
  );
  await check(
    "RL-5 a signed-in account is limited per account (1200 a minute) whatever its address; service_role requests and database work without request headers are not counted",
    () => {
      freshMinute();
      const member = newAccount();
      const headers = { "cf-connecting-ip": "198.51.100.30" };
      const first = requestAs("authenticated", member.auth, READ, { headers });
      assert.equal(first.status, 0, first.stderr);
      assert.equal(bucketHits("account", member.auth), "1");
      assert.equal(bucketHits("direct", "198.51.100.30"), "0");
      plantHits("account", member.auth, 1200);
      assert.equal(
        refusedAs("authenticated", member.auth, READ, { headers }),
        "PT429",
      );
      assert.equal(as("anon", null, READ, { headers }), "0");
      const rows = windowRows();
      // service_role claims (as PostgREST sets them for the service key),
      // evaluated by the owner since no public read is granted to it.
      assert.equal(
        as("postgres", null, READ, {
          claims: { role: "service_role" },
          headers,
        }),
        "0",
      );
      assert.equal(sql(READ), "0");
      assert.equal(windowRows(), rows);
      assert.equal(bucketHits("direct", "198.51.100.30"), "1");
    },
  );
  await check(
    "RL-6 the counters hold no address or visitor in clear: every bucket is a 32-byte SHA-256, and no counted address appears in the table",
    () => {
      assert.equal(
        sql(
          "select count(*) from public.public_read_rate_windows where octet_length(bucket) <> 32;",
        ),
        "0",
      );
      assert.equal(
        sql(
          `select count(*) from public.public_read_rate_windows w where strpos(row_to_json(w)::text, ${lit(world.burstAddress)}) > 0;`,
        ),
        "0",
      );
    },
  );
  await check(
    "RL-7 (pass 18h) the direct caller is cf-connecting-ip only: IPv4 per address; IPv6 by its /64 prefix (two addresses of one /64 share one count, the next /64 has its own); an IPv4-mapped IPv6 address counts as its IPv4 address; without a well-formed cf-connecting-ip (absent, malformed, a network, or only x-forwarded-for) the request counts in one shared fallback bucket limited to 12000 a minute, so an address-keyed client is never affected by it",
    () => {
      freshMinute();
      const v6 = (address) =>
        as("anon", null, READ, { headers: { "cf-connecting-ip": address } });
      assert.equal(v6("2001:db8:1:2:aaaa::1"), "0");
      assert.equal(v6("2001:DB8:1:2:bbbb:cccc:dddd:2"), "0");
      assert.equal(v6("2001:db8:1:3::1"), "0");
      assert.equal(bucketHits("direct", "2001:db8:1:2::/64"), "2");
      assert.equal(bucketHits("direct", "2001:db8:1:3::/64"), "1");
      assert.equal(bucketHits("direct", "2001:db8:1:2:aaaa::1"), "0");
      plantHits("direct", "2001:db8:5:6::/64", 600);
      assert.equal(
        refusedAs("anon", null, READ, {
          headers: { "cf-connecting-ip": "2001:db8:5:6:1234::99" },
        }),
        "PT429",
      );
      assert.equal(v6("2001:db8:5:7::99"), "0");
      assert.equal(v6("::ffff:198.51.100.90"), "0");
      assert.equal(bucketHits("direct", "198.51.100.90"), "1");
      const fallbackBefore = Number(bucketHits("fallback", "unknown"));
      for (const headers of [
        {},
        { "x-forwarded-for": "198.51.100.91" },
        { "cf-connecting-ip": "not an address" },
        { "cf-connecting-ip": "198.51.100.0/24" },
        { "cf-connecting-ip": "999.1.1.1" },
        { "cf-connecting-ip": "" },
      ]) {
        assert.equal(
          as("anon", null, READ, { headers }),
          "0",
          JSON.stringify(headers),
        );
      }
      assert.equal(
        bucketHits("fallback", "unknown"),
        String(fallbackBefore + 6),
      );
      assert.equal(bucketHits("direct", "198.51.100.91"), "0");
      plantHits("fallback", "unknown", 12000);
      const over = requestAs("anon", null, READ, {
        headers: { "x-forwarded-for": "198.51.100.92" },
      });
      assert.equal(sqlstateOf(over.stderr), "PT429");
      assert.ok(over.stderr.includes("limited to 12000 requests a minute"));
      assert.equal(v6("198.51.100.93"), "0");
      sql(
        `delete from public.public_read_rate_windows where bucket = ${bucketOf("fallback", "unknown")};`,
      );
    },
  );
  await check(
    "RL-8 (pass 18h) counting never serializes one source's concurrent requests: while one request of a source holds its counter row in an open transaction (the read still running), a second request of the same source (same cf-connecting-ip, as parallel reads or NAT neighbours) completes under a 300 ms lock timeout, though counting into the held row itself waits (55P03 after 300 ms); both are counted once the first commits; five parallel requests of one source that each stay open 1.5 s after counting, each under a 1 s lock timeout, all succeed and are all counted",
    async () => {
      freshMinute(35);
      const address = "198.51.100.40";
      const headers = { "cf-connecting-ip": address };
      const holder = openSession("rl8-holder", [
        "begin;",
        ...sessionLines("anon", null, { headers }),
        READ,
      ]);
      const pid = await readySession("rl8-holder");
      // The holder's own counter row is held until it ends: counting into
      // the same row (as a single shared counter row would make every
      // request of the source do) waits, and here gives up after 300 ms.
      assert.equal(
        refused(
          `set local lock_timeout = '300ms'; insert into public.public_read_rate_windows as w (bucket, window_start, shard, hits) values (${bucketOf("direct", address)}, ${CURRENT_WINDOW}, ${Number(pid)}, 1) on conflict (bucket, window_start, shard) do update set hits = w.hits + 1;`,
        ),
        "55P03",
      );
      const second = impatientRequest("anon", headers);
      assert.equal(second.status, 0, second.stderr);
      assert.equal(bucketHits("direct", address), "1");
      const held = await holder.finish();
      assert.equal(held.status, 0, held.stderr);
      assert.equal(bucketHits("direct", address), "2");
      // Five parallel requests of one visitor through the website server.
      const parallelVisitor = visitor();
      const parallelHeaders = {
        "x-rosuno-site-key": world.siteKey,
        "x-rosuno-visitor": parallelVisitor,
        "cf-connecting-ip": "35.191.17.81",
      };
      const startedAt = Date.now();
      const sessions = [0, 1, 2, 3, 4].map((n) =>
        openSession(`rl8-parallel-${n}`, [
          "begin;",
          "set local lock_timeout = '1s';",
          ...sessionLines("anon", null, { headers: parallelHeaders }),
          READ,
          "select pg_sleep(1.5);",
        ]),
      );
      const results = await Promise.all(sessions.map((x) => x.finish()));
      const elapsed = Date.now() - startedAt;
      for (const result of results) {
        assert.equal(result.status, 0, result.stderr);
      }
      assert.equal(bucketHits("visitor", parallelVisitor), "5");
      return { second_request_ms: second.ms, five_parallel_ms: elapsed };
    },
  );
  await check(
    "RL-9 (pass 18h) pruning old windows never waits and never blocks a request: it removes at most 1000 rows of windows that ended more than five minutes ago per call (1500 planted: 1000, then 500, then 0), never a current or recent window; while another transaction prunes, a prune answers 0 at once and a public read completes under a 300 ms lock timeout; a stale row held by another transaction is skipped, not waited for",
    async () => {
      freshMinute(35);
      sql("delete from public.public_read_rate_windows;");
      plantStale("stale-batch", 1500);
      plantStale("recent", 3, 3);
      plantHits("direct", "current", 5);
      const prune = () =>
        sql("select public.public_read_rate_windows_prune();");
      // Another transaction is pruning (holding the advisory lock and the
      // rows it took).
      const pruner = openSession("rl9-pruner", [
        "begin;",
        "select public.public_read_rate_windows_prune();",
      ]);
      await readySession("rl9-pruner");
      const waitless = impatientRequest(
        "postgres",
        undefined,
        "select public.public_read_rate_windows_prune();",
      );
      assert.equal(waitless.status, 0, waitless.stderr);
      assert.equal(waitless.stdout.trim().split("\n").pop(), "0");
      const read = impatientRequest("anon", {
        "cf-connecting-ip": "198.51.100.50",
      });
      assert.equal(read.status, 0, read.stderr);
      const ended = await pruner.finish("rollback;");
      assert.equal(ended.status, 0, ended.stderr);
      assert.equal(staleRows("stale-batch"), "1500");
      assert.equal(prune(), "1000");
      assert.equal(prune(), "500");
      assert.equal(prune(), "0");
      assert.equal(staleRows("stale-batch"), "0");
      assert.equal(staleRows("recent"), "3");
      assert.equal(bucketHits("direct", "current"), "5");
      // A stale row another transaction holds is skipped.
      plantStale("stale-held", 3);
      const locker = openSession("rl9-locker", [
        "begin;",
        `select count(*) from (select 1 from public.public_read_rate_windows where bucket = ${bucketOf("direct", "stale-held")} and shard = 1 for update) as held;`,
      ]);
      await readySession("rl9-locker");
      const skipping = impatientRequest(
        "postgres",
        undefined,
        "select public.public_read_rate_windows_prune();",
      );
      assert.equal(skipping.status, 0, skipping.stderr);
      assert.equal(skipping.stdout.trim().split("\n").pop(), "2");
      const unlocked = await locker.finish();
      assert.equal(unlocked.status, 0, unlocked.stderr);
      assert.equal(prune(), "1");
      return {
        prune_while_pruning_ms: waitless.ms,
        read_while_pruning_ms: read.ms,
      };
    },
  );
  await check(
    "RL-10 (pass 18h) pruning runs automatically, with no schedule or manual step: about 1 in 50 admitted requests prunes, so 1000 ordinary public reads (each from its own address) remove every planted stale window",
    () => {
      freshMinute(30);
      plantStale("stale-auto", 50);
      assert.equal(staleRows("stale-auto"), "50");
      const lines = [];
      for (let i = 0; i < 1000; i += 1) {
        lines.push(
          "begin;",
          ...sessionLines("anon", null, {
            headers: {
              "cf-connecting-ip": `198.18.${Math.floor(i / 250)}.${i % 250}`,
            },
          }),
          READ,
          "commit;",
        );
      }
      const result = psql(`${lines.join("\n")}\n`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(staleRows("stale-auto"), "0");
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
    await recoveryCheckChecks();
    await replacementChecks();
    await rateLimitChecks();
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
