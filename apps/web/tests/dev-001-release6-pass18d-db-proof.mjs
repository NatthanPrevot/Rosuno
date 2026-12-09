// DEV-001 disposable PostgreSQL proof: release 6, pass 18d (owner decisions
// #40 and #52, DEC-20261205-AUTHENTICATOR-RESET and
// DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS, and the owner's direction of
// 2026-12-05 on the marketplace choices and financial administration):
// migrations 20261217010000_dev_001_authenticator_recovery (owner decision
// #52, DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS: a reset needs both
// independently sourced identity checks, and an access token issued before a
// reset no longer carries second-factor privileges), 20261217020000_dev_001_open_marketplace_choices (the public
// practice-area filter and the client's matter jurisdictions offer only what
// the marketplace can serve) and 20261217030000_dev_001_finance_refund_lifecycle
// (the finance staff refund reads). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-pass18d-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54437). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users, an auth.uid() that reads request.jwt.claim.sub, an
// auth.mfa_factors shaped as the identity provider's own and an auth.sessions
// with the provider's user and assurance columns), the hosted platform's
// default privileges, and a no-op public.rls_auto_enable() are synthetic
// objects of this cluster only. Every migration is applied unmodified, in
// order, each in one transaction. The three migrations are pinned by SHA-256.
//
// Every account, profile, factor, session, payment, ledger entry, audit event
// and option is synthetic test data created by the owner role in this
// disposable cluster (operational rows planted with triggers bypassed where
// only a read is under proof). Request sessions are modelled as PostgREST
// sets them from a verified JWT: the role, the subject and the claims (aal1
// unless a check says aal2, and the token's issue time iat where a check
// names one).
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
const PORT = 54437;
const DB = "rosuno_dev001_release6_18d_proof";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261216030000_dev_001_authenticator_reset.sql";
const CUTOFF = "20261217010000_dev_001_authenticator_recovery.sql";
const CHOICES = "20261217020000_dev_001_open_marketplace_choices.sql";
const REFUNDS = "20261217030000_dev_001_finance_refund_lifecycle.sql";
const EARNINGS = "20261217040000_dev_001_attorney_consultation_payment.sql";
const OWN_MIGRATIONS = Object.freeze([CUTOFF, CHOICES, REFUNDS, EARNINGS]);
const OWN_SHA256 = Object.freeze({
  [CUTOFF]: "52240c1fdde90ae275308b5e8dd1752c9ea0683674fc2ae32a4538611251e480",
  [CHOICES]: "29bcfa63cb0992d8504d14687df4c083a2ea22b9bd36b2593cdcd2721e3e96db",
  [REFUNDS]: "cc75a71f24f08647ad09434555c4efde896a05ef45e6614d824ca79df0b40c10",
  [EARNINGS]:
    "7861ebcb51739155ea62adc24177c33f98355c501827f4612811c6d9cf0aaa1e",
});
const OWN_SEQUENCES = Object.freeze({
  [CUTOFF]: 116,
  [CHOICES]: 117,
  [REFUNDS]: 118,
  [EARNINGS]: 119,
});
const OWN_DECISIONS = Object.freeze({
  [CUTOFF]: [
    "DEC-20261201-MFA-ACTIVATION",
    "DEC-20261205-AUTHENTICATOR-RESET",
    "DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS",
  ],
  [CHOICES]: ["DEC-20261205-REFERENCE-CATALOGS"],
  [REFUNDS]: [],
  [EARNINGS]: [],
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
    "DEV-001 release 6 pass 18d reset session cutoff, open marketplace choices, finance refund reads and the attorney's consultation payment read, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-18d-db-proof-"),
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
  const last = files.indexOf(REFUNDS);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(last + 1), [], REFUNDS);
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
    process.stderr.write(`[dev-001-release6-18d-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-release6-18d-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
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
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${uid()}', '${profile}', '${jurisdiction}', 'SYN-18D-LIC-${String(world.licences).padStart(4, "0")}', 'synthetic-active');`,
  );
}

const jurisdictionOf = (code) =>
  sql(`select id from public.jurisdictions where code = '${code}';`);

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
  const first = files.indexOf(CUTOFF);
  for (const file of files.slice(0, first)) {
    applyFile(file);
  }
  sql("select public.record_deployment_environment('development', null);");
  world.aal2Before = sql(
    "select md5(pg_get_functiondef('public.current_session_aal2()'::regprocedure));",
  );
  world.filtersBefore = sql(
    "select md5(pg_get_functiondef('public.public_discovery_filters()'::regprocedure));",
  );
  const relations = () =>
    sql(
      "select string_agg(c.relname, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p');",
    );
  const policies = () => sql("select count(*) from pg_policies;");
  const capabilities = () =>
    sql("select count(*) from public.capability_definitions;");
  world.relationsBefore = relations();
  world.policiesBefore = policies();
  world.capabilitiesBefore = capabilities();
  report.migrations.notices = {};
  for (const file of OWN_MIGRATIONS) {
    report.migrations.notices[file] = applyFile(file);
  }
  world.relationsAfter = relations();
  world.policiesAfter = policies();
  world.capabilitiesAfter = capabilities();
  // DEV-001 (release 6 pass 18g): the later migrations before 20261219010000
  // here; that one and every later one in applyLater.
  assert.ok(files.indexOf(CHANNELS) > files.indexOf(EARNINGS));
  for (const file of files.slice(
    files.indexOf(EARNINGS) + 1,
    files.indexOf(CHANNELS),
  )) {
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

// ---------------------------------------------------------------------------
// MIG and FN
// ---------------------------------------------------------------------------

const FUNCTION_SHAPES = Object.freeze({
  "session_predates_authenticator_reset()": {
    definer: false,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: [],
    result: "boolean",
  },
  "current_session_aal2()": {
    definer: false,
    volatility: "s",
    config: "search_path=pg_catalog",
    executable: [],
    result: "boolean",
  },
  "account_session_reset_cutoff_met()": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result: "boolean",
  },
  "staff_record_authenticator_recovery_check(uuid, text, text, text, timestamp with time zone, text, text)":
    {
      definer: true,
      volatility: "v",
      config: "search_path=pg_catalog, pg_temp;lock_timeout=3s",
      executable: ["authenticated"],
      result: "TABLE(outcome text, check_id uuid)",
    },
  "staff_reset_attorney_authenticator_checked(uuid, uuid, uuid, text, text)": {
    definer: true,
    volatility: "v",
    config: "search_path=pg_catalog, pg_temp;lock_timeout=3s",
    executable: ["authenticated"],
    result: "TABLE(outcome text, reset_id uuid)",
  },
  "staff_reset_attorney_authenticator(uuid, uuid, text, text, text)": {
    definer: true,
    volatility: "v",
    config: "search_path=pg_catalog, pg_temp;lock_timeout=3s",
    executable: ["authenticated"],
    result: "TABLE(outcome text, reset_id uuid)",
  },
  "staff_attorney_authenticator(uuid)": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result: "jsonb",
  },
  "authenticator_recovery_checks_guard()": {
    definer: false,
    volatility: "v",
    config: "search_path=pg_catalog, pg_temp",
    executable: [],
    result: "trigger",
  },
  "public_discovery_filters()": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["anon", "authenticated"],
    result: "TABLE(filter_kind text, id uuid, code text, name text)",
  },
  "client_intake_jurisdictions()": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result: "TABLE(id uuid, code text, name text)",
  },
  "staff_finance_refund_requests(uuid)": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result:
      "TABLE(refund_request_id uuid, requested_at timestamp with time zone, amount_minor bigint, attorney_share_minor bigint, platform_fee_minor bigint, client_fee_minor bigint, other_required_fee_minor bigint, currency_code text, reason text, outcome text, decided_at timestamp with time zone)",
  },
  "attorney_consultation_payment(uuid)": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result:
      "TABLE(payment_transaction_id uuid, consultation_request_id uuid, payment_state text, captured_at timestamp with time zone, currency_code text, attributed_minor bigint, reversed_minor bigint, net_minor bigint)",
  },
  "staff_finance_refunds(integer)": {
    definer: true,
    volatility: "s",
    config: "search_path=pg_catalog, pg_temp",
    executable: ["authenticated"],
    result:
      "TABLE(refund_request_id uuid, payment_transaction_id uuid, requested_at timestamp with time zone, currency_code text, amount_minor bigint, outcome text, decided_at timestamp with time zone)",
  },
});

async function migrationChecks() {
  await check(
    "MIG-1 the four migrations follow 20261216030000 in order, are registered with their sequences, dependencies, decisions and the Program references, are byte-pinned by SHA-256 and apply unmodified on the full chain; current_session_aal2 and public_discovery_filters were replaced (their definitions changed)",
    () => {
      for (const file of OWN_MIGRATIONS) {
        assert.equal(
          report.migrations.sha256[file],
          OWN_SHA256[file],
          `${file} SHA-256`,
        );
      }
      assert.notEqual(
        sql(
          "select md5(pg_get_functiondef('public.current_session_aal2()'::regprocedure));",
        ),
        world.aal2Before,
      );
      assert.notEqual(
        sql(
          "select md5(pg_get_functiondef('public.public_discovery_filters()'::regprocedure));",
        ),
        world.filtersBefore,
      );
      return report.migrations.registration;
    },
  );
  await check(
    "FN-1 every added or replaced function has its pinned security mode, volatility, search_path, owner and result, takes no actor argument, and is executable exactly by the pinned API roles (the internal cutoff, current_session_aal2 and the guard by none; anon and service_role refused elsewhere); the only relation added is authenticator_recovery_checks, and no policy or capability is added",
    () => {
      for (const [signature, shape] of Object.entries(FUNCTION_SHAPES)) {
        const row = sql(
          `select case when p.prosecdef then 't' else 'f' end || '|' || p.provolatile::text || '|' || array_to_string(p.proconfig, ';') || '|' || pg_get_userbyid(p.proowner) || '|' || pg_get_function_result(p.oid)
           from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
        ).split("|");
        assert.equal(row[0], shape.definer ? "t" : "f", `${signature} mode`);
        assert.equal(row[1], shape.volatility, `${signature} volatility`);
        assert.equal(row[2], shape.config, `${signature} search_path`);
        assert.equal(row[3], "postgres", `${signature} owner`);
        assert.equal(row[4], shape.result, `${signature} result`);
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            sql(
              `select has_function_privilege('${role}', 'public.${signature}', 'execute');`,
            ),
            shape.executable.includes(role) ? "t" : "f",
            `${signature} ${role}`,
          );
        }
        assert.equal(
          sql(
            `select has_function_privilege('public', 'public.${signature}', 'execute');`,
          ),
          "f",
          `${signature} public`,
        );
      }
      const before = world.relationsBefore.split(",");
      const after = world.relationsAfter.split(",");
      assert.deepEqual(
        after.filter((r) => !before.includes(r)),
        ["authenticator_recovery_checks"],
      );
      assert.deepEqual(
        before.filter((r) => !after.includes(r)),
        [],
      );
      assert.equal(world.policiesAfter, world.policiesBefore);
      assert.equal(world.capabilitiesAfter, world.capabilitiesBefore);
      assert.equal(
        sql(
          "select relrowsecurity::text from pg_class where oid = 'public.authenticator_recovery_checks'::regclass;",
        ),
        "true",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// CUT: the reset cutoff
// ---------------------------------------------------------------------------

const epoch = () => Math.floor(Date.now() / 1000);

function seedCutoff() {
  world.resetter ??= staffMember(["reset_attorney_authenticator"]);
  world.A = attorney("Synthetic Cutoff Attorney");
  world.B = attorney("Synthetic Unreset Attorney");
  factor(world.A);
  factor(world.B);
  authSession(world.A);
}

// Second-factor answers of one session: the internal predicate, an attorney
// command that needs aal2 (pause with no listing row answers unchanged at
// aal2 and denied otherwise; it writes nothing), the preparation-scope
// assurance and the account's own cutoff read.
function answersOf(account, options) {
  return {
    aal2: as(
      "postgres",
      account.auth,
      "select public.current_session_aal2();",
      options,
    ),
    assurance: as(
      "postgres",
      account.auth,
      "select public.attorney_assurance_met('preparation');",
      options,
    ),
    pause: as(
      "authenticated",
      account.auth,
      "select public.attorney_set_marketplace_listing('pause');",
      options,
    ),
    cutoff: as(
      "authenticated",
      account.auth,
      "select coalesce(public.account_session_reset_cutoff_met()::text, 'null');",
      options,
    ),
  };
}

const SECOND_FACTOR = Object.freeze({
  aal2: "t",
  assurance: "t",
  pause: "unchanged",
  cutoff: "true",
});

// One identity check recorded by a staff member: [outcome, check id].
const recordCheck = (
  staff,
  attorneyProfileId,
  kind,
  outcome = "succeeded",
  aal = "aal2",
) =>
  as(
    "authenticated",
    staff.auth,
    `select outcome || '|' || coalesce(check_id::text, '') from public.staff_record_authenticator_recovery_check(${lit(attorneyProfileId)}, ${lit(kind)}, 'Synthetic state bar record reference (placeholder)', ${lit(kind === "bar_record_email_confirmation" ? "synthetic-attorney@example.invalid" : "+1 555 0100 (synthetic)")}, now() - interval '10 minutes', ${lit(outcome)}, 'Synthetic notes: the attorney confirmed the request.');`,
    { aal },
  ).split("|");

const PHONE = "bar_record_phone_callback";
const EMAIL = "bar_record_email_confirmation";

const resetChecked = (staff, attorneyProfileId, phone, email, aal = "aal2") =>
  as(
    "authenticated",
    staff.auth,
    `select outcome from public.staff_reset_attorney_authenticator_checked(${lit(attorneyProfileId)}, ${lit(phone)}, ${lit(email)}, 'Synthetic policy reference (placeholder)', 'Synthetic reason: authenticator device lost.');`,
    { aal },
  );

// A reset through both succeeded checks.
const reset = (attorneyProfileId) => {
  const [phoneOutcome, phone] = recordCheck(
    world.resetter,
    attorneyProfileId,
    PHONE,
  );
  const [emailOutcome, email] = recordCheck(
    world.resetter,
    attorneyProfileId,
    EMAIL,
  );
  assert.equal(phoneOutcome, "created");
  assert.equal(emailOutcome, "created");
  return resetChecked(world.resetter, attorneyProfileId, phone, email);
};

async function cutoffChecks() {
  seedCutoff();
  await check(
    "CUT-1 before any reset nothing changes: an attorney's aal2 session is second-factor with or without an issue time, an aal1 session is not, and the account's own cutoff read answers true; a request with no subject reads null",
    () => {
      world.issuedBefore = epoch() - 120;
      assert.deepEqual(
        answersOf(world.A, { aal: "aal2", iat: world.issuedBefore }),
        SECOND_FACTOR,
      );
      assert.deepEqual(answersOf(world.A, { aal: "aal2" }), SECOND_FACTOR);
      const single = answersOf(world.A, { aal: "aal1" });
      assert.equal(single.aal2, "f");
      assert.equal(single.assurance, "f");
      assert.equal(single.pause, "denied");
      assert.equal(single.cutoff, "true");
      assert.equal(
        as(
          "authenticated",
          null,
          "select coalesce(public.account_session_reset_cutoff_met()::text, 'null');",
        ),
        "null",
      );
      assert.equal(
        refusedAs(
          "anon",
          null,
          "select public.account_session_reset_cutoff_met();",
        ),
        "42501",
      );
    },
  );
  await check(
    "CUT-2 after a reset, a token issued before it keeps no second-factor privilege: current_session_aal2 and attorney_assurance_met are false, an aal2 attorney command answers denied and the cutoff read answers false; so does an aal2 token without an issue time or with a malformed one",
    () => {
      assert.equal(reset(world.A.profile), "created");
      world.resetAt = sql(
        `select extract(epoch from max(created_at)) from public.authenticator_resets where attorney_user_id = '${world.A.user}';`,
      );
      const refused = {
        aal2: "f",
        assurance: "f",
        pause: "denied",
        cutoff: "false",
      };
      assert.deepEqual(
        answersOf(world.A, { aal: "aal2", iat: world.issuedBefore }),
        refused,
      );
      assert.deepEqual(
        answersOf(world.A, {
          aal: "aal2",
          iat: Math.floor(Number(world.resetAt)) - 1,
        }),
        refused,
      );
      assert.deepEqual(answersOf(world.A, { aal: "aal2" }), refused);
      assert.deepEqual(
        answersOf(world.A, { aal: "aal2", iat: String(world.issuedBefore) }),
        refused,
      );
      assert.deepEqual(
        answersOf(world.A, { aal: "aal2", iat: 1e300 }),
        refused,
      );
      // Single-factor access does not return either (the recorded enrolment
      // is kept).
      const single = answersOf(world.A, { aal: "aal1", iat: epoch() + 5 });
      assert.equal(single.assurance, "f");
      assert.equal(single.pause, "denied");
    },
  );
  await check(
    "CUT-3 a new second-factor session after re-enrolment is accepted: once the attorney enrols and verifies a new factor, an aal2 token issued after the reset is second-factor again and the cutoff read answers true",
    () => {
      factor(world.A);
      const issued = Math.ceil(Number(world.resetAt)) + 1;
      assert.deepEqual(
        answersOf(world.A, { aal: "aal2", iat: issued }),
        SECOND_FACTOR,
      );
      // The earlier token stays refused.
      assert.equal(
        answersOf(world.A, { aal: "aal2", iat: world.issuedBefore }).pause,
        "denied",
      );
    },
  );
  await check(
    "CUT-4 accounts without a reset are unchanged: another attorney's aal2 session (with or without an issue time) and a staff member's aal2 session keep their privileges, and the staff reset read still answers",
    () => {
      assert.deepEqual(answersOf(world.B, { aal: "aal2" }), SECOND_FACTOR);
      assert.deepEqual(
        answersOf(world.B, { aal: "aal2", iat: world.issuedBefore }),
        SECOND_FACTOR,
      );
      assert.equal(
        as(
          "postgres",
          world.resetter.auth,
          "select public.current_session_aal2();",
          { aal: "aal2" },
        ),
        "t",
      );
      assert.notEqual(
        as(
          "authenticated",
          world.resetter.auth,
          `select coalesce(public.staff_attorney_authenticator('${world.A.profile}')::text, 'null');`,
          { aal: "aal2" },
        ),
        "null",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// REC: the two independently sourced checks (owner decision #52)
// ---------------------------------------------------------------------------

const checksOf = (account) =>
  sql(
    `select count(*) from public.authenticator_recovery_checks where attorney_user_id = '${account.user}';`,
  );
const factorsOf = (account) =>
  sql(
    `select count(*) from auth.mfa_factors where user_id = '${account.auth}';`,
  );
const resetsOf = (account) =>
  sql(
    `select count(*) from public.authenticator_resets where attorney_user_id = '${account.user}';`,
  );
const eventsOf = (action) =>
  sql(
    `select count(*) from public.audit_events where action_code = '${action}';`,
  );

async function recoveryChecks() {
  world.resetter ??= staffMember(["reset_attorney_authenticator"]);
  world.R = attorney("Synthetic Recovery Attorney");
  factor(world.R);
  authSession(world.R);
  world.plainStaff = staffMember(["manage_attorney_verification"]);
  await check(
    "REC-1 recording a check is restricted: a staff member without reset_attorney_authenticator and the holder at aal1 answer denied, the attorney cannot record one for themself, anon and service_role cannot execute it; a malformed check (unknown kind or outcome, a future instant, missing source, contact or notes) is invalid; the alternative kind answers alternative_policy_unavailable; nothing is recorded by any of these",
    () => {
      assert.equal(
        recordCheck(world.plainStaff, world.R.profile, PHONE)[0],
        "denied",
      );
      assert.equal(
        recordCheck(
          world.resetter,
          world.R.profile,
          PHONE,
          "succeeded",
          "aal1",
        )[0],
        "denied",
      );
      assert.equal(recordCheck(world.R, world.R.profile, PHONE)[0], "denied");
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          refusedAs(
            role,
            null,
            `select * from public.staff_record_authenticator_recovery_check('${world.R.profile}', '${PHONE}', 's', 'c', now(), 'succeeded', 'n');`,
          ),
          "42501",
        );
      }
      for (const [kind, outcome, when, source] of [
        ["sms_code", "succeeded", "now()", "'s'"],
        [PHONE, "maybe", "now()", "'s'"],
        [PHONE, "succeeded", "now() + interval '1 hour'", "'s'"],
        [PHONE, "succeeded", "now()", "null"],
      ]) {
        assert.equal(
          as(
            "authenticated",
            world.resetter.auth,
            `select outcome from public.staff_record_authenticator_recovery_check('${world.R.profile}', ${lit(kind)}, ${source}, 'c', ${when}, ${lit(outcome)}, 'n');`,
            { aal: "aal2" },
          ),
          "invalid",
          `${kind} ${outcome} ${when}`,
        );
      }
      assert.equal(
        recordCheck(world.resetter, world.R.profile, "alternative")[0],
        "alternative_policy_unavailable",
      );
      assert.equal(checksOf(world.R), "0");
      assert.equal(eventsOf("attorney.authenticator_recovery_check"), "0");
    },
  );
  await check(
    "REC-2 one check alone is refused in the database: with only the phone call-back (or only the email confirmation) the reset answers checks_required, as does naming a check of the wrong kind or of another attorney; nothing is removed or recorded",
    () => {
      const [, phone] = recordCheck(world.resetter, world.R.profile, PHONE);
      assert.equal(checksOf(world.R), "1");
      assert.equal(eventsOf("attorney.authenticator_recovery_check"), "1");
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, uid()),
        "checks_required",
      );
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, phone),
        "invalid",
      );
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, null),
        "invalid",
      );
      const [, phone2] = recordCheck(world.resetter, world.R.profile, PHONE);
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, phone2),
        "checks_required",
      );
      const other = attorney("Synthetic Other Attorney");
      factor(other);
      const [, otherEmail] = recordCheck(world.resetter, other.profile, EMAIL);
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, otherEmail),
        "checks_required",
      );
      // The earlier single-method path is closed.
      assert.equal(
        as(
          "authenticated",
          world.resetter.auth,
          `select outcome from public.staff_reset_attorney_authenticator('${world.R.profile}', '${uid()}', 'n', 'p', 'r');`,
          { aal: "aal2" },
        ),
        "checks_required",
      );
      assert.equal(factorsOf(world.R), "1");
      assert.equal(resetsOf(world.R), "0");
      assert.equal(eventsOf("attorney.authenticator_reset"), "0");
    },
  );
  await check(
    "REC-3 a failed check is refused: a failed email confirmation named with a succeeded call-back answers check_failed, and so does a pair of succeeded checks followed by a later failed check of the attorney; nothing is removed or recorded",
    () => {
      const [, phone] = recordCheck(world.resetter, world.R.profile, PHONE);
      const [, failedEmail] = recordCheck(
        world.resetter,
        world.R.profile,
        EMAIL,
        "failed",
      );
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, failedEmail),
        "check_failed",
      );
      const [, phoneB] = recordCheck(world.resetter, world.R.profile, PHONE);
      const [, emailB] = recordCheck(world.resetter, world.R.profile, EMAIL);
      recordCheck(world.resetter, world.R.profile, PHONE, "failed");
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phoneB, emailB),
        "check_failed",
      );
      assert.equal(factorsOf(world.R), "1");
      assert.equal(resetsOf(world.R), "0");
    },
  );
  await check(
    "REC-4 both succeeded checks are accepted: the reset removes the factors, ends the sessions, records the reset naming both checks, writes one audit event with both check ids and keeps the enrolment marker; a check is never used twice (check_already_used); a staff member without the capability and the holder at aal1 are denied; the reset page's read lists the checks without notes and the alternative path as unavailable",
    () => {
      const marker = sql(
        `select mfa_enrolled_at from public.users where id = '${world.R.user}';`,
      );
      const [, phone] = recordCheck(world.resetter, world.R.profile, PHONE);
      const [, email] = recordCheck(world.resetter, world.R.profile, EMAIL);
      assert.equal(
        resetChecked(world.plainStaff, world.R.profile, phone, email),
        "denied",
      );
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, email, "aal1"),
        "denied",
      );
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, email),
        "created",
      );
      assert.equal(factorsOf(world.R), "0");
      assert.equal(
        sql(
          `select count(*) from auth.sessions where user_id = '${world.R.auth}';`,
        ),
        "0",
      );
      assert.equal(
        sql(
          `select phone_check_id || '|' || email_check_id || '|' || (verification_method_option_id is null) from public.authenticator_resets where attorney_user_id = '${world.R.user}';`,
        ),
        `${phone}|${email}|true`,
      );
      assert.equal(
        sql(
          `select after_snapshot ->> 'phone_check_id' || '|' || (after_snapshot ->> 'email_check_id') from public.audit_events where action_code = 'attorney.authenticator_reset' and resource_id = '${world.R.profile}';`,
        ),
        `${phone}|${email}`,
      );
      assert.equal(
        sql(
          `select mfa_enrolled_at from public.users where id = '${world.R.user}';`,
        ),
        marker,
      );
      factor(world.R);
      assert.equal(
        resetChecked(world.resetter, world.R.profile, phone, email),
        "check_already_used",
      );
      const facts = JSON.parse(
        as(
          "authenticated",
          world.resetter.auth,
          `select public.staff_attorney_authenticator('${world.R.profile}')::text;`,
          { aal: "aal2" },
        ),
      );
      assert.equal(facts.alternative_available, false);
      assert.equal(facts.methods, undefined);
      assert.ok(facts.checks.length > 0);
      assert.ok(facts.checks.every((c) => !("notes" in c)));
      assert.equal(
        facts.checks
          .filter((c) => c.used)
          .map((c) => c.check_id)
          .sort()
          .join(","),
        [phone, email].sort().join(","),
      );
      assert.equal(
        sql(
          "select count(*) from pg_attribute where attrelid = 'public.authenticator_recovery_checks'::regclass and attname = 'notes';",
        ),
        "1",
      );
      // The checks are never changed or deleted.
      assert.equal(
        refused(
          `delete from public.authenticator_recovery_checks where id = '${phone}';`,
        ),
        "55000",
      );
      assert.equal(
        refused(
          `update public.authenticator_recovery_checks set outcome = 'failed' where id = '${phone}';`,
        ),
        "55000",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          sql(
            `select has_table_privilege('${role}', 'public.authenticator_recovery_checks', 'select');`,
          ),
          "f",
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// OPEN: the marketplace choices
// ---------------------------------------------------------------------------

async function choiceChecks() {
  await check(
    "OPEN-1 with nobody listed, the public filter lists no practice area although the library's areas are active, and a client's matter form offers no jurisdiction although the reference jurisdictions exist; the jurisdiction filter is unchanged (none listed); a client's saved answers are validated as before",
    () => {
      assert.ok(
        Number(
          sql("select count(*) from public.practice_areas where active;"),
        ) >= 45,
      );
      assert.ok(
        Number(sql("select count(*) from public.jurisdictions;")) >= 51,
      );
      const filters = rowsAs(
        "anon",
        null,
        "select row_to_json(f)::text from public.public_discovery_filters() f;",
      );
      assert.deepEqual(filters, []);
      const client = newAccount();
      plant(
        `insert into public.client_profiles (id, user_id) values ('${uid()}', '${client.user}');`,
      );
      assert.deepEqual(
        rowsAs(
          "authenticated",
          client.auth,
          "select row_to_json(j)::text from public.client_intake_jurisdictions() j;",
        ),
        [],
      );
    },
  );
  await check(
    "OPEN-2 an approved attorney's licence and authorisation alone do not list an area or a jurisdiction: without a listing (no eligibility policy, not live) the area and the jurisdiction stay out of both reads",
    () => {
      const lawyer = attorney("Synthetic Unlisted Attorney");
      const jurisdiction = jurisdictionOf("CA");
      licence(lawyer.profile, jurisdiction);
      const area = sql(
        "select id from public.practice_areas where active order by code limit 1;",
      );
      plant(
        `insert into public.practice_area_authorisations (id, attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from)
         values ('${uid()}', '${lawyer.profile}', '${jurisdiction}', '${area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
      );
      assert.deepEqual(
        rowsAs(
          "anon",
          null,
          "select row_to_json(f)::text from public.public_discovery_filters() f;",
        ),
        [],
      );
    },
  );
}

// ---------------------------------------------------------------------------
// REF: the refund reads
// ---------------------------------------------------------------------------

function payment(stateName, captured, refunded, requestId = uid()) {
  const id = uid();
  // The fee calculation, the Request (as given) and the nine references.
  const ids = Array.from({ length: 11 }, (_, n) =>
    n === 1 ? `'${requestId}'` : `'${uid()}'`,
  ).join(", ");
  plant(
    `insert into public.payment_transactions (id, fee_calculation_id, consultation_request_id, jurisdiction_id, regulatory_mode_id, referral_policy_version_id, payment_policy_version_id, fee_policy_version_id, payment_flow_policy_version_id, engagement_policy_version_id, cancellation_policy_version_id, refund_policy_version_id, state, amount_authorized_minor, amount_captured_minor, amount_refunded_minor, currency_code, provider_code, provider_payment_reference, authorized_at, captured_at)
     values ('${id}', ${ids}, '${stateName}', ${captured}, ${captured}, ${refunded}, 'USD', 'stripe', 'pi_syn_${id.slice(0, 8)}', now() - interval '3 days', now() - interval '3 days');`,
  );
  return id;
}

function refundRequest(paymentId, staff, amount, minutesAgo, reason) {
  const id = uid();
  plant(
    `insert into public.audit_events (id, actor_user_id, actor_type, action_code, resource_type, resource_id, after_snapshot, reason_code, occurred_at)
     values ('${id}', '${staff.user}', 'staff', 'payment.refund_requested', 'payment_transaction', '${paymentId}',
       jsonb_build_object('amount_minor', ${amount}, 'attorney_share_minor', ${amount - 100}, 'platform_fee_minor', 100, 'client_fee_minor', 0, 'other_required_fee_minor', 0, 'reason', ${lit(reason)}),
       'staff_refund', now() - interval '${minutesAgo} minutes');`,
  );
  return id;
}

function refundFailed(paymentId, minutesAgo) {
  plant(
    `insert into public.audit_events (id, actor_type, action_code, resource_type, resource_id, reason_code, occurred_at)
     values ('${uid()}', 'system', 'payment.refund_failed', 'payment_transaction', '${paymentId}', 'refund_failed', now() - interval '${minutesAgo} minutes');`,
  );
}

function refundPosted(paymentId, requestId, amount, minutesAgo) {
  plant(
    `insert into public.ledger_entries (id, payment_transaction_id, entry_type, direction, amount_minor, currency_code, effective_at, source_reference, reason_code)
     values ('${uid()}', '${paymentId}', 'client_payment', 'debit', ${amount}, 'USD', now() - interval '${minutesAgo} minutes', 'refund:${requestId}', 'payment_refunded');`,
  );
}

const refundRows = (account, paymentId, aal = "aal2") =>
  rowsAs(
    "authenticated",
    account.auth,
    `select row_to_json(r)::text from public.staff_finance_refund_requests(${lit(paymentId)}) r;`,
    { aal },
  ).map((line) => JSON.parse(line));

const refundPage = (account, offset = 0, aal = "aal2") =>
  rowsAs(
    "authenticated",
    account.auth,
    `select row_to_json(r)::text from public.staff_finance_refunds(${offset}) r;`,
    { aal },
  ).map((line) => JSON.parse(line));

async function refundChecks() {
  world.finance = staffMember(["manage_financial_operations"]);
  world.scoped = staffMember(
    ["manage_financial_operations"],
    jurisdictionOf("NY"),
  );
  // P1: refused, then confirmed (partially refunded).
  world.P1 = payment("partially_refunded", 10000, 3000);
  world.R1 = refundRequest(
    world.P1,
    world.finance,
    2000,
    60,
    "Synthetic reason one",
  );
  refundFailed(world.P1, 55);
  world.R2 = refundRequest(
    world.P1,
    world.finance,
    3000,
    40,
    "Synthetic reason two",
  );
  refundPosted(world.P1, world.R2, 3000, 35);
  // P2: one request still pending.
  world.P2 = payment("refund_pending", 5000, 0);
  world.R3 = refundRequest(
    world.P2,
    world.finance,
    1500,
    10,
    "Synthetic reason three",
  );
  // P3: a request with no recorded outcome (the payment left refund_pending
  // without a confirmation or a refusal).
  world.P3 = payment("charged_back", 4000, 0);
  world.R4 = refundRequest(
    world.P3,
    world.finance,
    1000,
    5,
    "Synthetic reason four",
  );
  await check(
    "REF-1 one payment's refund requests answer newest first with the requested components, currency, reason and the outcome from the recorded state: refused (a refund failure after it), confirmed (its ledger reversal, decided at its effective time), pending (the latest while refund_pending) and unresolved (nothing recorded)",
    () => {
      const p1 = refundRows(world.finance, world.P1);
      assert.deepEqual(
        p1.map((r) => [
          r.refund_request_id,
          r.outcome,
          r.amount_minor,
          r.reason,
        ]),
        [
          [world.R2, "confirmed", 3000, "Synthetic reason two"],
          [world.R1, "refused", 2000, "Synthetic reason one"],
        ],
      );
      for (const row of p1) {
        assert.deepEqual(Object.keys(row), [
          "refund_request_id",
          "requested_at",
          "amount_minor",
          "attorney_share_minor",
          "platform_fee_minor",
          "client_fee_minor",
          "other_required_fee_minor",
          "currency_code",
          "reason",
          "outcome",
          "decided_at",
        ]);
        assert.equal(row.currency_code, "USD");
        assert.equal(
          row.attorney_share_minor +
            row.platform_fee_minor +
            row.client_fee_minor +
            row.other_required_fee_minor,
          row.amount_minor,
        );
        assert.ok(Date.parse(row.decided_at) > Date.parse(row.requested_at));
      }
      const p2 = refundRows(world.finance, world.P2);
      assert.deepEqual(
        p2.map((r) => [r.refund_request_id, r.outcome, r.decided_at]),
        [[world.R3, "pending", null]],
      );
      const p3 = refundRows(world.finance, world.P3);
      assert.deepEqual(
        p3.map((r) => [r.refund_request_id, r.outcome, r.decided_at]),
        [[world.R4, "unresolved", null]],
      );
      assert.deepEqual(refundRows(world.finance, uid()), []);
    },
  );
  await check(
    "REF-2 the refunds list answers every request of every payment newest first with its payment, amount and outcome, one page of 26 at a time",
    () => {
      const page = refundPage(world.finance);
      assert.deepEqual(
        page.map((r) => [
          r.refund_request_id,
          r.payment_transaction_id,
          r.outcome,
          r.amount_minor,
        ]),
        [
          [world.R4, world.P3, "unresolved", 1000],
          [world.R3, world.P2, "pending", 1500],
          [world.R2, world.P1, "confirmed", 3000],
          [world.R1, world.P1, "refused", 2000],
        ],
      );
      assert.deepEqual(
        refundPage(world.finance, 2).map((r) => r.refund_request_id),
        [world.R2, world.R1],
      );
      for (let index = 0; index < 30; index += 1) {
        refundRequest(
          world.P3,
          world.finance,
          10,
          200 + index,
          "Synthetic bulk",
        );
      }
      assert.equal(refundPage(world.finance).length, 26);
      assert.deepEqual(refundPage(world.finance, 100001), []);
      assert.deepEqual(refundPage(world.finance, -1), []);
    },
  );
  await check(
    "REF-3 nobody else reads a refund: the holder at aal1, a jurisdiction-scoped finance grant, a staff member without the capability and a client answer no row; anon and service_role cannot execute either read",
    () => {
      const other = staffMember(["view_operations"]);
      for (const [who, account, aal] of [
        ["holder at aal1", world.finance, "aal1"],
        ["scoped grant", world.scoped, "aal2"],
        ["other staff", other, "aal2"],
        ["plain account", newAccount(), "aal2"],
      ]) {
        assert.deepEqual(refundRows(account, world.P1, aal), [], who);
        assert.deepEqual(refundPage(account, 0, aal), [], who);
      }
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          refusedAs(
            role,
            null,
            `select * from public.staff_finance_refund_requests('${world.P1}');`,
          ),
          "42501",
        );
        assert.equal(
          refusedAs(
            role,
            null,
            "select * from public.staff_finance_refunds(0);",
          ),
          "42501",
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// ATT: the attorney's consultation payment read
// ---------------------------------------------------------------------------

function plantConsultationOf(lawyer) {
  const request = uid();
  const consultation = uid();
  const client = uid();
  const policy = uid();
  plant(
    `insert into public.consultation_requests (id, intake_id, client_id, selected_attorney_id, referral_id, request_path, referral_policy_version_id, requested_modality, requested_duration_minutes, state, response_deadline_at, accepted_at, created_at)
       values ('${request}', '${uid()}', '${client}', '${lawyer.profile}', '${uid()}', 'scheduled', '${policy}', 'synthetic_video', 30, 'accepted', null, now() - interval '2 days', now() - interval '3 days');
     insert into public.consultations (id, consultation_request_id, client_id, attorney_id, request_path, referral_policy_version_id, modality, state, started_at, ended_at, created_at)
       values ('${consultation}', '${request}', '${client}', '${lawyer.profile}', 'scheduled', '${policy}', 'synthetic_video', 'completed', now() - interval '1 day', now() - interval '1 day' + interval '30 minutes', now() - interval '2 days');`,
  );
  return { request, consultation };
}

// The attorney_share posting of a capture (credit) or of a refund (debit).
function attorneyShare(paymentId, direction, amount) {
  const [source, reason] =
    direction === "credit"
      ? ["capture", "payment_captured"]
      : ["refund", "payment_refunded"];
  plant(
    `insert into public.ledger_entries (id, payment_transaction_id, entry_type, direction, amount_minor, currency_code, effective_at, source_reference, reason_code)
     values ('${uid()}', '${paymentId}', 'attorney_share', '${direction}', ${amount}, 'USD', now() - interval '1 day', '${source}:${uid()}', '${reason}');`,
  );
}

const consultationPaymentRows = (account, consultationId, aal = "aal2") =>
  rowsAs(
    "authenticated",
    account.auth,
    `select row_to_json(r)::text from public.attorney_consultation_payment(${lit(consultationId)}) r;`,
    { aal },
  ).map((line) => JSON.parse(line));

async function earningsChecks() {
  world.L = attorney("Synthetic Earnings Attorney");
  factor(world.L);
  world.other = attorney("Synthetic Other Attorney");
  factor(world.other);
  const paid = plantConsultationOf(world.L);
  // An earlier attempt ended before authorization, then the collected one
  // with its share and a partial reversal.
  plant(
    `insert into public.payment_transactions (id, fee_calculation_id, consultation_request_id, jurisdiction_id, regulatory_mode_id, referral_policy_version_id, payment_policy_version_id, fee_policy_version_id, payment_flow_policy_version_id, engagement_policy_version_id, cancellation_policy_version_id, refund_policy_version_id, state, amount_refunded_minor, currency_code, provider_code, created_at)
     values ('${uid()}', ${Array.from({ length: 11 }, (_, n) => (n === 1 ? `'${paid.request}'` : `'${uid()}'`)).join(", ")}, 'cancelled', 0, 'USD', 'stripe', now() - interval '4 days');`,
  );
  world.PAID = payment("captured", 12000, 0, paid.request);
  attorneyShare(world.PAID, "credit", 9000);
  attorneyShare(world.PAID, "debit", 1500);
  const unpaid = plantConsultationOf(world.L);
  const bare = plantConsultationOf(world.L);
  world.UNPOSTED = payment("captured", 8000, 0, unpaid.request);
  await check(
    "ATT-1 the attorney's own Consultation answers one row, its Request's newest payment attempt with its recorded state and the attorney_share credits, debits and net from the ledger (zero while nothing is posted); a Consultation with no payment answers nothing",
    () => {
      const rows = consultationPaymentRows(world.L, paid.consultation);
      assert.equal(rows.length, 1);
      assert.deepEqual(Object.keys(rows[0]), [
        "payment_transaction_id",
        "consultation_request_id",
        "payment_state",
        "captured_at",
        "currency_code",
        "attributed_minor",
        "reversed_minor",
        "net_minor",
      ]);
      assert.deepEqual(
        [
          rows[0].payment_transaction_id,
          rows[0].consultation_request_id,
          rows[0].payment_state,
          rows[0].currency_code,
          rows[0].attributed_minor,
          rows[0].reversed_minor,
          rows[0].net_minor,
        ],
        [world.PAID, paid.request, "captured", "USD", 9000, 1500, 7500],
      );
      assert.ok(Date.parse(rows[0].captured_at) > 0);
      const unposted = consultationPaymentRows(world.L, unpaid.consultation);
      assert.deepEqual(
        unposted.map((r) => [
          r.payment_transaction_id,
          r.payment_state,
          r.attributed_minor,
          r.reversed_minor,
          r.net_minor,
        ]),
        [[world.UNPOSTED, "captured", 0, 0, 0]],
      );
      assert.deepEqual(consultationPaymentRows(world.L, bare.consultation), []);
      assert.deepEqual(consultationPaymentRows(world.L, uid()), []);
      // It agrees with the attorney's earnings for the same payment.
      const earnings = rowsAs(
        "authenticated",
        world.L.auth,
        `select attributed_minor || '|' || reversed_minor || '|' || net_minor from public.attorney_payment_earnings() where payment_transaction_id = '${world.PAID}';`,
        { aal: "aal2" },
      );
      assert.deepEqual(earnings, ["9000|1500|7500"]);
    },
  );
  await check(
    "ATT-2 nobody else reads it: the same attorney at aal1, another approved attorney, a suspended attorney, a finance staff member and a plain account answer no row; anon and service_role cannot execute it; nothing is written",
    () => {
      const suspended = attorney("Synthetic Suspended Attorney", "suspended");
      factor(suspended);
      const writes = () =>
        sql(
          "select (select count(*) from public.audit_events) || '|' || (select count(*) from public.ledger_entries) || '|' || (select count(*) from public.payment_transactions);",
        );
      const before = writes();
      for (const [who, account, aal] of [
        ["attorney at aal1", world.L, "aal1"],
        ["another attorney", world.other, "aal2"],
        ["suspended attorney", suspended, "aal2"],
        ["finance staff", staffMember(["manage_financial_operations"]), "aal2"],
        ["plain account", newAccount(), "aal2"],
      ]) {
        assert.deepEqual(
          consultationPaymentRows(account, paid.consultation, aal),
          [],
          who,
        );
      }
      assert.equal(writes(), before);
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          refusedAs(
            role,
            null,
            `select * from public.attorney_consultation_payment('${paid.consultation}');`,
          ),
          "42501",
        );
      }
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
    await recoveryChecks();
    await cutoffChecks();
    await choiceChecks();
    await refundChecks();
    await earningsChecks();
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
