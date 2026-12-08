// DEV-001 disposable PostgreSQL proof: the policy settings editor's mirror
// of the database's approval check (release 4, pass 15b).
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-policy-parameters-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54431). The roles anon,
// authenticated and service_role, the synthetic auth schema, the hosted
// platform's default privileges and a no-op public.rls_auto_enable() are
// synthetic objects of this cluster only. Every committed migration is
// applied unmodified, in order, each in one transaction. No migration is
// added by this pass; nothing is written to any table.
//
// The checks: the database's own policy_parameters_approvable answers each
// hand case (policy-parameter-cases.mjs, built from the development test
// definitions) as the case states, and answers every generated variant
// (each key, at any depth, removed, made null, a string, a negative,
// fractional or very large number, a list, a boolean, 0 or 1, and an
// unknown key added at each object) exactly as the application's mirror
// (policy-parameter-schemas.ts, parametersApprovable) does. The values are
// sent as the application sends them (JSON.stringify of the settings
// object). Every value is synthetic test data.
//
// The JSON report goes to stdout; exit 0 means PASS, 1 FAIL, 2 cleanup
// failure.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parametersApprovable } from "../src/application/policy-parameter-schemas.ts";
import { generatedCases, HAND_CASES } from "./policy-parameter-cases.mjs";

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54431;
const DB = "rosuno_dev001_policy_parameters_proof";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const LOG_PREFIX = "dev-001-policy-parameters-proof";
const TMP_PREFIX = "rosuno-dev-001-policy-parameters-db-proof-";
// Any jurisdiction id: the check only asks whether the scope has one.
const JURISDICTION = "00000000-0000-4000-8000-000000000001";

const report = {
  proof:
    "DEV-001 policy settings editor mirror parity disposable local PostgreSQL proof",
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

function sql(script, db = DB) {
  const result = run("psql", psqlArgs(db), script);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function lit(text) {
  return `'${String(text).replaceAll("'", "''")}'`;
}

const fixture = `
create database ${DB} template template0 encoding 'UTF8' locale 'C';
\\connect ${DB}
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
      "max_connections = 20",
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

function applyMigrations() {
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter(
      (f) =>
        f.endsWith(".sql") &&
        // PS-A7 step 2 (the completeness gate) is applied only by the consultation
        // timing proof: this proof's commitments predate it.
        !f.includes("_ps_a7_timing_configuration_step2_gate"),
    )
    .sort();
  sql(ROLES, "postgres");
  sql(fixture, "postgres");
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
        DB,
      ],
      fs.readFileSync(path.join(MIGRATIONS, file), "utf8"),
    );
    assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  }
  report.migrations.applied = files.length;
  report.migrations.newest = files[files.length - 1];
}

// ---------------------------------------------------------------------------
// The database's answers
// ---------------------------------------------------------------------------

// The database's own approval check for each case, in one statement.
function databaseAnswers(cases) {
  const answers = [];
  for (let at = 0; at < cases.length; at += 400) {
    const slice = cases.slice(at, at + 400);
    const rows = slice
      .map(
        (c, n) =>
          `(${at + n}, ${lit(c.type)}, ${c.scoped ? lit(JURISDICTION) : "null"}, ${lit(JSON.stringify(c.parameters))})`,
      )
      .join(",\n");
    const out = sql(
      `select c.n, public.policy_parameters_approvable(c.t, c.j::uuid, c.p::jsonb)
       from (values ${rows}) as c(n, t, j, p) order by c.n;`,
    );
    for (const line of out.split("\n")) {
      const [n, value] = line.split("|");
      answers[Number(n)] = value === "t";
    }
  }
  assert.equal(answers.length, cases.length);
  return answers;
}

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

async function checks() {
  await check(
    "P-1 the database's approval check answers each hand case as stated (every development test definition approvable)",
    () => {
      const answers = databaseAnswers(HAND_CASES);
      const wrong = HAND_CASES.filter((c, n) => answers[n] !== c.expected).map(
        (c) => c.name,
      );
      assert.deepEqual(wrong, []);
      return { cases: HAND_CASES.length };
    },
  );
  await check(
    "P-2 the application's mirror answers each hand case as the database does",
    () => {
      const wrong = HAND_CASES.filter(
        (c) =>
          parametersApprovable(c.type, c.scoped, c.parameters) !== c.expected,
      ).map((c) => c.name);
      assert.deepEqual(wrong, []);
      return { cases: HAND_CASES.length };
    },
  );
  await check(
    "P-3 every generated variant: the mirror and the database give the same answer",
    () => {
      const cases = generatedCases();
      const answers = databaseAnswers(cases);
      const differ = cases
        .filter(
          (c, n) =>
            parametersApprovable(c.type, c.scoped, c.parameters) !== answers[n],
        )
        .map((c) => c.name);
      assert.deepEqual(differ, []);
      return {
        cases: cases.length,
        approvable: answers.filter(Boolean).length,
        refused: answers.filter((a) => !a).length,
      };
    },
  );
  await check(
    "P-4 the check is still not executable by any request role (internal), and approval still calls it",
    () => {
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          sql(
            `select has_function_privilege('${role}', 'public.policy_parameters_approvable(text, uuid, jsonb)', 'execute');`,
          ),
          "f",
          role,
        );
      }
      const transition = sql(
        "select pg_get_functiondef('public.staff_transition_policy_version(uuid, timestamptz, text)'::regprocedure);",
      );
      assert.match(transition, /policy_parameters_approvable\(/);
      assert.match(transition, /'parameters_invalid'/);
    },
  );
}

async function main() {
  try {
    startCluster();
    applyMigrations();
    await checks();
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
