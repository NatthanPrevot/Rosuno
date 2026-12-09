// DEV-001 disposable PostgreSQL proof: release 5, pass 16a (the owner's
// directive of 2026-11-30): "Decline application", corrections after
// "Request changes", a licence added after approval, preparing the profile
// and fees before approval, the applicant's account for review staff, first
// and last names kept apart, and the jurisdiction's lifecycle state in
// listing, booking and Talk Now; with the multi-jurisdiction proof the
// directive asks for (an attorney licensed in two states, listed only where
// every rule holds). DEV-001 release 5, pass 16d (the owner's decision of
// 2026-12-01: a corrected licence may keep the same licence number, reviewed
// again, with the history kept): the sixth migration, pinned by SHA-256 and
// compared catalog to catalog on a copy of the inventory database, and the
// same-number correction (SN checks: the review, the history, withdrawn_at
// written once and never without its withdrawal, exclusivity between
// attorneys under concurrency, the key over claims not withdrawn, rejoin
// detection and the engine unchanged). DEV-001 release 5, pass 16d
// corrections (an independent review's H1 and L1): the sixth migration
// applied in one transaction to another copy of the inventory database that
// already holds synthetic licence withdrawals made through the real
// commands (the backfill), and the non-retryable refusal of a claim write
// under REPEATABLE READ or SERIALIZABLE.
// Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release5-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54432). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users with an email and an auth.uid() that reads
// request.jwt.claim.sub), the hosted platform's default privileges, and a
// no-op public.rls_auto_enable() are synthetic objects of this cluster only.
// Every migration is applied unmodified, in order, each in one transaction,
// to three databases: the main one (every migration; its environment is
// recorded as development), a base one that stops before the five release 5
// migrations, and an inventory one migrated exactly through them, so the
// catalog they leave can be compared with the catalog before them without
// any later migration's own objects. The five migrations are pinned by
// SHA-256.
//
// Configuration: every policy version is development configuration created by
// the owner role inside this disposable cluster (the synthetic eligibility,
// scheduling, referral, fee, bookability and payment parameters, the XTS test
// currency and the synthetic modality), as in the DEV-001 proofs whose
// fixtures this proof reuses. Every account, licence, evidence item,
// membership, offer, referral and capability grant is synthetic test data,
// never a product value. Findings on claims are recorded through the real
// staff command (staff_record_verification_finding) where the proof is about
// them; the listed attorneys' starting evidence is planted by the owner role
// as in the other DEV-001 proofs.
//
// Request sessions are modelled as PostgREST sets them from a verified JWT:
// request.jwt.claim.sub and the JSON request.jwt.claims (clients at aal1,
// attorneys and staff at aal2 unless a probe says otherwise); anonymous and
// service_role requests run without a subject.
//
// The JSON report goes to stdout; exit 0 means PASS, 1 FAIL, 2 cleanup
// failure.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertRegisteredLifecycle,
  assertTailThenRegistered,
} from "./migration-lifecycle.mjs";
import { bookingMatterSql } from "./booking-matter-fixture.mjs";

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
const PORT = 54432;
const DB = "rosuno_dev001_release5_proof";
const BASE_DB = "rosuno_dev001_release5_proof_base";
const INVENTORY_DB = "rosuno_dev001_release5_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261209010000_dev_001_attorney_listing_readiness.sql";
// The five release 5 migrations, in order, with their pinned bytes.
// DEV-001 (pass 16a corrections): the first four corrected in place (never
// applied anywhere), re-pinned to their new bytes.
const OWN_MIGRATIONS = Object.freeze([
  [
    "20261210010000_dev_001_application_decline.sql",
    "7c941684a6cd784135a236570a882a0ccd49f7754a20354be5a7fbbd85405a7b",
  ],
  [
    "20261210020000_dev_001_claim_corrections.sql",
    "77d9c49cab0ee597f6b6f8ca7f5c0001206f1b992c8d4459945a6528b46b6ddb",
  ],
  [
    "20261210030000_dev_001_prepare_and_add_licence.sql",
    "5a4b03b1feea415b7c593062770ab21b09315a951709a0d3807467648c2e9fe6",
  ],
  [
    "20261210040000_dev_001_jurisdiction_marketplace_states.sql",
    "979821448fd18719793e1a455d515a24b066cd5c2f04915e11540e33f3a52180",
  ],
  [
    "20261210050000_dev_001_account_names_and_staff_identity.sql",
    "98f3478f63f85cb733cdfecb80204c210b49b56cc3cd6785f79a6b79e1771722",
  ],
]);
const FIRST_SEQUENCE = 102;
// DEV-001 (pass 16d): the same-number correction migration, right after the
// five, with its pinned bytes and register sequence, and the database that
// is the inventory database plus exactly this migration.
const SAME_NUMBER_MIGRATION = Object.freeze([
  "20261211010000_dev_001_same_number_licence_correction.sql",
  "e3bc3af31f6b2763bc098a2119b2f617367ae7367e139f8537ea387ea941dd1a",
]);
const SAME_NUMBER_FILE = SAME_NUMBER_MIGRATION[0];
const SAME_NUMBER_SEQUENCE = 107;
const SAME_NUMBER_DB = "rosuno_dev001_release5_proof_16d";
// DEV-001 (pass 16d corrections): another copy of the inventory database,
// given synthetic licence withdrawals before the same-number migration.
const BACKFILL_DB = "rosuno_dev001_release5_proof_16d_backfill";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const LOG_PREFIX = "dev-001-release5-proof";
const TMP_PREFIX = "rosuno-dev-001-release5-db-proof-";

// The catalog the five migrations add (checked exactly by MIG-2).
const ADDED_FUNCTIONS = Object.freeze([
  "attorney_claim_withdrawal_integrity()",
  "attorney_flagged_claim_lock(uuid,text,uuid,timestamp with time zone)",
  "attorney_flagged_claim_withdraw(attorney_profiles,text,uuid,uuid)",
  "attorney_replace_flagged_insurance(uuid,timestamp with time zone,uuid,text,text,text,bigint,bigint,text,date,date)",
  "attorney_replace_flagged_license(uuid,timestamp with time zone,uuid,text,text,date,date)",
  "attorney_withdraw_flagged_claim(text,uuid,timestamp with time zone)",
  "jurisdiction_marketplace_closed(uuid)",
  "staff_attorney_account_identity(uuid)",
]);
// The existing functions replaced forward (their definitions change; their
// signatures, owners and privileges do not). DEV-001 (pass 16a corrections):
// and the two staff queue reads, the three withdrawn-claim helpers, the three
// client request reads, the practice-area standing and the listing readiness
// (dropped and created again with one more result column; its identity and
// privileges are unchanged).
const REPLACED_FUNCTIONS = Object.freeze([
  "attorney_consultation_offer_options()",
  "attorney_consultation_offers()",
  "attorney_listing_readiness()",
  "attorney_offer_allowed_currencies(uuid,timestamp with time zone)",
  "attorney_practice_area_standing()",
  "attorney_rejoin_detect(uuid)",
  "attorney_save_insurance_claim(uuid,timestamp with time zone,uuid,text,text,text,bigint,bigint,text,date,date)",
  "attorney_save_license_claim(uuid,timestamp with time zone,uuid,text,text,date,date)",
  "attorney_save_profile_details(text,text,text,text,integer)",
  "attorney_set_consultation_offer(text,integer,bigint,text)",
  "attorney_withdraw_consultation_offer(uuid)",
  "discovery_attorney_listed(uuid,uuid)",
  "discovery_jurisdiction_listed(uuid)",
  "discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint)",
  "practice_area_request_submit_check(practice_area_requests)",
  "public_attorney_profile(uuid,uuid)",
  "request_create(uuid,text,text,integer,timestamp with time zone,text)",
  "request_options(uuid)",
  "request_quote_preview(uuid,text,text,integer,timestamp with time zone)",
  "request_slot_starts(uuid,text,integer)",
  "staff_change_profile_stage(uuid,text,text,text)",
  "staff_practice_area_queue(text,integer)",
  "staff_queue_counts()",
  "staff_record_verification_finding(uuid,text,uuid,timestamp with time zone,text,text,text,timestamp with time zone,text,text,text,boolean,text,text,date)",
]);
// The API functions: executable by authenticated only.
const API_FUNCTIONS = Object.freeze([
  "attorney_replace_flagged_insurance(uuid,timestamp with time zone,uuid,text,text,text,bigint,bigint,text,date,date)",
  "attorney_replace_flagged_license(uuid,timestamp with time zone,uuid,text,text,date,date)",
  "attorney_withdraw_flagged_claim(text,uuid,timestamp with time zone)",
  "staff_attorney_account_identity(uuid)",
]);
const INTERNAL_FUNCTIONS = Object.freeze([
  "attorney_claim_withdrawal_integrity()",
  "attorney_flagged_claim_lock(uuid,text,uuid,timestamp with time zone)",
  "attorney_flagged_claim_withdraw(attorney_profiles,text,uuid,uuid)",
  "jurisdiction_marketplace_closed(uuid)",
]);

const report = {
  proof: "DEV-001 release 5 (pass 16a) disposable local PostgreSQL proof",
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

// DEV-001 (pass 16d corrections): the database the helpers address by
// default: the main one, except while a check works in another database of
// this cluster (inDatabase).
let target = DB;

function psql(script, db = target) {
  return run("psql", psqlArgs(db), script);
}

function sql(script, db = target) {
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
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

const OWN_FILES = OWN_MIGRATIONS.map(([file]) => file);

// Applies the files in order, each in one transaction; answers the notices of
// the release 5 migrations.
function applyMigrationsTo(db, files) {
  const notices = {};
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
    // DEV-001 (pass 16d): and the same-number correction migration.
    if (OWN_FILES.includes(file) || file === SAME_NUMBER_FILE) {
      notices[file] = [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map(
        (match) => match[1],
      );
    }
  }
  return notices;
}

// The migration set, its order and its registration.
function applyMigrations() {
  const files = migrationFiles();
  const first = files.indexOf(OWN_FILES[0]);
  assert.ok(first > 0, `${OWN_FILES[0]} is present`);
  assert.equal(files[first - 1], PREVIOUS_MIGRATION);
  assert.deepEqual(
    files.slice(first, first + OWN_FILES.length),
    [...OWN_FILES],
    "the five release 5 migrations follow one another",
  );
  const last = first + OWN_FILES.length - 1;
  report.migrations.sha256 = Object.fromEntries(
    OWN_FILES.map((file) => [
      file,
      sha256(fs.readFileSync(path.join(MIGRATIONS, file))),
    ]),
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
  const program = JSON.parse(
    fs.readFileSync(
      path.join(REPOSITORY_ROOT, "governance/work-items/index.json"),
      "utf8",
    ),
  ).work_items.find((item) => item.work_item_id === PROGRAM_WORK_ITEM);
  const lifecycles = [];
  let previous = PREVIOUS_MIGRATION.replace(/\.sql$/, "");
  OWN_FILES.forEach((file, index) => {
    const id = file.replace(/\.sql$/, "");
    const row = registered.find(
      (migration) => migration.artifact_path === `supabase/migrations/${file}`,
    );
    assert.ok(row, `${file} is registered`);
    assert.equal(row.migration_id, id);
    assert.equal(row.migration_kind, "product");
    assert.equal(row.sequence, FIRST_SEQUENCE + index);
    assert.deepEqual(row.depends_on, [previous]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    assert.ok(
      typeof row.rollback_plan === "string" && row.rollback_plan !== "",
    );
    assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
    lifecycles.push(assertRegisteredLifecycle(row));
    previous = id;
  });
  // DEV-001 (pass 16d): the same-number correction migration follows the
  // five, registered as the next sequence on the last of them.
  assert.equal(files[last + 1], SAME_NUMBER_FILE);
  report.migrations.sha256[SAME_NUMBER_FILE] = sha256(
    fs.readFileSync(path.join(MIGRATIONS, SAME_NUMBER_FILE)),
  );
  {
    const id = SAME_NUMBER_FILE.replace(/\.sql$/, "");
    const row = registered.find(
      (migration) =>
        migration.artifact_path === `supabase/migrations/${SAME_NUMBER_FILE}`,
    );
    assert.ok(row, `${SAME_NUMBER_FILE} is registered`);
    assert.equal(row.migration_id, id);
    assert.equal(row.migration_kind, "product");
    assert.equal(row.sequence, SAME_NUMBER_SEQUENCE);
    assert.deepEqual(row.depends_on, [previous]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    assert.ok(
      typeof row.rollback_plan === "string" && row.rollback_plan !== "",
    );
    assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
    lifecycles.push(assertRegisteredLifecycle(row));
  }
  // A later migration needs its register entry, not an edit of this proof.
  // DEV-001 (pass 16d): the same-number correction migration pinned
  // literally as the known tail.
  assertTailThenRegistered(
    files.slice(last + 1),
    [SAME_NUMBER_FILE],
    OWN_FILES.at(-1),
  );
  report.migrations.registration = {
    sequences: [FIRST_SEQUENCE, SAME_NUMBER_SEQUENCE],
    lifecycles,
    later: files.slice(last + 1),
  };
  sql(ROLES, "postgres");
  sql(fixtureFor(DB), "postgres");
  sql(fixtureFor(BASE_DB), "postgres");
  sql(fixtureFor(INVENTORY_DB), "postgres");
  // PS-A7 step 2 (the completeness gate) is applied only by the consultation
  // timing proof: this proof's synthetic jurisdictions are as they were when
  // its commitments were made, before the gate.
  report.migrations.notices = applyMigrationsTo(
    DB,
    files.filter(
      (file) => !file.includes("_ps_a7_timing_configuration_step2_gate"),
    ),
  );
  applyMigrationsTo(BASE_DB, files.slice(0, first));
  applyMigrationsTo(INVENTORY_DB, files.slice(0, last + 1));
  // DEV-001 (pass 16d): a copy of the inventory database (no session is
  // connected to it any more) plus exactly the same-number migration.
  sql(
    `create database ${SAME_NUMBER_DB} template ${INVENTORY_DB};`,
    "postgres",
  );
  // DEV-001 (pass 16d corrections): and another copy, which SN-7 gives
  // synthetic withdrawals before it applies the same-number migration.
  sql(`create database ${BACKFILL_DB} template ${INVENTORY_DB};`, "postgres");
  report.migrations.same_number_notices = applyMigrationsTo(SAME_NUMBER_DB, [
    SAME_NUMBER_FILE,
  ])[SAME_NUMBER_FILE];
  report.migrations.applied = files.length;
  report.migrations.base_applied = first;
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

// One catalog listing, for the before/after comparison.
const CATALOG = Object.freeze({
  relations:
    "select coalesce(string_agg(relkind::text || ':' || relname, E'\\n' order by relname), '') from pg_class where relnamespace = 'public'::regnamespace;",
  columns:
    "select coalesce(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), E'\\n' order by table_name, column_name), '') from information_schema.columns where table_schema = 'public';",
  constraints:
    "select coalesce(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), E'\\n' order by conrelid::regclass::text, conname), '') from pg_constraint where connamespace = 'public'::regnamespace;",
  indexes:
    "select coalesce(string_agg(indexname || ':' || indexdef, E'\\n' order by indexname), '') from pg_indexes where schemaname = 'public';",
  triggers:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname, E'\\n' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  policies:
    "select coalesce(string_agg(tablename || '.' || policyname || ':' || cmd, E'\\n' order by tablename, policyname), '') from pg_policies where schemaname = 'public';",
  types:
    "select coalesce(string_agg(typname, E'\\n' order by typname), '') from pg_type where typnamespace = 'public'::regnamespace;",
  policy_types:
    "select coalesce(string_agg(code, E'\\n' order by code), '') from public.policy_types;",
  capability_codes:
    "select coalesce(string_agg(capability_code, E'\\n' order by capability_code), '') from public.capability_definitions;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, E'\\n' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role');",
  default_privileges:
    "select coalesce(string_agg(defaclrole::regrole::text || ':' || defaclobjtype::text || ':' || array_to_string(defaclacl, ';'), E'\\n' order by defaclrole::regrole::text, defaclobjtype), '') from pg_default_acl;",
  functions: `select coalesce(string_agg(p.oid::regprocedure::text || ' => ' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ';'), ''), E'\\n' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');`,
});

// The entries of one listing in the inventory database that are not in the
// base database, and those that went away. DEV-001 (pass 16d): or between
// any two of the databases.
function delta(
  name,
  separator = "\n",
  beforeDb = BASE_DB,
  afterDb = INVENTORY_DB,
) {
  const before = new Set(sql(CATALOG[name], beforeDb).split(separator));
  const after = new Set(sql(CATALOG[name], afterDb).split(separator));
  return {
    added: [...after].filter((entry) => !before.has(entry) && entry !== ""),
    removed: [...before].filter((entry) => !after.has(entry) && entry !== ""),
  };
}

const executors = (signature) =>
  sql(
    `select coalesce(string_agg(r.rolname, ',' order by r.rolname), '') from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') and has_function_privilege(r.rolname, 'public.${signature}', 'execute');`,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the five release 5 migrations follow the listing readiness migration in order, their bytes are the pinned bytes, they are registered as sequences 102 to 106 (chained, the Program work item and decision, a rollback plan, a valid lifecycle) with every later migration registered, and they apply without notices",
    () => {
      for (const [file, digest] of OWN_MIGRATIONS) {
        assert.equal(report.migrations.sha256[file], digest, file);
        assert.deepEqual(report.migrations.notices[file], [], file);
      }
      return report.migrations.registration;
    },
  );

  await check(
    "MIG-2 the catalog they leave is the catalog before them plus exactly: the relation attorney_claim_withdrawals (its columns, primary key, four unique keys, two checks, five foreign keys, attorney index, guard and no-truncate triggers, select policy and select grant to authenticated), the users columns first_name and last_name with their three checks, the eight functions, and the twenty-four existing functions replaced forward (privileges unchanged); nothing removed, no other function changed, no type, policy type, capability code or default privilege beyond those",
    () => {
      const relations = delta("relations");
      assert.deepEqual(relations.removed, []);
      assert.deepEqual(relations.added.sort(), [
        "i:attorney_claim_withdrawals_attorney_idx",
        "i:attorney_claim_withdrawals_insurance_record_id_key",
        "i:attorney_claim_withdrawals_license_id_key",
        "i:attorney_claim_withdrawals_pkey",
        "i:attorney_claim_withdrawals_replacement_insurance_record_id_key",
        "i:attorney_claim_withdrawals_replacement_license_id_key",
        "r:attorney_claim_withdrawals",
      ]);
      const columns = delta("columns");
      assert.deepEqual(columns.removed, []);
      assert.deepEqual(columns.added.sort(), [
        "attorney_claim_withdrawals.attorney_id:uuid:NO:",
        "attorney_claim_withdrawals.created_at:timestamp with time zone:NO:statement_timestamp()",
        "attorney_claim_withdrawals.id:uuid:NO:gen_random_uuid()",
        "attorney_claim_withdrawals.insurance_record_id:uuid:YES:",
        "attorney_claim_withdrawals.license_id:uuid:YES:",
        "attorney_claim_withdrawals.replacement_insurance_record_id:uuid:YES:",
        "attorney_claim_withdrawals.replacement_license_id:uuid:YES:",
        "attorney_claim_withdrawals.withdrawn_at:timestamp with time zone:NO:",
        "users.first_name:text:YES:",
        "users.last_name:text:YES:",
      ]);
      const constraints = delta("constraints");
      assert.deepEqual(constraints.removed, []);
      assert.deepEqual(
        constraints.added.map((entry) => entry.split(":")[0]).sort(),
        [
          "attorney_claim_withdrawals.attorney_claim_withdrawals_attorney_id_fkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_insurance_record_id_fkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_insurance_record_id_key",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_license_id_fkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_license_id_key",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_pkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_replacement_check",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_replacement_insurance_record_id_fkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_replacement_insurance_record_id_key",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_replacement_license_id_fkey",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_replacement_license_id_key",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_subject_check",
          "users.users_first_name_check",
          "users.users_last_name_check",
          "users.users_name_parts_check",
        ],
      );
      assert.deepEqual(delta("indexes").removed, []);
      assert.deepEqual(delta("triggers"), {
        added: [
          "attorney_claim_withdrawals.attorney_claim_withdrawals_change_guard",
          "attorney_claim_withdrawals.attorney_claim_withdrawals_no_truncate",
        ],
        removed: [],
      });
      assert.deepEqual(delta("policies"), {
        added: [
          "attorney_claim_withdrawals.attorney_claim_withdrawals_select:SELECT",
        ],
        removed: [],
      });
      assert.deepEqual(delta("types"), {
        added: ["_attorney_claim_withdrawals", "attorney_claim_withdrawals"],
        removed: [],
      });
      assert.deepEqual(delta("table_grants"), {
        added: ["attorney_claim_withdrawals:authenticated:SELECT"],
        removed: [],
      });
      for (const name of [
        "policy_types",
        "capability_codes",
        "default_privileges",
      ]) {
        assert.equal(
          sql(CATALOG[name], BASE_DB),
          sql(CATALOG[name], INVENTORY_DB),
          name,
        );
      }
      const functions = (db) =>
        new Map(
          sql(CATALOG.functions, db)
            .split("\n")
            .map((entry) => {
              const at = entry.indexOf(" => ");
              return [entry.slice(0, at), entry.slice(at + 4)];
            }),
        );
      const before = functions(BASE_DB);
      const after = functions(INVENTORY_DB);
      assert.deepEqual(
        [...after.keys()].filter((name) => !before.has(name)).sort(),
        [...ADDED_FUNCTIONS],
      );
      assert.deepEqual(
        [...before.keys()].filter((name) => !after.has(name)),
        [],
      );
      const changed = [...before.keys()]
        .filter((name) => before.get(name) !== after.get(name))
        .sort();
      assert.deepEqual(changed, [...REPLACED_FUNCTIONS]);
      // Replaced forward: the privileges stay exactly as they were.
      for (const name of REPLACED_FUNCTIONS) {
        assert.equal(
          before.get(name).split(":")[1],
          after.get(name).split(":")[1],
          name,
        );
      }
      return { added: ADDED_FUNCTIONS, replaced: REPLACED_FUNCTIONS };
    },
  );

  await check(
    "MIG-3 every added function pins search_path pg_catalog, pg_temp; the four commands and reads are security definer, take no actor argument and are executable by authenticated only; the four internal helpers are executable by no API role; the replaced functions keep security definer or invoker as before and every comment begins with its program",
    () => {
      for (const signature of [...API_FUNCTIONS, ...INTERNAL_FUNCTIONS]) {
        const [config, definer] = sql(
          `select coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.prosecdef::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
        ).split("|");
        assert.equal(
          config.split(";")[0],
          "search_path=pg_catalog, pg_temp",
          signature,
        );
        assert.equal(
          definer,
          API_FUNCTIONS.includes(signature) ? "true" : "false",
          signature,
        );
        assert.equal(
          executors(signature),
          API_FUNCTIONS.includes(signature) ? "authenticated" : "",
          signature,
        );
        assert.equal(
          sql(
            `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${signature}'::regprocedure and a.grantee = 0)::text;`,
          ),
          "false",
          signature,
        );
        assert.match(
          sql(
            `select coalesce(obj_description('public.${signature}'::regprocedure, 'pg_proc'), '');`,
          ),
          /^DEV-001 release 5/,
          signature,
        );
        assert.doesNotMatch(
          sql(
            `select pg_get_function_identity_arguments('public.${signature}'::regprocedure);`,
          ),
          /actor|p_user|p_staff|reviewer/,
          signature,
        );
      }
      for (const signature of REPLACED_FUNCTIONS) {
        assert.equal(
          sql(
            `select p.prosecdef::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
            BASE_DB,
          ),
          sql(
            `select p.prosecdef::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
            INVENTORY_DB,
          ),
          signature,
        );
      }
    },
  );

  // DEV-001 (pass 16d).
  await check(
    "MIG-4 the same-number correction migration follows the five, its bytes are the pinned bytes, it is registered as sequence 107 on the last of them (the Program work item and decision, a rollback plan, a valid lifecycle) and applies without notices; the catalog it leaves is the inventory catalog plus exactly: the nullable column licenses.withdrawn_at, the partial unique index on (jurisdiction_id, license_number) where withdrawn_at is null and the plain index on the same columns in place of the P1 unique key, the guard, exclusivity and deferred withdrawal triggers (two of them constraint triggers), the three trigger functions (invoker guard; definer exclusivity and withdrawal check; search_path pinned; executable by no API role; comments of pass 16d) and the two functions replaced forward with their privileges and security mode; insurance_records keeps no unique key but its primary key; nothing else",
    () => {
      assert.equal(
        report.migrations.sha256[SAME_NUMBER_FILE],
        SAME_NUMBER_MIGRATION[1],
      );
      assert.deepEqual(report.migrations.notices[SAME_NUMBER_FILE], []);
      assert.deepEqual(report.migrations.same_number_notices, []);
      const between = (name) => delta(name, "\n", INVENTORY_DB, SAME_NUMBER_DB);
      assert.deepEqual(between("relations"), {
        added: [
          "i:licenses_jurisdiction_license_number_idx",
          "i:licenses_jurisdiction_license_number_unwithdrawn_key",
        ],
        removed: ["i:licenses_jurisdiction_id_license_number_key"],
      });
      assert.deepEqual(between("columns"), {
        added: ["licenses.withdrawn_at:timestamp with time zone:YES:"],
        removed: [],
      });
      assert.deepEqual(between("constraints"), {
        added: [
          "attorney_claim_withdrawals.attorney_claim_withdrawals_license_marked:TRIGGER DEFERRABLE INITIALLY DEFERRED",
          "licenses.licenses_withdrawal_recorded:TRIGGER DEFERRABLE INITIALLY DEFERRED",
        ],
        removed: [
          "licenses.licenses_jurisdiction_id_license_number_key:UNIQUE (jurisdiction_id, license_number)",
        ],
      });
      assert.deepEqual(between("indexes"), {
        added: [
          "licenses_jurisdiction_license_number_idx:CREATE INDEX licenses_jurisdiction_license_number_idx ON public.licenses USING btree (jurisdiction_id, license_number)",
          "licenses_jurisdiction_license_number_unwithdrawn_key:CREATE UNIQUE INDEX licenses_jurisdiction_license_number_unwithdrawn_key ON public.licenses USING btree (jurisdiction_id, license_number) WHERE (withdrawn_at IS NULL)",
        ],
        removed: [
          "licenses_jurisdiction_id_license_number_key:CREATE UNIQUE INDEX licenses_jurisdiction_id_license_number_key ON public.licenses USING btree (jurisdiction_id, license_number)",
        ],
      });
      assert.deepEqual(between("triggers"), {
        added: [
          "attorney_claim_withdrawals.attorney_claim_withdrawals_license_marked",
          "licenses.licenses_number_exclusivity",
          "licenses.licenses_withdrawal_guard",
          "licenses.licenses_withdrawal_recorded",
        ],
        removed: [],
      });
      assert.equal(
        sql(
          "select string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgdeferrable::text || ':' || t.tginitdeferred::text || ':' || t.tgfoid::regproc::text || ':' || coalesce(pg_get_triggerdef(t.oid), ''), E'\\n' order by t.tgname) from pg_trigger t where t.tgname in ('attorney_claim_withdrawals_license_marked', 'licenses_number_exclusivity', 'licenses_withdrawal_guard', 'licenses_withdrawal_recorded');",
          SAME_NUMBER_DB,
        ),
        [
          "attorney_claim_withdrawals_license_marked:5:true:true:license_withdrawal_recorded:CREATE CONSTRAINT TRIGGER attorney_claim_withdrawals_license_marked AFTER INSERT ON public.attorney_claim_withdrawals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.license_id IS NOT NULL)) EXECUTE FUNCTION license_withdrawal_recorded()",
          "licenses_number_exclusivity:23:false:false:license_number_exclusivity:CREATE TRIGGER licenses_number_exclusivity BEFORE INSERT OR UPDATE OF attorney_id, jurisdiction_id, license_number ON public.licenses FOR EACH ROW EXECUTE FUNCTION license_number_exclusivity()",
          "licenses_withdrawal_guard:23:false:false:license_withdrawal_guard:CREATE TRIGGER licenses_withdrawal_guard BEFORE INSERT OR UPDATE ON public.licenses FOR EACH ROW EXECUTE FUNCTION license_withdrawal_guard()",
          "licenses_withdrawal_recorded:17:true:true:license_withdrawal_recorded:CREATE CONSTRAINT TRIGGER licenses_withdrawal_recorded AFTER UPDATE OF withdrawn_at ON public.licenses DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.withdrawn_at IS NOT NULL)) EXECUTE FUNCTION license_withdrawal_recorded()",
        ].join("\n"),
      );
      for (const name of [
        "policies",
        "types",
        "table_grants",
        "policy_types",
        "capability_codes",
        "default_privileges",
      ]) {
        assert.equal(
          sql(CATALOG[name], INVENTORY_DB),
          sql(CATALOG[name], SAME_NUMBER_DB),
          name,
        );
      }
      // Insurance claims have no comparable key: only the primary key.
      assert.equal(
        sql(
          "select string_agg(indexrelid::regclass::text, ',' order by 1) from pg_index where indrelid = 'public.insurance_records'::regclass and indisunique;",
          SAME_NUMBER_DB,
        ),
        "insurance_records_pkey",
      );
      const functions = (db) =>
        new Map(
          sql(CATALOG.functions, db)
            .split("\n")
            .map((entry) => {
              const at = entry.indexOf(" => ");
              return [entry.slice(0, at), entry.slice(at + 4)];
            }),
        );
      const before = functions(INVENTORY_DB);
      const after = functions(SAME_NUMBER_DB);
      assert.deepEqual(
        [...after.keys()].filter((name) => !before.has(name)).sort(),
        [
          "license_number_exclusivity()",
          "license_withdrawal_guard()",
          "license_withdrawal_recorded()",
        ],
      );
      assert.deepEqual(
        [...before.keys()].filter((name) => !after.has(name)),
        [],
      );
      const replaced = [
        "attorney_flagged_claim_withdraw(attorney_profiles,text,uuid,uuid)",
        "attorney_replace_flagged_license(uuid,timestamp with time zone,uuid,text,text,date,date)",
      ];
      assert.deepEqual(
        [...before.keys()]
          .filter((name) => before.get(name) !== after.get(name))
          .sort(),
        replaced,
      );
      for (const name of replaced) {
        assert.equal(
          before.get(name).split(":")[1],
          after.get(name).split(":")[1],
          name,
        );
        for (const attribute of ["prosecdef", "provolatile", "proconfig"]) {
          const read = (db) =>
            sql(
              `select coalesce(${attribute}::text, '') from pg_proc where oid = 'public.${name}'::regprocedure;`,
              db,
            );
          assert.equal(read(INVENTORY_DB), read(SAME_NUMBER_DB), name);
        }
      }
      for (const [signature, definer] of [
        ["license_number_exclusivity()", "true"],
        ["license_withdrawal_guard()", "false"],
        ["license_withdrawal_recorded()", "true"],
      ]) {
        assert.equal(
          sql(
            `select coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.prosecdef::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
          ),
          `search_path=pg_catalog, pg_temp|${definer}`,
          signature,
        );
        assert.equal(executors(signature), "", signature);
        assert.equal(
          sql(
            `select exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.${signature}'::regprocedure and a.grantee = 0)::text;`,
          ),
          "false",
          signature,
        );
        assert.match(
          sql(
            `select coalesce(obj_description('public.${signature}'::regprocedure, 'pg_proc'), '');`,
          ),
          /^DEV-001 release 5 \(pass 16d; /,
          signature,
        );
      }
      return {
        added: [
          "license_number_exclusivity()",
          "license_withdrawal_guard()",
          "license_withdrawal_recorded()",
        ],
        replaced,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// Synthetic configuration and accounts (test data only; the DEV-001 proofs'
// own fixtures)
// ---------------------------------------------------------------------------

const world = { ordinals: new Map(), slot: 0 };
let accountNumber = 0;

function newAccount(accountState = "active") {
  accountNumber += 1;
  const auth = uid();
  const user = uid();
  const email = `synthetic-r5-${String(accountNumber).padStart(3, "0")}@synthetic.invalid`;
  sql(
    `insert into auth.users (id, email) values ('${auth}', '${email}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', '${accountState}');
     ${ENROLLED(user)}`,
  );
  return { auth, user, email };
}

function newJurisdiction(code, lifecycle = "unsupported") {
  const id = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', '${lifecycle}');`,
  );
  return id;
}

function policy(type, jurisdiction, parameters, mode = null) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', ${lit(type)}, ${lit(jurisdiction)}, ${lit(mode)}, ${lit(`synthetic-${type}-${id.slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
  return id;
}

const QUALIFYING = "synthetic-active";
const ELIGIBILITY = Object.freeze({
  schema: "rosuno.attorney_eligibility.v1",
  license: {
    qualifying_reported_statuses: [QUALIFYING],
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
  practice_area: { authorisation_required: true },
});

const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: 600,
  scheduled_request_response_window_seconds: 3600,
});

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

const FEE = Object.freeze({
  currency_code: "XTS",
  quote_validity_seconds: 900,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

const BEFORE = "before_attorney_decision";

// Every policy a jurisdiction needs for listing, Referrals and Requests,
// except (unless asked) the eligibility policy.
function configure(id, { eligibility = true } = {}) {
  if (eligibility) {
    policy("eligibility", id, ELIGIBILITY);
  }
  policy("scheduling", id, SCHEDULING);
  policy("referral", id, { outcome_codes: ["synthetic_closed"] });
  policy("fee", id, FEE);
  sql(
    `insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${id}', '${world.mode}', now() - interval '1 day', 'synthetic');`,
  );
  policy(
    "payment_flow",
    id,
    {
      instant: { authorization: BEFORE, capture: "at_attorney_acceptance" },
      scheduled: { authorization: BEFORE, capture: "at_attorney_acceptance" },
    },
    world.mode,
  );
  for (const type of ["payment", "engagement", "cancellation", "refund"]) {
    policy(type, id, {}, world.mode);
  }
}

let licenceNumber = 0;

// A licence row (owner fixture) with the qualifying reported status and one
// fresh matching evidence item recorded by the seed's staff account, unless
// evidence is false.
function licence(
  profile,
  jurisdiction,
  { evidence = true, status = QUALIFYING } = {},
) {
  licenceNumber += 1;
  const id = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${id}', '${profile}', '${jurisdiction}', 'SYN-R5-LIC-${String(licenceNumber).padStart(4, "0")}', ${lit(status)});`,
  );
  if (evidence) {
    const item = uid();
    sql(
      `insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${item}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${item}', '${id}');`,
    );
  }
  return id;
}

// DEV-001 release 6 staging fixes (P4, fixture robustness): the synthetic
// attorneys' availability zone, a whole-hour offset from UTC chosen when the
// proof starts so that local midnight, where one day's availability window
// ends and the next begins, falls about twelve hours from now. A Talk Now
// Request (now to now plus its length) or a slot starting near now is then
// inside one window whatever the hour the proof runs (with 'UTC' such
// fixtures crossed midnight shortly before 24:00 UTC and were refused as
// outside_availability), and slots on UTC whole and half hours never
// straddle a window's end. Every assertion is unchanged.
// (Etc/GMT names invert the sign: Etc/GMT-5 is five hours ahead of UTC.)
const AVAILABILITY_ZONE = (() => {
  const offset = 12 - new Date().getUTCHours();
  return offset === 0
    ? "UTC"
    : offset > 0
      ? `Etc/GMT-${offset}`
      : `Etc/GMT+${-offset}`;
})();

// An attorney (owner fixture): profile, licences, weekly hours, a Talk Now
// intent and an offer, as the DEV-001 proofs plant their listed attorneys.
function attorney({
  name,
  profileState = "approved",
  licences = [],
  ready = true,
}) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', ${lit(profileState)}, ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  const ids = licences.map(([jurisdiction, options]) =>
    licence(profile, jurisdiction, options),
  );
  if (ready) {
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      sql(
        `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
         values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
      );
    }
    const session = uid();
    sql(
      `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
       insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
         values ('${profile}', '${session}', now(), now() + interval '2 hours');
       insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS');`,
    );
  }
  return { ...account, profile, name, licences: ids };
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

function practiceArea(code, name) {
  const id = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${id}', ${lit(code)}, ${lit(name)}, true);`,
  );
  return id;
}

// A current authorised membership (owner fixture), as the DEV-001 proofs
// plant approved practice areas.
function authorise(who, jurisdiction, area) {
  sql(
    `insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${who.profile}', '${jurisdiction}', '${area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
  );
}

function newClient() {
  const account = newAccount();
  const client = uid();
  const intake = uid();
  sql(
    `insert into public.client_profiles (id, user_id) values ('${client}', '${account.user}');
     insert into public.intakes (id, client_id, state) values ('${intake}', '${client}', 'submitted');`,
  );
  return { ...account, client, intake };
}

// A Referral planted by the owner role exactly as referral_create leaves one
// (the talk-now proof's fixture): the attorney in the pool and presented,
// with its evaluations, so request_create's own rules decide.
function ownerReferral({ client, lawyer, jurisdiction, requestPath }) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (world.ordinals.get(client.intake) ?? 0) + 1;
  world.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  sql(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer.profile}', '${jurisdiction}', ${ordinal}, 'client_selected');
     ${bookingMatterSql(client.intake, lawyer.profile, jurisdiction)}
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer.profile}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer.profile}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer.profile}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer.profile}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

const DAY_MS = 86400000;
function nextSlot() {
  const n = world.slot;
  world.slot += 1;
  const midnight = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  return new Date(midnight + 2 * DAY_MS + n * 60 * 60000).toISOString();
}

const AAL1 = Object.freeze({ aal: "aal1" });
const asUser = (who, statement, options = {}) =>
  as("authenticated", who.auth, statement, options);
const asClient = (client, statement) => asUser(client, statement, AAL1);

// A Request through request_create from an owner Referral: its line
// (outcome|request|problem).
function requestLine(lawyer, jurisdiction, requestPath) {
  return requestMade(lawyer, jurisdiction, requestPath).line;
}

// The same, with the client who made it (DEV-001 release 6 staging fixes,
// CORRECTIONS-SPEC item 21: one Talk Now at a time per attorney, so a Talk
// Now created only as a control is withdrawn by its client afterwards).
function requestMade(lawyer, jurisdiction, requestPath) {
  const client = newClient();
  const referral = ownerReferral({ client, lawyer, jurisdiction, requestPath });
  const slot = requestPath === "scheduled" ? nextSlot() : null;
  const line = asClient(
    client,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
  );
  return { client, line };
}

const withdrawMade = (made) =>
  asClient(
    made.client,
    `select outcome from public.request_withdraw(${lit(made.line.split("|")[1])}::uuid);`,
  );

// A Referral through referral_create by a new client: its outcome.
function referralOutcome(lawyer, jurisdiction, requestPath) {
  const client = newClient();
  // DEV-001 release 6 staging fixes (D-B): a matching legal matter.
  sql(bookingMatterSql(client.intake, lawyer.profile, jurisdiction));
  return asClient(
    client,
    `select outcome from public.referral_create(${lit(client.intake)}, ${lit(lawyer.profile)}, ${lit(jurisdiction)}, null, ${lit(requestPath)}, 'any', 1);`,
  );
}

const listed = (who, jurisdiction) =>
  sql(
    `select public.discovery_attorney_listed('${who.profile}', '${jurisdiction}')::text;`,
  ) === "true";

const publicJurisdictions = (who) => {
  const text = as(
    "anon",
    null,
    `select coalesce((select jurisdictions::text from public.public_attorney_profile('${who.profile}', null)), '[]');`,
  );
  return JSON.parse(text).map((j) => j.id);
};

const directory = (jurisdiction, area = null) =>
  rowsAs(
    "anon",
    null,
    `select attorney_id::text from public.public_attorney_directory(${lit(jurisdiction)}, ${lit(area)}, 'any', 1);`,
  );

const setLifecycle = (jurisdiction, lifecycle) =>
  sql(
    `update public.jurisdictions set lifecycle_state = ${lit(lifecycle)} where id = '${jurisdiction}';`,
  );

const count = (table, where = "true") =>
  Number(sql(`select count(*) from public.${table} where ${where};`));

function seed() {
  world.staff = newAccount();
  world.grantor = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.grantor.user}', 'active');`,
  );
  world.mode = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${world.mode}', 'SYN_R5_MARKETPLACE', 'Synthetic marketplace', 'synthetic');`,
  );
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, {
    permitted_durations_minutes: [30, 60],
    permitted_modalities: ["synthetic_video"],
  });
  world.A = newJurisdiction("SYN_R5_A");
  world.B = newJurisdiction("SYN_R5_B");
  world.C = newJurisdiction("SYN_R5_C");
  configure(world.A);
  // B starts unconfigured for eligibility (no eligibility policy).
  configure(world.B, { eligibility: false });
  configure(world.C);
  world.area = practiceArea("syn_r5_area", "Synthetic Release Five Matters");
  world.verifier = staffWith(["manage_attorney_verification", null]);
  world.scopedVerifier = staffWith(["manage_attorney_verification", world.C]);
  world.plainStaff = staffWith();
  world.client = newClient();
  // Ann: approved, licensed in A and B, verified in both, a practice area
  // approved in A only.
  world.ann = attorney({
    name: "Ann Synthetic",
    licences: [[world.A], [world.B]],
  });
  authorise(world.ann, world.A, world.area);
}

// ---------------------------------------------------------------------------
// MJ: the multi-jurisdiction proof
// ---------------------------------------------------------------------------

async function jurisdictionChecks() {
  await check(
    "MJ-1 an attorney licensed in A and B, eligible in A (verified licence, the policy, an approved practice area there) and unconfigured in B (no eligibility policy), is listed in A only: discovery_attorney_listed, the directory, the practice-area filter, the public profile's jurisdictions, the jurisdiction filter and the attorney's own listing readiness all agree; B lists nobody",
    () => {
      const { ann, A, B } = world;
      assert.equal(listed(ann, A), true);
      assert.equal(listed(ann, B), false);
      assert.deepEqual(directory(A), [ann.profile]);
      assert.deepEqual(directory(A, world.area), [ann.profile]);
      assert.deepEqual(directory(B), []);
      assert.deepEqual(publicJurisdictions(ann), [A]);
      assert.equal(
        sql(`select public.discovery_jurisdiction_listed('${A}')::text;`),
        "true",
      );
      assert.equal(
        sql(`select public.discovery_jurisdiction_listed('${B}')::text;`),
        "false",
      );
      const readiness = rowsAs(
        "authenticated",
        ann.auth,
        "select jurisdiction_id::text || '|' || listed::text from public.attorney_listing_readiness();",
      ).sort();
      assert.deepEqual(readiness, [`${A}|true`, `${B}|false`].sort());
    },
  );

  await check(
    "MJ-2 booking and Talk Now for a matter in B are refused while B is unconfigured: referral_create presents nobody there (not_available, scheduled and instant), and a Referral planted there anyway reaches request_create, which refuses it at its fresh eligibility (not_available, not_eligible) for both paths; the same calls in A create the Referral and the Request",
    () => {
      const { ann, A, B } = world;
      for (const path of ["instant", "scheduled"]) {
        assert.equal(referralOutcome(ann, B, path), "not_available", path);
        assert.equal(referralOutcome(ann, A, path), "created", path);
        assert.equal(
          requestLine(ann, B, path).replace(/\|[0-9a-f-]{36}\|/, "|id|"),
          "not_available||not_eligible",
          path,
        );
      }
      const made = requestMade(ann, A, "instant");
      const control = made.line.split("|");
      assert.equal(control[0], "created", control.join("|"));
      // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 21): the
      // control Talk Now is withdrawn, so ann is free for the next one.
      assert.equal(withdrawMade(made), "withdrawn");
    },
  );

  await check(
    "MJ-3 with B's eligibility policy in force and the licence verified, B on the waitlist, suspended or restricted still lists nobody and closes booking and Talk Now: not listed, no public jurisdiction, an empty directory, referral_create not_available, and request_create from an earlier Referral not_available with the problem jurisdiction_closed (both paths); A stays listed and bookable throughout",
    () => {
      const { ann, A, B } = world;
      world.policyB = policy("eligibility", B, ELIGIBILITY);
      for (const lifecycle of ["waitlist", "suspended", "restricted"]) {
        setLifecycle(B, lifecycle);
        assert.equal(listed(ann, B), false, lifecycle);
        assert.deepEqual(directory(B), [], lifecycle);
        assert.deepEqual(publicJurisdictions(ann), [A], lifecycle);
        assert.equal(
          sql(`select public.discovery_jurisdiction_listed('${B}')::text;`),
          "false",
          lifecycle,
        );
        for (const path of ["instant", "scheduled"]) {
          assert.equal(
            referralOutcome(ann, B, path),
            "not_available",
            `${lifecycle} ${path}`,
          );
          assert.equal(
            requestLine(ann, B, path),
            "not_available||jurisdiction_closed",
            `${lifecycle} ${path}`,
          );
        }
        // The engine still answers eligible there: the state alone closes it.
        assert.equal(
          sql(
            `select public.eligibility_assessment('${ann.profile}', '${B}', null, clock_timestamp()) ->> 'result';`,
          ),
          "eligible",
          lifecycle,
        );
        assert.equal(listed(ann, A), true, lifecycle);
        assert.deepEqual(directory(A), [ann.profile], lifecycle);
      }
    },
  );

  await check(
    "MJ-4 once B is open again (unsupported, staged or ready: live is not required) with the licence verified and a practice area approved there, the attorney is listed in B too, the practice-area filter shows them there, and a Referral and a Talk Now Request are created there",
    () => {
      const { ann, A, B } = world;
      authorise(ann, B, world.area);
      // live needs an explicit launch authorization (an existing guard), so
      // the open states proven here are the others: none of them is live.
      for (const lifecycle of ["staged", "ready", "unsupported"]) {
        setLifecycle(B, lifecycle);
        assert.equal(listed(ann, B), true, lifecycle);
        assert.deepEqual(directory(B, world.area), [ann.profile], lifecycle);
        assert.deepEqual(
          publicJurisdictions(ann).sort(),
          [A, B].sort(),
          lifecycle,
        );
      }
      assert.equal(referralOutcome(ann, B, "instant"), "created");
      assert.equal(requestLine(ann, B, "instant").split("|")[0], "created");
    },
  );

  await check(
    // DEV-001 (pass 16a corrections, M1): the approved attorney's revision of
    // the claim before staff check it is now applied (the applicant stage's
    // own rule); once checked it is locked (proven in P16-M1).
    "MJ-5 an approved attorney adds a licence in C after approval (corrected once before review staff check it, and an under-review attorney still can't add one): their listing in A is unchanged, they are not listed in C until review staff verify it (the real finding, accepted for an approved profile) and a practice area is approved there; insurance can be added after approval the same way",
    () => {
      const { A, C } = world;
      const bob = attorney({ name: "Bob Synthetic", licences: [[A]] });
      authorise(bob, A, world.area);
      assert.equal(listed(bob, A), true);
      const SAVE = (number, id = null, version = null) =>
        `select public.attorney_save_license_claim(${lit(id)}::uuid, ${lit(version)}::timestamptz, '${C}', ${lit(number)}, null, null, null);`;
      assert.equal(asUser(bob, SAVE("SYN-R5-BOB-C")), "applied");
      const added = JSON.parse(
        sql(
          `select row_to_json(l)::text from public.licenses l where attorney_id = '${bob.profile}' and jurisdiction_id = '${C}';`,
        ),
      );
      assert.equal(added.reported_status, null);
      // DEV-001: a typo fixed before the claim is checked.
      assert.equal(
        asUser(bob, SAVE("SYN-R5-BOB-C2", added.id, added.updated_at)),
        "applied",
      );
      Object.assign(
        added,
        JSON.parse(
          sql(
            `select row_to_json(l)::text from public.licenses l where id = '${added.id}';`,
          ),
        ),
      );
      assert.equal(added.license_number, "SYN-R5-BOB-C2");
      assert.equal(listed(bob, A), true);
      assert.equal(listed(bob, C), false);
      assert.deepEqual(
        directory(A).sort(),
        [world.ann.profile, bob.profile].sort(),
      );
      assert.equal(
        asUser(
          bob,
          `select public.attorney_save_insurance_claim(null, null, '${C}', 'Synthetic Carrier', null, null, null, null, null, current_date - 1, current_date + 365);`,
        ),
        "applied",
      );
      // The real staff finding (an approved profile's record) verifies it.
      assert.equal(
        asUser(
          world.verifier,
          `select public.staff_record_verification_finding(null, 'license', '${added.id}', ${lit(added.updated_at)}::timestamptz, 'synthetic register', null, 'synthetic entry', now() - interval '5 minutes', 'synthetic lookup', 'synthetic evidence', null, false, ${lit(QUALIFYING)}, null, null);`,
        ),
        "applied",
      );
      assert.equal(listed(bob, C), true);
      authorise(bob, C, world.area);
      assert.deepEqual(directory(C, world.area), [bob.profile]);
      assert.equal(listed(bob, A), true);
      // An under-review attorney adds nothing.
      const pen = attorney({
        name: "Pen Synthetic",
        profileState: "under_review",
        licences: [[A]],
        ready: false,
      });
      assert.equal(asUser(pen, SAVE("SYN-R5-PEN-C")), "locked");
      world.bob = bob;
    },
  );
}

// ---------------------------------------------------------------------------
// DEC: Decline application
// ---------------------------------------------------------------------------

const DECLINE = (who, message, note = null) =>
  `select public.staff_change_profile_stage('${who.profile}', 'decline', ${lit(message)}, ${lit(note)});`;
const stageOf = (who) =>
  sql(
    `select profile_state from public.attorney_profiles where id = '${who.profile}';`,
  );

async function declineChecks() {
  await check(
    "DEC-1 staff holding the global verification grant at aal2 decline an application under review with a required message (1 to 1000 characters) and an optional staff note (at most 500): the profile is removed, the audit event records the reason staff_review_decline, the stages, the message and the note, and the applicant's application_status_changed Notification links to the application status page; a malformed call, another stage, the reviewer's own profile, aal1, a scoped or no grant and anon or service_role are refused and change nothing",
    () => {
      const dana = attorney({
        name: "Dana Synthetic",
        profileState: "under_review",
        licences: [[world.A]],
        ready: false,
      });
      const before = count("audit_events");
      for (const [message, note] of [
        [null, null],
        ["", null],
        [" padded", null],
        ["x".repeat(1001), null],
        ["Fine.", "y".repeat(501)],
      ]) {
        assert.equal(
          asUser(world.verifier, DECLINE(dana, message, note)),
          "invalid",
        );
      }
      for (const [who, options, label] of [
        [world.verifier, AAL1, "aal1"],
        [world.scopedVerifier, {}, "scoped grant"],
        [world.plainStaff, {}, "no grant"],
        [dana, {}, "the applicant"],
      ]) {
        assert.equal(
          asUser(who, DECLINE(dana, "Synthetic message."), options),
          "denied",
          label,
        );
      }
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          as(role, null, DECLINE(dana, "Synthetic message.")),
          "ERROR 42501",
        );
      }
      assert.equal(count("audit_events"), before);
      assert.equal(stageOf(dana), "under_review");
      // The reviewer's own Attorney Profile is never decided by them.
      const both = staffWith(["manage_attorney_verification", null]);
      const own = uid();
      sql(
        `insert into public.attorney_profiles (id, user_id, profile_state, display_name) values ('${own}', '${both.user}', 'under_review', 'Own Synthetic'); ${LIVE(both.user)}`,
      );
      assert.equal(
        asUser(both, DECLINE({ profile: own }, "Synthetic message.")),
        "denied",
      );
      // Another stage is locked.
      const approved = attorney({
        name: "Eve Synthetic",
        licences: [[world.A]],
        ready: false,
      });
      const applicant = attorney({
        name: "Fay Synthetic",
        profileState: "applicant",
        licences: [[world.A]],
        ready: false,
      });
      for (const who of [approved, applicant]) {
        assert.equal(
          asUser(world.verifier, DECLINE(who, "Synthetic message.")),
          "locked",
        );
      }
      const message =
        "Synthetic: the licence could not be matched.\nPlease contact support.";
      assert.equal(
        asUser(world.verifier, DECLINE(dana, message, "Synthetic staff note.")),
        "applied",
      );
      assert.equal(stageOf(dana), "removed");
      const audit = JSON.parse(
        sql(
          `select row_to_json(a)::text from public.audit_events a where resource_type = 'attorney_profile' and resource_id = '${dana.profile}' order by occurred_at desc limit 1;`,
        ),
      );
      assert.equal(audit.action_code, "attorney_profile_state_changed");
      assert.equal(audit.reason_code, "staff_review_decline");
      assert.equal(audit.actor_user_id, world.verifier.user);
      assert.equal(audit.actor_type, "staff");
      assert.deepEqual(audit.before_snapshot, {
        profile_state: "under_review",
      });
      assert.deepEqual(audit.after_snapshot, {
        profile_state: "removed",
        message_to_applicant: message,
        staff_note: "Synthetic staff note.",
      });
      assert.ok(
        count(
          "notifications",
          `recipient_user_id = '${dana.user}' and notification_type = 'application_status_changed' and source_event_id = '${audit.id}'`,
        ) >= 1,
      );
      const link = sql(
        `select public.notification_link_path(n) from public.notifications n where n.recipient_user_id = '${dana.user}' and n.source_event_id = '${audit.id}' limit 1;`,
      );
      assert.equal(link, "/attorney/application");
      // A second decline of the same profile is locked.
      assert.equal(asUser(world.verifier, DECLINE(dana, "Again.")), "locked");
      world.dana = dana;
    },
  );

  await check(
    "DEC-2 a decline is final: the removed profile is approved, returned, declined, reinstated or submitted by no one, the applicant's claim, detail and offer writes are refused, and it is listed nowhere; its claims, evidence and audit events stay as they were",
    () => {
      const dana = world.dana;
      const claims = sql(
        `select md5(string_agg(row_to_json(l)::text, ',' order by id)) from public.licenses l where attorney_id = '${dana.profile}';`,
      );
      for (const intent of [
        "approve",
        "request_information",
        "decline",
        "suspend",
      ]) {
        const message =
          intent === "request_information" || intent === "decline"
            ? "'Synthetic.'"
            : "null";
        assert.equal(
          asUser(
            world.verifier,
            `select public.staff_change_profile_stage('${dana.profile}', '${intent}', ${message}, null);`,
          ),
          "locked",
          intent,
        );
      }
      assert.equal(
        asUser(
          world.verifier,
          `select public.staff_change_attorney_lifecycle('${dana.profile}', 'reinstate', 'Synthetic note.');`,
        ),
        "locked",
      );
      assert.equal(
        asUser(dana, "select public.attorney_submit_application();"),
        "denied",
      );
      assert.equal(
        asUser(
          dana,
          "select public.attorney_save_profile_details('applicant', 'Dana Synthetic', null, null, 7);",
        ),
        "denied",
      );
      assert.equal(
        asUser(
          dana,
          `select public.attorney_save_license_claim(null, null, '${world.C}', 'SYN-R5-DANA-2', null, null, null);`,
        ),
        "denied",
      );
      assert.equal(
        asUser(
          dana,
          "select outcome from public.attorney_set_consultation_offer('synthetic_video', 30, 5000, 'XTS');",
        ),
        "denied",
      );
      assert.equal(listed(dana, world.A), false);
      assert.equal(
        sql(
          `select md5(string_agg(row_to_json(l)::text, ',' order by id)) from public.licenses l where attorney_id = '${dana.profile}';`,
        ),
        claims,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// COR: corrections after Request changes
// ---------------------------------------------------------------------------

const FINDING = (kind, record, version, discrepancy, status = null) =>
  `select public.staff_record_verification_finding(null, '${kind}', '${record}', ${lit(version)}::timestamptz, 'synthetic register', null, 'synthetic entry', now() - interval '5 minutes', 'synthetic lookup', 'synthetic finding', null, ${discrepancy}, ${lit(status)}, null, null);`;
const versionOf = (table, id) =>
  sql(
    `select to_json(updated_at)::text from public.${table} where id = '${id}';`,
  ).replaceAll('"', "");
const rowOf = (table, id) =>
  sql(`select row_to_json(t)::text from public.${table} t where id = '${id}';`);
const WITHDRAW = (kind, id, version) =>
  `select public.attorney_withdraw_flagged_claim('${kind}', ${lit(id)}::uuid, ${lit(version)}::timestamptz);`;
const REPLACE_LICENCE = (id, version, jurisdiction, number) =>
  `select public.attorney_replace_flagged_license(${lit(id)}::uuid, ${lit(version)}::timestamptz, '${jurisdiction}', ${lit(number)}, 'Synthetic type', null, null);`;
const REPLACE_INSURANCE = (id, version, jurisdiction) =>
  `select public.attorney_replace_flagged_insurance(${lit(id)}::uuid, ${lit(version)}::timestamptz, '${jurisdiction}', 'Synthetic Corrected Carrier', 'SYN-POL-2', null, null, null, null, current_date - 1, current_date + 365);`;

async function correctionChecks() {
  await check(
    "COR-1 after review staff flag a licence and an insurance claim (the real finding records a discrepancy) and return the application, the applicant withdraws the flagged policy and replaces the flagged licence with a corrected one: the flagged claims and every evidence item stay byte-identical, one immutable withdrawal row names each (and the replacement), the new licence and both withdrawals are audited, and the application goes back to review; a claim that is not flagged, already withdrawn, another's, at another version, at another stage, at aal1 or a duplicate licence number is refused and changes nothing",
    () => {
      const { A, verifier } = world;
      const cora = attorney({
        name: "Cora Synthetic",
        profileState: "under_review",
        licences: [
          [A, { evidence: false, status: null }],
          [A, { evidence: false, status: null }],
        ],
        ready: false,
      });
      const [flagged, matching] = cora.licences;
      // Another applicant (planted before the evidence is fingerprinted).
      const gil = attorney({
        name: "Gil Synthetic",
        profileState: "applicant",
        licences: [[A]],
        ready: false,
      });
      const policyId = uid();
      sql(
        `insert into public.insurance_records (id, attorney_id, jurisdiction_id, carrier_name, coverage_from, coverage_until) values ('${policyId}', '${cora.profile}', '${A}', 'Synthetic Carrier', current_date - 30, current_date + 300);`,
      );
      assert.equal(
        asUser(
          verifier,
          FINDING("license", flagged, versionOf("licenses", flagged), true),
        ),
        "applied",
      );
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "license",
            matching,
            versionOf("licenses", matching),
            false,
            QUALIFYING,
          ),
        ),
        "applied",
      );
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "insurance",
            policyId,
            versionOf("insurance_records", policyId),
            true,
          ),
        ),
        "applied",
      );
      // Under review nothing can be corrected yet.
      assert.equal(
        asUser(
          cora,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
        ),
        "locked",
      );
      assert.equal(
        asUser(
          verifier,
          `select public.staff_change_profile_stage('${cora.profile}', 'request_information', 'Synthetic: please correct the flagged items.', null);`,
        ),
        "applied",
      );
      const evidence = sql(
        "select md5(string_agg(row_to_json(e)::text, ',' order by id)) from public.verification_evidence e;",
      );
      const subjects = count("verification_evidence_subjects");
      // DEV-001 (pass 16d): the flagged claim is not withdrawn yet.
      const flaggedRow = rowOf("licenses", flagged);
      assert.equal(JSON.parse(flaggedRow).withdrawn_at, null);
      const policyRow = rowOf("insurance_records", policyId);
      const writes = count("audit_events");
      // Refusals: not flagged, wrong version, another's, aal1, anon.
      assert.equal(
        asUser(
          cora,
          WITHDRAW("license", matching, versionOf("licenses", matching)),
        ),
        "locked",
      );
      assert.equal(
        asUser(cora, WITHDRAW("license", flagged, "2000-01-01T00:00:00Z")),
        "conflict",
      );
      // Another applicant's withdrawal of this claim is denied; an approved
      // attorney's is locked by their own stage first.
      assert.equal(
        asUser(
          gil,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
        ),
        "denied",
      );
      assert.equal(
        asUser(
          world.ann,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
        ),
        "locked",
      );
      assert.equal(
        asUser(
          cora,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
          AAL1,
        ),
        "denied",
      );
      assert.equal(
        as(
          "anon",
          null,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
        ),
        "ERROR 42501",
      );
      assert.equal(
        asUser(
          cora,
          WITHDRAW("discipline", flagged, versionOf("licenses", flagged)),
        ),
        "invalid",
      );
      // A duplicate licence number (the P1 unique key; DEV-001 pass 16d: over
      // the claims not withdrawn, as the matching claim is) is a conflict and
      // writes nothing at all.
      const taken = sql(
        `select license_number from public.licenses where id = '${matching}';`,
      );
      assert.equal(
        asUser(
          cora,
          REPLACE_LICENCE(flagged, versionOf("licenses", flagged), A, taken),
        ),
        "conflict",
      );
      assert.equal(count("audit_events"), writes);
      assert.equal(count("attorney_claim_withdrawals"), 0);
      // The withdrawal of the flagged policy.
      assert.equal(
        asUser(
          cora,
          WITHDRAW(
            "insurance",
            policyId,
            versionOf("insurance_records", policyId),
          ),
        ),
        "applied",
      );
      // The replacement of the flagged licence.
      assert.equal(
        asUser(
          cora,
          REPLACE_LICENCE(
            flagged,
            versionOf("licenses", flagged),
            A,
            "SYN-R5-CORRECTED-1",
          ),
        ),
        "applied",
      );
      // DEV-001 (pass 16d): the flagged claim is byte-identical but for its
      // withdrawal marker, which is the withdrawal row's instant (checked
      // below); its version (updated_at) is unchanged.
      const { withdrawn_at: flaggedWithdrawnAt, ...flaggedAfter } = JSON.parse(
        rowOf("licenses", flagged),
      );
      const { withdrawn_at: flaggedBefore, ...flaggedUnchanged } =
        JSON.parse(flaggedRow);
      assert.equal(flaggedBefore, null);
      assert.deepEqual(flaggedAfter, flaggedUnchanged);
      assert.equal(rowOf("insurance_records", policyId), policyRow);
      assert.equal(
        sql(
          "select md5(string_agg(row_to_json(e)::text, ',' order by id)) from public.verification_evidence e;",
        ),
        evidence,
      );
      assert.equal(count("verification_evidence_subjects"), subjects);
      const corrected = sql(
        `select id from public.licenses where attorney_id = '${cora.profile}' and license_number = 'SYN-R5-CORRECTED-1';`,
      );
      assert.ok(corrected);
      const withdrawals = rowsAs(
        "authenticated",
        cora.auth,
        "select row_to_json(w)::text from public.attorney_claim_withdrawals w order by withdrawn_at;",
      ).map((line) => JSON.parse(line));
      assert.deepEqual(
        withdrawals.map((w) => [
          w.license_id,
          w.insurance_record_id,
          w.replacement_license_id,
          w.replacement_insurance_record_id,
        ]),
        [
          [null, policyId, null, null],
          [flagged, null, corrected, null],
        ],
      );
      // DEV-001 (pass 16d): the marker is the withdrawal's own instant.
      assert.equal(
        sql(
          `select (l.withdrawn_at = w.withdrawn_at)::text from public.licenses l join public.attorney_claim_withdrawals w on w.license_id = l.id where l.id = '${flagged}';`,
        ),
        "true",
      );
      assert.ok(typeof flaggedWithdrawnAt === "string");
      const audits = sql(
        `select string_agg(action_code || ':' || resource_type || ':' || coalesce(reason_code, ''), ',' order by occurred_at, id) from public.audit_events where actor_user_id = '${cora.user}' and occurred_at > now() - interval '1 hour' and action_code in ('attorney_claim_withdrawn', 'attorney_claim_recorded');`,
      );
      assert.equal(
        audits,
        "attorney_claim_withdrawn:insurance_record:applicant_withdrawal,attorney_claim_recorded:license:applicant_correction,attorney_claim_withdrawn:license:applicant_correction",
      );
      // Withdrawn once only; a withdrawn claim takes no further evidence.
      assert.equal(
        asUser(
          cora,
          WITHDRAW("license", flagged, versionOf("licenses", flagged)),
        ),
        "locked",
      );
      assert.equal(
        asUser(
          cora,
          REPLACE_INSURANCE(
            policyId,
            versionOf("insurance_records", policyId),
            A,
          ),
        ),
        "locked",
      );
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "license",
            flagged,
            versionOf("licenses", flagged),
            false,
            QUALIFYING,
          ),
        ),
        "locked",
      );
      // The corrected claim is an ordinary claim: it is edited before
      // submission and verified once under review.
      assert.equal(
        asUser(cora, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(stageOf(cora), "under_review");
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "license",
            corrected,
            versionOf("licenses", corrected),
            false,
            QUALIFYING,
          ),
        ),
        "applied",
      );
      world.cora = { ...cora, flagged, corrected, policyId };
    },
  );

  await check(
    "COR-2 the withdrawals stay whole and private: no role (the owner included) updates, deletes or truncates them, no API role writes them, the applicant reads their own, review staff read them for the claim's jurisdiction, and another attorney, a scoped verifier elsewhere, a client and anon read none",
    () => {
      const cora = world.cora;
      for (const statement of [
        "update public.attorney_claim_withdrawals set withdrawn_at = now();",
        "delete from public.attorney_claim_withdrawals;",
        "truncate public.attorney_claim_withdrawals;",
      ]) {
        const result = psql(`begin; ${statement} rollback;`);
        assert.notEqual(result.status, 0, statement);
        assert.equal(sqlstateOf(result.stderr), "55000", statement);
      }
      for (const statement of [
        `insert into public.attorney_claim_withdrawals (attorney_id, license_id, withdrawn_at) values ('${cora.profile}', '${cora.corrected}', now());`,
        "update public.attorney_claim_withdrawals set withdrawn_at = now();",
      ]) {
        assert.equal(asUser(cora, statement), "ERROR 42501", statement);
        assert.equal(
          as("service_role", null, statement),
          "ERROR 42501",
          statement,
        );
      }
      const read =
        "select count(*)::text from public.attorney_claim_withdrawals;";
      assert.equal(asUser(cora, read), "2");
      assert.equal(
        asUser(world.verifier, read),
        String(count("attorney_claim_withdrawals")),
      );
      assert.equal(asUser(world.verifier, read, AAL1), "0");
      assert.equal(asUser(world.scopedVerifier, read), "0");
      assert.equal(asUser(world.ann, read), "0");
      assert.equal(asUser(world.client, read, AAL1), "0");
      assert.equal(as("anon", null, read), "ERROR 42501");
    },
  );
}

// ---------------------------------------------------------------------------
// PRE: preparing before approval
// ---------------------------------------------------------------------------

async function prepareChecks() {
  await check(
    "PRE-1 an applicant and an attorney under review prepare their profile and fees: under review the headline and biography are saved (presentation_only) while a changed display name or years of experience is refused; both create, list and withdraw offers; nothing of it is public (no listing, public profile, offers or directory card) and Talk Now still can't be switched on before approval; a suspended profile is still refused",
    () => {
      const { A } = world;
      const pria = attorney({
        name: "Pria Synthetic",
        profileState: "applicant",
        licences: [[A]],
        ready: false,
      });
      const rex = attorney({
        name: "Rex Synthetic",
        profileState: "under_review",
        licences: [[A]],
        ready: false,
      });
      const DETAILS = (stage, name, headline, years = 7) =>
        `select public.attorney_save_profile_details(${lit(stage)}, ${lit(name)}, ${lit(headline)}, 'Synthetic biography.', ${years});`;
      assert.equal(
        asUser(
          pria,
          DETAILS("applicant", "Pria Renamed", "Synthetic headline"),
        ),
        "applied",
      );
      assert.equal(
        asUser(
          rex,
          DETAILS("under_review", "Rex Synthetic", "Synthetic headline"),
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select reason_code from public.audit_events where resource_id = '${rex.profile}' and action_code = 'attorney_profile_details_revised' order by occurred_at desc limit 1;`,
        ),
        "presentation_only",
      );
      assert.equal(
        asUser(
          rex,
          DETAILS("under_review", "Rex Renamed", "Synthetic headline"),
        ),
        "invalid",
      );
      assert.equal(
        asUser(
          rex,
          DETAILS("under_review", "Rex Synthetic", "Synthetic headline", 9),
        ),
        "invalid",
      );
      assert.equal(
        asUser(
          rex,
          DETAILS("applicant", "Rex Synthetic", "Synthetic headline"),
        ),
        "locked",
      );
      assert.equal(
        sql(
          `select display_name || '|' || headline from public.attorney_profiles where id = '${rex.profile}';`,
        ),
        "Rex Synthetic|Synthetic headline",
      );
      for (const who of [pria, rex]) {
        const created = asUser(
          who,
          "select outcome || '|' || offer_id::text from public.attorney_set_consultation_offer('synthetic_video', 30, 5000, 'XTS');",
        ).split("|");
        assert.equal(created[0], "created");
        assert.equal(
          asUser(
            who,
            "select count(*)::text from public.attorney_consultation_offers() where withdrawn_at is null;",
          ),
          "1",
        );
        assert.equal(
          asUser(
            who,
            "select options_configured::text from public.attorney_consultation_offer_options();",
          ),
          "true",
        );
        assert.equal(listed(who, A), false);
        assert.equal(
          as(
            "anon",
            null,
            `select count(*)::text from public.public_attorney_offers('${who.profile}', null);`,
          ),
          "0",
        );
        assert.equal(
          as(
            "anon",
            null,
            `select count(*)::text from public.public_attorney_profile('${who.profile}', null);`,
          ),
          "0",
        );
        assert.equal(
          as(
            "anon",
            null,
            `select count(*)::text from public.public_directory_card_details('${A}', array['${who.profile}']::uuid[]);`,
          ),
          "0",
        );
        assert.equal(directory(A).includes(who.profile), false);
        // Talk Now waits for approval (and listing).
        assert.equal(
          asUser(who, "select public.attorney_set_instant_intent(true);"),
          "denied",
        );
        assert.equal(
          asUser(
            who,
            `select public.attorney_withdraw_consultation_offer('${created[1]}'::uuid);`,
          ),
          "withdrawn",
        );
      }
      const sue = attorney({
        name: "Sue Synthetic",
        profileState: "suspended",
        licences: [[A]],
        ready: false,
      });
      assert.equal(
        asUser(
          sue,
          "select outcome from public.attorney_set_consultation_offer('synthetic_video', 30, 5000, 'XTS');",
        ),
        "denied",
      );
      assert.equal(
        asUser(sue, DETAILS("approved", "Sue Synthetic", "x")),
        "denied",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// IDN and NAM: the account for review staff; first and last names
// ---------------------------------------------------------------------------

const IDENTITY = (who) =>
  `select row_to_json(x)::text from public.staff_attorney_account_identity(${lit(who === null ? null : who.profile)}::uuid) x;`;

async function identityChecks() {
  await check(
    "IDN-1 the global verifier at aal2 reads one application's account (the profile and User ids, the display, first and last name and the Auth email, nothing else); aal1, a scoped or no grant, an attorney (their own included), a client, the verifier's own profile, an unknown or null id get nothing, and anon and service_role may not execute it",
    () => {
      const ann = world.ann;
      sql(
        `update public.users set first_name = 'Ann', last_name = 'Synthetic', display_name = 'Ann Synthetic' where id = '${ann.user}';`,
      );
      const rows = rowsAs(
        "authenticated",
        world.verifier.auth,
        IDENTITY(ann),
      ).map((r) => JSON.parse(r));
      assert.deepEqual(rows, [
        {
          attorney_id: ann.profile,
          user_id: ann.user,
          display_name: "Ann Synthetic",
          first_name: "Ann",
          last_name: "Synthetic",
          email: ann.email,
        },
      ]);
      for (const [who, options, label] of [
        [world.verifier, AAL1, "aal1"],
        [world.scopedVerifier, {}, "scoped"],
        [world.plainStaff, {}, "no grant"],
        [ann, {}, "the attorney"],
        [world.client, AAL1, "client"],
      ]) {
        assert.deepEqual(
          rowsAs("authenticated", who.auth, IDENTITY(ann), options),
          [],
          label,
        );
      }
      assert.deepEqual(
        rowsAs(
          "authenticated",
          world.verifier.auth,
          IDENTITY({ profile: uid() }),
        ),
        [],
      );
      assert.deepEqual(
        rowsAs("authenticated", world.verifier.auth, IDENTITY(null)),
        [],
      );
      const both = staffWith(["manage_attorney_verification", null]);
      const own = uid();
      sql(
        `insert into public.attorney_profiles (id, user_id, profile_state, display_name) values ('${own}', '${both.user}', 'under_review', 'Own Synthetic'); ${LIVE(both.user)}`,
      );
      assert.deepEqual(
        rowsAs("authenticated", both.auth, IDENTITY({ profile: own })),
        [],
      );
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, IDENTITY(ann)), "ERROR 42501", role);
      }
    },
  );

  await check(
    "NAM-1 users keep first_name and last_name apart beside display_name: both or neither, each 1 to 60 characters with no outer white space and no control, line or paragraph separator character; earlier Users keep null names (no backfill), and the User reads its own",
    () => {
      const earlier = count(
        "users",
        "first_name is not null or last_name is not null",
      );
      assert.equal(earlier, 1); // only the IDN-1 fixture
      const auth = uid();
      sql(
        `insert into auth.users (id, email) values ('${auth}', 'synthetic-r5-names@synthetic.invalid');`,
      );
      const insert = (first, last) =>
        psql(
          `begin; insert into public.users (auth_user_id, display_name, first_name, last_name, account_state) values ('${auth}', ${lit(`${first ?? ""} ${last ?? ""}`.trim() || null)}, ${lit(first)}, ${lit(last)}, 'pending_verification'); rollback;`,
        );
      for (const [first, last] of [
        ["Ana María", "O’Neil-Ng"],
        [null, null],
        ["A".repeat(60), "B"],
      ]) {
        assert.equal(insert(first, last).status, 0, `${first} ${last}`);
      }
      for (const [first, last] of [
        ["Ana", null],
        [null, "Ng"],
        [" Ana", "Ng"],
        ["Ana ", "Ng"],
        ["", "Ng"],
        ["A".repeat(61), "Ng"],
        ["An\u0007a", "Ng"],
        ["Ana", "N g"],
      ]) {
        const result = insert(first, last);
        assert.notEqual(result.status, 0, JSON.stringify([first, last]));
        assert.equal(
          sqlstateOf(result.stderr),
          "23514",
          JSON.stringify([first, last]),
        );
      }
      assert.equal(
        asUser(
          world.ann,
          "select first_name || ' ' || last_name from public.users;",
          AAL1,
        ),
        "Ann Synthetic",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// P16: the pass 16a corrections (an independent review's findings M2, L1 to
// L5 and M1). Synthetic data only.
// ---------------------------------------------------------------------------

// One psql request run in the background (for the lock proofs): resolves to
// its status and output once it ends.
function spawnPsql(script) {
  return new Promise((resolve) => {
    const child = spawn(path.join(BIN, "psql"), psqlArgs(DB), {
      env: childEnvironment(),
      cwd: state.tmp,
      ...state.identity.spawn,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(script);
  });
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until the background request named by its application_name is in its
// pg_sleep, so everything before the sleep (and its locks) is in place.
async function sleeping(name) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (
      sql(
        `select count(*)::text from pg_stat_activity where application_name = ${lit(name)} and wait_event = 'PgSleep';`,
      ) === "1"
    ) {
      return;
    }
    await pause(50);
  }
  throw new Error(`${name} never reached its sleep`);
}

// The background script of one request that sleeps before it commits.
const heldRequest = (name, role, sub, statements, seconds, options = {}) =>
  [
    `set application_name = ${lit(name)};`,
    "begin;",
    ...(role === null ? [] : sessionLines(role, sub, options)),
    ...statements,
    `select pg_sleep(${seconds});`,
    "commit;",
    "",
  ].join("\n");

const outputLines = (result) =>
  result.stdout
    .trim()
    .split("\n")
    .filter((line) => line !== "" && line !== "t");

// A membership (owner fixture) and, unless bare, an open request on it.
function requestedMembership(who, jurisdiction, area) {
  const id = uid();
  sql(
    `insert into public.practice_area_authorisations (id, attorney_id, jurisdiction_id, practice_area_id, status, requested_at) values ('${id}', '${who.profile}', '${jurisdiction}', '${area}', 'requested', now() - interval '1 hour');`,
  );
  return id;
}
function openRequest(who, jurisdiction, area, membership, origin, state) {
  const id = uid();
  if (state === "information_requested") {
    sql(
      `insert into public.practice_area_requests (id, attorney_id, jurisdiction_id, practice_area_id, authorisation_id, origin, request_kind, state, submitted_at) values ('${id}', '${who.profile}', '${jurisdiction}', '${area}', '${membership}', '${origin}', 'area', 'information_requested', now() - interval '50 minutes');`,
    );
  } else {
    sql(
      `insert into public.practice_area_requests (id, attorney_id, jurisdiction_id, practice_area_id, origin, request_kind, state) values ('${id}', '${who.profile}', '${jurisdiction}', '${area}', '${origin}', 'area', 'draft');
       update public.practice_area_requests set state = 'submitted', authorisation_id = '${membership}', submitted_at = now() - interval '40 minutes' where id = '${id}';`,
    );
  }
  return id;
}
function draftRequest(who, jurisdiction, area) {
  const id = uid();
  sql(
    `insert into public.practice_area_requests (id, attorney_id, jurisdiction_id, practice_area_id, origin, request_kind, state) values ('${id}', '${who.profile}', '${jurisdiction}', '${area}', 'application', 'area', 'draft');`,
  );
  return id;
}

const queueOf = (tab) =>
  asUser(
    world.verifier,
    `select coalesce((select string_agg(q.attorney_id::text || ':' || coalesce(q.request_id::text, '-'), ',' order by q.attorney_id, q.request_id) from public.staff_practice_area_queue('${tab}', 0) as q), 'none');`,
  )
    .split(",")
    .filter((entry) => entry !== "none");
const areaCounts = () =>
  Object.fromEntries(
    asUser(
      world.verifier,
      "select coalesce((select string_agg(c.queue || '=' || c.value, ',' order by c.queue) from public.staff_queue_counts() as c where c.queue like 'practice_areas.%'), '');",
    )
      .split(",")
      .filter(Boolean)
      .map((entry) => entry.split("=")),
  );
const mentions = (rows, who) =>
  rows.filter((row) => row.startsWith(`${who.profile}:`));

// The applicant's claims flagged by the real finding and the application
// returned, so the applicant may correct them.
function flagAndReturn(who, licenceIds = [], insuranceIds = []) {
  for (const id of licenceIds) {
    assert.equal(
      asUser(
        world.verifier,
        FINDING("license", id, versionOf("licenses", id), true),
      ),
      "applied",
    );
  }
  for (const id of insuranceIds) {
    assert.equal(
      asUser(
        world.verifier,
        FINDING("insurance", id, versionOf("insurance_records", id), true),
      ),
      "applied",
    );
  }
  assert.equal(
    asUser(
      world.verifier,
      `select public.staff_change_profile_stage('${who.profile}', 'request_information', 'Synthetic: please correct the flagged items.', null);`,
    ),
    "applied",
  );
}

const SAVE_LICENCE = (jurisdiction, number, id = null, version = null) =>
  `select public.attorney_save_license_claim(${lit(id)}::uuid, ${lit(version)}::timestamptz, '${jurisdiction}', ${lit(number)}, null, null, null);`;
const SAVE_INSURANCE = (jurisdiction, carrier, id = null, version = null) =>
  `select public.attorney_save_insurance_claim(${lit(id)}::uuid, ${lit(version)}::timestamptz, '${jurisdiction}', ${lit(carrier)}, null, null, null, null, null, current_date - 1, current_date + 365);`;

async function correctionFollowUpChecks() {
  world.q1 = practiceArea("syn_r5_q1", "Synthetic Queue One");
  world.q2 = practiceArea("syn_r5_q2", "Synthetic Queue Two");
  world.q3 = practiceArea("syn_r5_q3", "Synthetic Queue Three");

  await check(
    "P16-M2 a removed profile's open practice-area items leave the staff queue: an application's submitted request, its information-requested request and a bare requested membership are listed and counted while it is under review and leave the waiting and information-requested tabs and their counts (by exactly what the tabs list) once the application is declined; the same holds for an approved profile's supplemental request after the existing removal, whose authorised membership stays on the memberships tab as history; staff_review_practice_area answers locked for both, and no request or membership changes state",
    () => {
      const { A, q1, q2, q3 } = world;
      const hal = attorney({
        name: "Hal Synthetic",
        profileState: "under_review",
        licences: [[A]],
        ready: false,
      });
      const m1 = requestedMembership(hal, A, q1);
      const r1 = openRequest(
        hal,
        A,
        q1,
        m1,
        "application",
        "information_requested",
      );
      const m2 = requestedMembership(hal, A, q2);
      const r2 = openRequest(hal, A, q2, m2, "application", "submitted");
      const m3 = requestedMembership(hal, A, q3);
      const ivy = attorney({
        name: "Ivy Synthetic",
        licences: [[A]],
        ready: false,
      });
      authorise(ivy, A, world.area);
      const m4 = requestedMembership(ivy, A, q1);
      const r4 = openRequest(ivy, A, q1, m4, "supplemental", "submitted");
      const before = areaCounts();
      assert.deepEqual(
        mentions(queueOf("waiting"), hal).sort(),
        [`${hal.profile}:-`, `${hal.profile}:${r2}`].sort(),
      );
      assert.deepEqual(mentions(queueOf("information_requested"), hal), [
        `${hal.profile}:${r1}`,
      ]);
      assert.deepEqual(mentions(queueOf("waiting"), ivy), [
        `${ivy.profile}:${r4}`,
      ]);
      // Each count is what its tab lists (one page holds every row here).
      assert.equal(
        Number(before["practice_areas.waiting"]),
        queueOf("waiting").length,
      );
      assert.equal(
        Number(before["practice_areas.information_requested"]),
        queueOf("information_requested").length,
      );
      const states = () =>
        sql(
          `select string_agg(state, ',' order by id) from public.practice_area_requests where id in ('${r1}', '${r2}', '${r4}');`,
        ) +
        "|" +
        sql(
          `select string_agg(status, ',' order by id) from public.practice_area_authorisations where id in ('${m1}', '${m2}', '${m3}', '${m4}');`,
        );
      const recorded = states();
      // The decline.
      assert.equal(
        asUser(world.verifier, DECLINE(hal, "Synthetic: not approved.")),
        "applied",
      );
      assert.deepEqual(mentions(queueOf("waiting"), hal), []);
      assert.deepEqual(mentions(queueOf("information_requested"), hal), []);
      const declined = areaCounts();
      assert.equal(
        Number(declined["practice_areas.waiting"]),
        Number(before["practice_areas.waiting"]) - 2,
      );
      assert.equal(
        Number(declined["practice_areas.information_requested"]),
        Number(before["practice_areas.information_requested"]) - 1,
      );
      assert.equal(
        asUser(
          world.verifier,
          `select public.staff_review_practice_area('${m2}', '${r2}', ${lit(versionOf("practice_area_requests", r2))}::timestamptz, 'start_review', null, null, null, null, null);`,
        ),
        "locked",
      );
      // The existing removal of an approved profile.
      assert.equal(
        asUser(
          world.verifier,
          `select public.staff_change_attorney_lifecycle('${ivy.profile}', 'remove', 'Synthetic note.');`,
        ),
        "applied",
      );
      assert.deepEqual(mentions(queueOf("waiting"), ivy), []);
      assert.equal(
        Number(areaCounts()["practice_areas.waiting"]),
        Number(declined["practice_areas.waiting"]) - 1,
      );
      assert.equal(
        Number(areaCounts()["practice_areas.waiting"]),
        queueOf("waiting").length,
      );
      assert.deepEqual(mentions(queueOf("memberships"), ivy), [
        `${ivy.profile}:-`,
      ]);
      assert.equal(
        asUser(
          world.verifier,
          `select public.staff_review_practice_area('${m4}', '${r4}', ${lit(versionOf("practice_area_requests", r4))}::timestamptz, 'start_review', null, null, null, null, null);`,
        ),
        "locked",
      );
      assert.equal(states(), recorded);
    },
  );

  await check(
    "P16-L1 the flagged-claim lock takes only the caller's own row: another applicant naming someone else's flagged licence and policy is denied, and while that request's transaction is still open the licence is free (an owner FOR NO KEY UPDATE NOWAIT succeeds) and the claim's own applicant withdraws the policy at once; nothing of the other attorney's records changes",
    async () => {
      const { A } = world;
      const hana = attorney({
        name: "Hana Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
        ready: false,
      });
      const [licenceId] = hana.licences;
      const policyId = uid();
      sql(
        `insert into public.insurance_records (id, attorney_id, jurisdiction_id, carrier_name, coverage_from, coverage_until) values ('${policyId}', '${hana.profile}', '${A}', 'Synthetic Carrier', current_date - 30, current_date + 300);`,
      );
      flagAndReturn(hana, [licenceId], [policyId]);
      const ike = attorney({
        name: "Ike Synthetic",
        profileState: "applicant",
        licences: [[A]],
        ready: false,
      });
      const licenceRow = rowOf("licenses", licenceId);
      const holder = spawnPsql(
        heldRequest(
          "r5-l1-holder",
          "authenticated",
          ike.auth,
          [
            WITHDRAW("license", licenceId, versionOf("licenses", licenceId)),
            WITHDRAW(
              "insurance",
              policyId,
              versionOf("insurance_records", policyId),
            ),
          ],
          4,
        ),
      );
      await sleeping("r5-l1-holder");
      const probe = psql(
        `begin; select id::text from public.licenses where id = '${licenceId}' for no key update nowait; rollback;`,
      );
      assert.equal(probe.status, 0, probe.stderr);
      const started = Date.now();
      assert.equal(
        asUser(
          hana,
          WITHDRAW(
            "insurance",
            policyId,
            versionOf("insurance_records", policyId),
          ),
        ),
        "applied",
      );
      assert.ok(Date.now() - started < 2500, "the owner's write was not held");
      const held = await holder;
      assert.equal(held.status, 0, held.stderr);
      assert.deepEqual(outputLines(held), ["denied", "denied"]);
      assert.equal(rowOf("licenses", licenceId), licenceRow);
      assert.equal(
        count(
          "attorney_claim_withdrawals",
          `attorney_id = '${ike.profile}' or license_id = '${licenceId}'`,
        ),
        0,
      );
    },
  );

  await check(
    "P16-L2 a withdrawn licence no longer counts outside the engine: before the withdrawal the attorney may offer that jurisdiction's currency, its practice-area draft passes the submission check and the standing and readiness show the licence on file; after it the currency is not allowed (currency_not_allowed), the draft fails the check (invalid) so the application is not submitted, the standing says no licence on file and the readiness leaves the jurisdiction out, while the jurisdiction with a live licence is unchanged; and a declined applicant's withdrawn number raises no rejoin review against a later applicant, whose variant of the declined profile's remaining number still does",
    () => {
      const { A, q1, q2, q3 } = world;
      const D = newJurisdiction("SYN_R5_D");
      policy("eligibility", D, ELIGIBILITY);
      policy("fee", D, { ...FEE, currency_code: "XXX" });
      const jo = attorney({
        name: "Jo Synthetic",
        profileState: "under_review",
        licences: [[A], [D, { evidence: false, status: null }]],
        ready: false,
      });
      const [, dLicence] = jo.licences;
      requestedMembership(jo, D, q3);
      requestedMembership(jo, A, q3);
      flagAndReturn(jo, [dLicence]);
      const dDraft = draftRequest(jo, D, q1);
      const aDraft = draftRequest(jo, A, q2);
      const currencies = () =>
        sql(
          `select array_to_string(public.attorney_offer_allowed_currencies('${jo.profile}', clock_timestamp()), ',');`,
        );
      const submitCheck = (request) =>
        sql(
          `select public.practice_area_request_submit_check(r) from public.practice_area_requests r where r.id = '${request}';`,
        );
      const onFile = () =>
        rowsAs(
          "authenticated",
          jo.auth,
          "select jurisdiction_id::text || '|' || license_on_file::text from public.attorney_practice_area_standing();",
        ).sort();
      const readinessIds = () =>
        rowsAs(
          "authenticated",
          jo.auth,
          "select jurisdiction_id::text from public.attorney_listing_readiness();",
        ).sort();
      assert.equal(currencies(), "XTS,XXX");
      assert.equal(submitCheck(dDraft), "ok");
      assert.equal(submitCheck(aDraft), "ok");
      assert.deepEqual(onFile(), [`${A}|true`, `${D}|true`].sort());
      assert.deepEqual(readinessIds(), [A, D].sort());
      assert.equal(
        asUser(
          jo,
          WITHDRAW("license", dLicence, versionOf("licenses", dLicence)),
        ),
        "applied",
      );
      assert.equal(currencies(), "XTS");
      assert.equal(
        asUser(
          jo,
          "select outcome from public.attorney_set_consultation_offer('synthetic_video', 30, 5000, 'XXX');",
        ),
        "currency_not_allowed",
      );
      assert.equal(submitCheck(dDraft), "invalid");
      assert.equal(submitCheck(aDraft), "ok");
      assert.equal(
        asUser(jo, "select public.attorney_submit_application();"),
        "invalid",
      );
      assert.equal(stageOf(jo), "applicant");
      assert.deepEqual(onFile(), [`${A}|true`, `${D}|false`].sort());
      assert.deepEqual(readinessIds(), [A]);
      // Rejoin detection: a declined applicant's withdrawn number.
      const kim = attorney({
        name: "Kim Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }], [A]],
        ready: false,
      });
      const [wrong, kept] = kim.licences;
      flagAndReturn(kim, [wrong]);
      assert.equal(
        asUser(kim, WITHDRAW("license", wrong, versionOf("licenses", wrong))),
        "applied",
      );
      assert.equal(
        asUser(kim, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(
        asUser(world.verifier, DECLINE(kim, "Synthetic: not approved.")),
        "applied",
      );
      const variant = (id) =>
        sql(`select license_number from public.licenses where id = '${id}';`)
          .toLowerCase()
          .replaceAll("-", " ");
      const lou = attorney({
        name: "Lou Synthetic",
        profileState: "applicant",
        ready: false,
      });
      const reviews = () =>
        count(
          "reconciliation_exceptions",
          `exception_type = 'rejoin_review' and source_id = '${lou.profile}'`,
        );
      assert.equal(asUser(lou, SAVE_LICENCE(A, variant(wrong))), "applied");
      assert.equal(reviews(), 0);
      assert.equal(
        sql(
          `select coalesce(public.attorney_rejoin_detect('${lou.profile}')::text, 'none');`,
        ),
        "none",
      );
      assert.equal(reviews(), 0);
      assert.equal(asUser(lou, SAVE_LICENCE(A, variant(kept))), "applied");
      assert.equal(reviews(), 1);
      assert.equal(
        sql(
          `select evidence_reference ->> 'removed_license_id' from public.reconciliation_exceptions where exception_type = 'rejoin_review' and source_id = '${lou.profile}';`,
        ),
        kept,
      );
    },
  );

  await check(
    "P16-L3 the client's option, price and slot reads and the attorney's practice-area standing and listing readiness follow jurisdiction_marketplace_closed: in an unsupported, staged, ready or live jurisdiction the options, slots and priced quote are offered and the attorney is listed (standing listed, readiness listed and not paused); restricted or suspended offer nothing (no option, no slot, quote not_available), the standing is not listed and the readiness says paused (not the waitlist); the waitlist likewise, with the readiness saying waitlist and not paused",
    () => {
      const E = newJurisdiction("SYN_R5_E");
      configure(E);
      const max = attorney({ name: "Max Synthetic", licences: [[E]] });
      authorise(max, E, world.area);
      const client = newClient();
      const referral = ownerReferral({
        client,
        lawyer: max,
        jurisdiction: E,
        requestPath: "scheduled",
      });
      const slot = nextSlot();
      const reads = () => ({
        options: Number(
          asClient(
            client,
            `select count(*)::text from public.request_options('${referral}');`,
          ),
        ),
        slots: Number(
          asClient(
            client,
            `select count(*)::text from public.request_slot_starts('${referral}', 'synthetic_video', 30);`,
          ),
        ),
        quote: asClient(
          client,
          `select outcome from public.request_quote_preview('${referral}', 'scheduled', 'synthetic_video', 30, ${lit(slot)}::timestamptz);`,
        ),
        standing: asUser(
          max,
          `select listed::text || '|' || jurisdiction_waitlist::text from public.attorney_practice_area_standing() where jurisdiction_id = '${E}';`,
        ),
        readiness: asUser(
          max,
          `select waitlist::text || '|' || paused::text || '|' || listed::text from public.attorney_listing_readiness() where jurisdiction_id = '${E}';`,
        ),
      });
      sql(
        `insert into public.launch_authorizations (jurisdiction_id, authorized_at, authorized_by_user_id, reason) values ('${E}', now() - interval '1 hour', '${world.grantor.user}', 'synthetic launch authorization');`,
      );
      for (const lifecycle of ["unsupported", "staged", "ready", "live"]) {
        setLifecycle(E, lifecycle);
        const r = reads();
        assert.ok(r.options > 0, lifecycle);
        assert.ok(r.slots > 0, lifecycle);
        assert.equal(r.quote, "priced", lifecycle);
        assert.equal(r.standing, "true|false", lifecycle);
        assert.equal(r.readiness, "false|false|true", lifecycle);
      }
      for (const [lifecycle, readiness, standing] of [
        ["restricted", "false|true|false", "false|false"],
        ["suspended", "false|true|false", "false|false"],
        ["waitlist", "true|false|false", "false|true"],
      ]) {
        setLifecycle(E, lifecycle);
        assert.deepEqual(
          reads(),
          { options: 0, slots: 0, quote: "not_available", standing, readiness },
          lifecycle,
        );
      }
      setLifecycle(E, "unsupported");
      world.E = E;
      world.max = max;
    },
  );

  await check(
    "P16-L4 request_create reads the jurisdiction under a share lock: a lifecycle change still uncommitted when the client asks makes request_create wait and then refuse with jurisdiction_closed (it never creates a Request in a jurisdiction that has just closed); and while a Request is being created the jurisdiction's lifecycle cannot change (lock timeout), after which the change routes the committed Request to jurisdiction review",
    async () => {
      const { E, max } = world;
      const first = newClient();
      const firstReferral = ownerReferral({
        client: first,
        lawyer: max,
        jurisdiction: E,
        requestPath: "instant",
      });
      const CREATE = (referral) =>
        `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, 'instant', 'synthetic_video', 30, null, null::text);`;
      const closing = spawnPsql(
        heldRequest(
          "r5-l4-closing",
          null,
          null,
          [
            `update public.jurisdictions set lifecycle_state = 'suspended' where id = '${E}';`,
          ],
          2,
        ),
      );
      await sleeping("r5-l4-closing");
      assert.equal(
        asClient(first, CREATE(firstReferral)),
        "not_available||jurisdiction_closed",
      );
      const closed = await closing;
      assert.equal(closed.status, 0, closed.stderr);
      assert.equal(
        count("consultation_requests", `referral_id = '${firstReferral}'`),
        0,
      );
      setLifecycle(E, "unsupported");
      // A Request being created holds the jurisdiction until it commits.
      const second = newClient();
      const secondReferral = ownerReferral({
        client: second,
        lawyer: max,
        jurisdiction: E,
        requestPath: "instant",
      });
      const creating = spawnPsql(
        heldRequest(
          "r5-l4-creating",
          "authenticated",
          second.auth,
          [CREATE(secondReferral)],
          2,
          AAL1,
        ),
      );
      await sleeping("r5-l4-creating");
      const blocked = psql(
        `begin; set local lock_timeout = '200ms'; update public.jurisdictions set lifecycle_state = 'restricted' where id = '${E}'; commit;`,
      );
      assert.notEqual(blocked.status, 0);
      assert.equal(sqlstateOf(blocked.stderr), "55P03");
      const created = await creating;
      assert.equal(created.status, 0, created.stderr);
      const [outcome, requestId] = outputLines(created)[0].split("|");
      assert.equal(outcome, "created");
      setLifecycle(E, "restricted");
      assert.equal(
        count(
          "reconciliation_exceptions",
          `exception_type = 'jurisdiction_change_review' and source_id = '${requestId}'`,
        ),
        1,
      );
      setLifecycle(E, "unsupported");
    },
  );

  await check(
    "P16-L5 new claims are bounded (fixed technical bounds, rate_limited, nothing written): an approved attorney adds 20 licences and 20 policies in a day and the 21st of each is refused while a revision of an unchecked claim is still saved; with 60 current licences or policies (created earlier) the next is refused, a withdrawn licence is not current so one more is then accepted; an applicant is bounded the same way",
    () => {
      const { A } = world;
      const ned = attorney({ name: "Ned Synthetic", ready: false });
      for (let n = 1; n <= 20; n += 1) {
        const tag = String(n).padStart(2, "0");
        assert.equal(
          asUser(ned, SAVE_LICENCE(A, `SYN-R5-NED-${tag}`)),
          "applied",
          `licence ${n}`,
        );
        assert.equal(
          asUser(ned, SAVE_INSURANCE(A, `Synthetic Carrier ${tag}`)),
          "applied",
          `policy ${n}`,
        );
      }
      const writes = count("audit_events");
      assert.equal(
        asUser(ned, SAVE_LICENCE(A, "SYN-R5-NED-21")),
        "rate_limited",
      );
      assert.equal(
        asUser(ned, SAVE_INSURANCE(A, "Synthetic Carrier 21")),
        "rate_limited",
      );
      assert.equal(count("licenses", `attorney_id = '${ned.profile}'`), 20);
      assert.equal(
        count("insurance_records", `attorney_id = '${ned.profile}'`),
        20,
      );
      assert.equal(count("audit_events"), writes);
      const first = sql(
        `select id from public.licenses where attorney_id = '${ned.profile}' and license_number = 'SYN-R5-NED-01';`,
      );
      assert.equal(
        asUser(
          ned,
          SAVE_LICENCE(
            A,
            "SYN-R5-NED-01X",
            first,
            versionOf("licenses", first),
          ),
        ),
        "applied",
      );
      // 60 current claims of each kind, created two days ago.
      const oda = attorney({ name: "Oda Synthetic", ready: false });
      sql(
        `insert into public.licenses (attorney_id, jurisdiction_id, license_number, created_at)
           select '${oda.profile}', '${A}', 'SYN-R5-ODA-' || n, now() - interval '2 days' from generate_series(1, 60) as n;
         insert into public.insurance_records (attorney_id, jurisdiction_id, carrier_name, created_at)
           select '${oda.profile}', '${A}', 'Synthetic Carrier ' || n, now() - interval '2 days' from generate_series(1, 60) as n;`,
      );
      assert.equal(
        asUser(oda, SAVE_LICENCE(A, "SYN-R5-ODA-61")),
        "rate_limited",
      );
      assert.equal(
        asUser(oda, SAVE_INSURANCE(A, "Synthetic Carrier 61")),
        "rate_limited",
      );
      // DEV-001 (pass 16d): the owner fixture withdraws the claim as the
      // withdrawal does, the licence marked with the withdrawal row's
      // instant in the same transaction (now() is the transaction's start).
      sql(
        `begin;
         update public.licenses set withdrawn_at = now() where attorney_id = '${oda.profile}' and license_number = 'SYN-R5-ODA-1';
         insert into public.attorney_claim_withdrawals (attorney_id, license_id, withdrawn_at) select '${oda.profile}', id, now() from public.licenses where attorney_id = '${oda.profile}' and license_number = 'SYN-R5-ODA-1';
         commit;`,
      );
      assert.equal(asUser(oda, SAVE_LICENCE(A, "SYN-R5-ODA-61")), "applied");
      assert.equal(
        asUser(oda, SAVE_LICENCE(A, "SYN-R5-ODA-62")),
        "rate_limited",
      );
      // An applicant: 20 licences created today.
      const una = attorney({
        name: "Una Synthetic",
        profileState: "applicant",
        ready: false,
      });
      sql(
        `insert into public.licenses (attorney_id, jurisdiction_id, license_number) select '${una.profile}', '${A}', 'SYN-R5-UNA-' || n from generate_series(1, 20) as n;`,
      );
      assert.equal(
        asUser(una, SAVE_LICENCE(A, "SYN-R5-UNA-21")),
        "rate_limited",
      );
    },
  );

  await check(
    "P16-M1 an approved attorney fixes a typo in a claim added after approval under the applicant stage's own rule: the licence and the policy are revised at the version read (attorney_claim_revised with the before and after), while a stale version or a duplicate number is a conflict, another attorney's claim is denied, and a claim with staff evidence (checked or flagged) or a recorded licensing status is locked; the flagged one is not corrected after approval either (the corrections stay with the applicant stage), and an attorney under review still revises nothing",
    () => {
      const { A, C } = world;
      const pat = attorney({
        name: "Pat Synthetic",
        licences: [[A]],
        ready: false,
      });
      const quin = attorney({
        name: "Quin Synthetic",
        licences: [[A]],
        ready: false,
      });
      assert.equal(asUser(pat, SAVE_LICENCE(C, "SYN-R5-PAT-TYPO")), "applied");
      const added = sql(
        `select id from public.licenses where attorney_id = '${pat.profile}' and license_number = 'SYN-R5-PAT-TYPO';`,
      );
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(C, "SYN-R5-PAT-FIXED", added, "2000-01-01T00:00:00Z"),
        ),
        "conflict",
      );
      assert.equal(
        asUser(
          quin,
          SAVE_LICENCE(C, "SYN-R5-QUIN", added, versionOf("licenses", added)),
        ),
        "denied",
      );
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(C, "SYN-R5-BOB-C2", added, versionOf("licenses", added)),
        ),
        "conflict",
      );
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(
            C,
            "SYN-R5-PAT-FIXED",
            added,
            versionOf("licenses", added),
          ),
        ),
        "applied",
      );
      const revised = JSON.parse(
        sql(
          `select row_to_json(a)::text from public.audit_events a where action_code = 'attorney_claim_revised' and resource_id = '${added}';`,
        ),
      );
      assert.equal(revised.actor_user_id, pat.user);
      assert.equal(revised.before_snapshot.license_number, "SYN-R5-PAT-TYPO");
      assert.equal(revised.after_snapshot.license_number, "SYN-R5-PAT-FIXED");
      // Verified (staff evidence and a status): locked.
      const [verified] = pat.licences;
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(
            A,
            "SYN-R5-PAT-A",
            verified,
            versionOf("licenses", verified),
          ),
        ),
        "locked",
      );
      // A recorded licensing status without evidence: locked.
      const observed = licence(pat.profile, C, { evidence: false });
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(
            C,
            "SYN-R5-PAT-OBS",
            observed,
            versionOf("licenses", observed),
          ),
        ),
        "locked",
      );
      // The policy: revised once, then checked by staff and locked.
      assert.equal(
        asUser(pat, SAVE_INSURANCE(C, "Synthetic Carier")),
        "applied",
      );
      const policyId = sql(
        `select id from public.insurance_records where attorney_id = '${pat.profile}' and carrier_name = 'Synthetic Carier';`,
      );
      assert.equal(
        asUser(
          pat,
          SAVE_INSURANCE(
            C,
            "Synthetic Carrier",
            policyId,
            versionOf("insurance_records", policyId),
          ),
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select carrier_name from public.insurance_records where id = '${policyId}';`,
        ),
        "Synthetic Carrier",
      );
      assert.equal(
        asUser(
          world.verifier,
          FINDING(
            "insurance",
            policyId,
            versionOf("insurance_records", policyId),
            false,
          ),
        ),
        "applied",
      );
      assert.equal(
        asUser(
          pat,
          SAVE_INSURANCE(
            C,
            "Synthetic Carrier 2",
            policyId,
            versionOf("insurance_records", policyId),
          ),
        ),
        "locked",
      );
      // Flagged by staff: locked, and no correction after approval.
      assert.equal(
        asUser(
          world.verifier,
          FINDING("license", added, versionOf("licenses", added), true),
        ),
        "applied",
      );
      assert.equal(
        asUser(
          pat,
          SAVE_LICENCE(
            C,
            "SYN-R5-PAT-AGAIN",
            added,
            versionOf("licenses", added),
          ),
        ),
        "locked",
      );
      assert.equal(
        asUser(pat, WITHDRAW("license", added, versionOf("licenses", added))),
        "locked",
      );
      assert.equal(
        sql(
          `select license_number from public.licenses where id = '${added}';`,
        ),
        "SYN-R5-PAT-FIXED",
      );
      // Under review nothing is revised.
      const val = attorney({
        name: "Val Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
        ready: false,
      });
      const [pending] = val.licences;
      assert.equal(
        asUser(
          val,
          SAVE_LICENCE(
            A,
            "SYN-R5-VAL",
            pending,
            versionOf("licenses", pending),
          ),
        ),
        "locked",
      );
    },
  );
}

// ---------------------------------------------------------------------------
// SN: the same-number correction (DEV-001 release 5, pass 16d)
// ---------------------------------------------------------------------------

const numberOf = (id) =>
  sql(`select license_number from public.licenses where id = '${id}';`);
// The licence factor's records of the eligibility engine for one attorney in
// one jurisdiction (jurisdiction context), as id -> outcome.
const licenceOutcomes = (who, jurisdiction) =>
  Object.fromEntries(
    JSON.parse(
      sql(
        `select jsonb_path_query_array(public.eligibility_assessment('${who.profile}', '${jurisdiction}', null, clock_timestamp()), '$.factor_results[*] ? (@.factor == "license").records[*]')::text;`,
      ),
    ).map((record) => [record.id, record.outcome]),
  );
// The evidence linked to one licence, its rows and links, fingerprinted.
const evidenceOf = (id) =>
  sql(
    `select coalesce(md5(string_agg(row_to_json(e)::text || row_to_json(s)::text, ',' order by e.id)), 'none') from public.verification_evidence_subjects s join public.verification_evidence e on e.id = s.verification_evidence_id where s.license_id = '${id}';`,
  );
const rejoinReviews = (who) =>
  count(
    "reconciliation_exceptions",
    `exception_type = 'rejoin_review' and source_id = '${who.profile}'`,
  );
// One owner statement in its own transaction: "ok" or "ERROR <sqlstate>".
const ownerTry = (script) => {
  const result = psql(script);
  return result.status === 0 ? "ok" : `ERROR ${sqlstateOf(result.stderr)}`;
};
// DEV-001 (pass 16d corrections): runs body with every helper addressing
// another database of this cluster and a world of its own (which body seeds
// there), then gives the main database its world back.
async function inDatabase(db, body) {
  const saved = { ...world };
  for (const key of Object.keys(world)) {
    delete world[key];
  }
  Object.assign(world, { ordinals: new Map(), slot: 0 });
  target = db;
  try {
    return await body();
  } finally {
    target = DB;
    for (const key of Object.keys(world)) {
      delete world[key];
    }
    Object.assign(world, saved);
  }
}
// Every licence row of the current database, as id -> row.
const licenceRows = () =>
  JSON.parse(
    sql(
      "select coalesce(json_object_agg(l.id, row_to_json(l)), '{}')::text from public.licenses l;",
    ),
  );
// The catalog listings a migrated database is compared on: CATALOG, every
// trigger's definition and the comments of the public functions and
// relations.
const CATALOG_IN_FULL = Object.freeze({
  ...CATALOG,
  trigger_definitions:
    "select coalesce(string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), E'\\n' order by tgrelid::regclass::text, tgname), '') from pg_trigger where not tgisinternal;",
  comments:
    "select coalesce(string_agg(entry, E'\\n' order by entry), '') from (select 'f:' || p.oid::regprocedure::text || ':' || md5(d.description) as entry from pg_description d join pg_proc p on p.oid = d.objoid and d.classoid = 'pg_proc'::regclass where p.pronamespace = 'public'::regnamespace union all select 'c:' || c.oid::regclass::text || ':' || d.objsubid::text || ':' || md5(d.description) from pg_description d join pg_class c on c.oid = d.objoid and d.classoid = 'pg_class'::regclass where c.relnamespace = 'public'::regnamespace) as listed;",
});

async function sameNumberChecks() {
  await check(
    "SN-1 an applicant corrects a flagged licence keeping its jurisdiction and number: the correction is applied and the corrected claim is a new claim with no evidence and no source observation, so it waits for staff verification; the withdrawn claim is byte-identical but for withdrawn_at (its version kept), which is its withdrawal row's instant, and its evidence is unchanged; the withdrawal row names the corrected claim and the correction is audited as before (the new claim, then the withdrawal, reason applicant_correction, the withdrawal's instant); staff read both claims, the evidence and the withdrawal; the withdrawn claim takes no evidence and never passes the eligibility engine, which passes the corrected claim only once staff verify it, after which the approved attorney is listed",
    () => {
      const { A, verifier } = world;
      const nia = attorney({
        name: "Nia Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
      });
      const [flagged] = nia.licences;
      flagAndReturn(nia, [flagged]);
      const number = numberOf(flagged);
      const flaggedRow = JSON.parse(rowOf("licenses", flagged));
      const flaggedEvidence = evidenceOf(flagged);
      assert.notEqual(flaggedEvidence, "none");
      assert.equal(flaggedRow.withdrawn_at, null);
      assert.equal(
        asUser(
          nia,
          REPLACE_LICENCE(flagged, versionOf("licenses", flagged), A, number),
        ),
        "applied",
      );
      const corrected = sql(
        `select id from public.licenses where attorney_id = '${nia.profile}' and id <> '${flagged}';`,
      );
      const correctedRow = JSON.parse(rowOf("licenses", corrected));
      assert.deepEqual(
        [
          correctedRow.attorney_id,
          correctedRow.jurisdiction_id,
          correctedRow.license_number,
          correctedRow.license_type,
          correctedRow.reported_status,
          correctedRow.withdrawn_at,
        ],
        [nia.profile, A, number, "Synthetic type", null, null],
      );
      assert.equal(evidenceOf(corrected), "none");
      const { withdrawn_at: marked, ...after } = JSON.parse(
        rowOf("licenses", flagged),
      );
      const { withdrawn_at: unmarked, ...before } = flaggedRow;
      assert.equal(unmarked, null);
      assert.ok(typeof marked === "string");
      assert.deepEqual(after, before);
      assert.equal(evidenceOf(flagged), flaggedEvidence);
      const withdrawal = JSON.parse(
        sql(
          `select row_to_json(w)::text from public.attorney_claim_withdrawals w where w.license_id = '${flagged}';`,
        ),
      );
      assert.deepEqual(
        [
          withdrawal.attorney_id,
          withdrawal.insurance_record_id,
          withdrawal.replacement_license_id,
          withdrawal.replacement_insurance_record_id,
        ],
        [nia.profile, null, corrected, null],
      );
      assert.equal(
        sql(
          `select (l.withdrawn_at = w.withdrawn_at)::text from public.licenses l join public.attorney_claim_withdrawals w on w.license_id = l.id where l.id = '${flagged}';`,
        ),
        "true",
      );
      assert.equal(
        sql(
          `select string_agg(action_code || ':' || resource_type || ':' || resource_id::text || ':' || coalesce(reason_code, ''), ',' order by occurred_at, id) from public.audit_events where actor_user_id = '${nia.user}' and action_code in ('attorney_claim_withdrawn', 'attorney_claim_recorded');`,
        ),
        `attorney_claim_recorded:license:${corrected}:applicant_correction,attorney_claim_withdrawn:license:${flagged}:applicant_correction`,
      );
      assert.equal(
        sql(
          `select ((a.after_snapshot ->> 'withdrawn_at')::timestamptz = l.withdrawn_at and (a.after_snapshot ->> 'replacement_id')::uuid = '${corrected}')::text from public.audit_events a join public.licenses l on l.id = a.resource_id where a.action_code = 'attorney_claim_withdrawn' and a.resource_id = '${flagged}';`,
        ),
        "true",
      );
      // Staff read both claims, the withdrawn one with its evidence.
      assert.equal(
        asUser(
          verifier,
          `select string_agg(id::text || ':' || (withdrawn_at is not null)::text, ',' order by withdrawn_at nulls first) from public.licenses where attorney_id = '${nia.profile}';`,
        ),
        `${corrected}:false,${flagged}:true`,
      );
      assert.equal(
        asUser(
          verifier,
          `select count(*)::text from public.verification_evidence_subjects where license_id = '${flagged}';`,
        ),
        "1",
      );
      assert.equal(
        asUser(
          verifier,
          `select count(*)::text from public.attorney_claim_withdrawals where license_id = '${flagged}' and replacement_license_id = '${corrected}';`,
        ),
        "1",
      );
      // The engine: neither claim passes yet.
      const pending = licenceOutcomes(nia, A);
      assert.deepEqual(
        Object.keys(pending).sort(),
        [corrected, flagged].sort(),
      );
      assert.notEqual(pending[flagged], "pass");
      assert.notEqual(pending[corrected], "pass");
      assert.equal(
        asUser(nia, "select public.attorney_submit_application();"),
        "applied",
      );
      // The withdrawn claim takes no evidence; the corrected one is verified.
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "license",
            flagged,
            versionOf("licenses", flagged),
            false,
            QUALIFYING,
          ),
        ),
        "locked",
      );
      assert.equal(
        asUser(
          verifier,
          FINDING(
            "license",
            corrected,
            versionOf("licenses", corrected),
            false,
            QUALIFYING,
          ),
        ),
        "applied",
      );
      const verified = licenceOutcomes(nia, A);
      assert.equal(verified[corrected], "pass");
      assert.notEqual(verified[flagged], "pass");
      assert.equal(evidenceOf(flagged), flaggedEvidence);
      assert.equal(
        asUser(
          verifier,
          `select public.staff_change_profile_stage('${nia.profile}', 'approve', null, 'Synthetic: approved.');`,
        ),
        "applied",
      );
      authorise(nia, A, world.area);
      assert.equal(listed(nia, A), true);
      assert.equal(rejoinReviews(nia), 0);
      world.nia = { ...nia, flagged, corrected, number };
    },
  );

  await check(
    "SN-2 withdrawn_at is written once and never without its withdrawal: for every role a withdrawn claim's marker is never changed or cleared and no other column of it changes; a claim is never inserted withdrawn; marking a claim without its withdrawal row, a licence withdrawal row without the mark, the two at different instants, or the mark together with another column fails (at commit, or at once with immediate constraints) and changes nothing; no API role updates licences; the withdrawal alone marks the claim with its own instant and keeps its version; and every licence withdrawal in the database has its licence marked with the same instant and every marked licence its withdrawal",
    () => {
      const { A } = world;
      const { flagged, corrected } = world.nia;
      const nia = world.nia;
      for (const statement of [
        `update public.licenses set withdrawn_at = now() where id = '${flagged}';`,
        `update public.licenses set withdrawn_at = null where id = '${flagged}';`,
        `update public.licenses set license_type = 'Synthetic changed' where id = '${flagged}';`,
        `update public.licenses set reported_status = '${QUALIFYING}' where id = '${flagged}';`,
        `insert into public.licenses (attorney_id, jurisdiction_id, license_number, withdrawn_at) values ('${nia.profile}', '${A}', 'SYN-R5-SN-INSERTED', now());`,
        `begin; update public.licenses set withdrawn_at = now() where id = '${corrected}'; commit;`,
        `begin; set constraints all immediate; update public.licenses set withdrawn_at = now() where id = '${corrected}'; commit;`,
        `begin; insert into public.attorney_claim_withdrawals (attorney_id, license_id, withdrawn_at) values ('${nia.profile}', '${corrected}', now()); commit;`,
        `begin; update public.licenses set withdrawn_at = now() where id = '${corrected}'; insert into public.attorney_claim_withdrawals (attorney_id, license_id, withdrawn_at) values ('${nia.profile}', '${corrected}', now() + interval '1 second'); commit;`,
        `begin; update public.licenses set withdrawn_at = now(), license_type = 'Synthetic changed' where id = '${corrected}'; commit;`,
      ]) {
        assert.equal(ownerTry(statement), "ERROR 55000", statement);
      }
      assert.equal(
        sql(
          `select coalesce(withdrawn_at::text, 'null') || '|' || coalesce(license_type, 'null') from public.licenses where id = '${corrected}';`,
        ),
        "null|Synthetic type",
      );
      assert.equal(
        count("attorney_claim_withdrawals", `license_id = '${corrected}'`),
        0,
      );
      assert.equal(
        count("licenses", "license_number = 'SYN-R5-SN-INSERTED'"),
        0,
      );
      for (const statement of [
        `update public.licenses set withdrawn_at = now() where id = '${corrected}';`,
        `update public.licenses set withdrawn_at = null where id = '${flagged}';`,
      ]) {
        assert.equal(asUser(nia, statement), "ERROR 42501", statement);
        assert.equal(
          as("service_role", null, statement),
          "ERROR 42501",
          statement,
        );
      }
      // The withdrawal alone (no correction) marks the claim.
      const oli = attorney({
        name: "Oli Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
        ready: false,
      });
      const [olis] = oli.licences;
      flagAndReturn(oli, [olis]);
      const { withdrawn_at: none, ...unwithdrawn } = JSON.parse(
        rowOf("licenses", olis),
      );
      assert.equal(none, null);
      assert.equal(
        asUser(oli, WITHDRAW("license", olis, versionOf("licenses", olis))),
        "applied",
      );
      const { withdrawn_at: mark, ...withdrawn } = JSON.parse(
        rowOf("licenses", olis),
      );
      assert.ok(typeof mark === "string");
      assert.deepEqual(withdrawn, unwithdrawn);
      // Every path this proof took (corrections, withdrawals and the owner
      // fixture): marker and withdrawal agree, one to one.
      assert.equal(
        sql(
          "select count(*)::text from public.licenses l full join (select * from public.attorney_claim_withdrawals where license_id is not null) w on w.license_id = l.id where (l.withdrawn_at is not null or w.id is not null) and (l.withdrawn_at is distinct from w.withdrawn_at or l.id is null);",
        ),
        "0",
      );
      const marked = count("licenses", "withdrawn_at is not null");
      assert.equal(
        marked,
        count("attorney_claim_withdrawals", "license_id is not null"),
      );
      assert.ok(marked >= 5, `${marked} withdrawn licence claims`);
      world.oli = { ...oli, withdrawn: olis, number: numberOf(olis) };
      return { withdrawn_licence_claims: marked };
    },
  );

  await check(
    "SN-3 a jurisdiction and number belong to one attorney, withdrawn claims included: another applicant's new claim, revision and correction naming a number held by someone else's live or only withdrawn claim answer conflict and write nothing (the refused correction leaves its flagged claim unwithdrawn), the owner role's direct insert answers 23505, and the holder alone reuses their own withdrawn number; under concurrency (two sessions) the second write waits for the first and then answers conflict: a claim inserted and withdrawn in one still-open transaction (which the unique index cannot see), another attorney's new claim still open, and a same-number correction still open",
    async () => {
      const { A } = world;
      const nia = world.nia;
      const oli = world.oli;
      const pia = attorney({
        name: "Pia Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
        ready: false,
      });
      const [piaFlagged] = pia.licences;
      flagAndReturn(pia, [piaFlagged]);
      assert.equal(
        asUser(pia, SAVE_LICENCE(A, "SYN-R5-SN-PIA-OWN")),
        "applied",
      );
      const piaOwn = sql(
        `select id from public.licenses where license_number = 'SYN-R5-SN-PIA-OWN';`,
      );
      const writes = count("audit_events");
      const claims = count("licenses");
      for (const number of [nia.number, oli.number]) {
        assert.equal(asUser(pia, SAVE_LICENCE(A, number)), "conflict", number);
        assert.equal(
          asUser(
            pia,
            SAVE_LICENCE(A, number, piaOwn, versionOf("licenses", piaOwn)),
          ),
          "conflict",
          number,
        );
        assert.equal(
          asUser(
            pia,
            REPLACE_LICENCE(
              piaFlagged,
              versionOf("licenses", piaFlagged),
              A,
              number,
            ),
          ),
          "conflict",
          number,
        );
        assert.equal(
          ownerTry(
            `insert into public.licenses (attorney_id, jurisdiction_id, license_number) values ('${pia.profile}', '${A}', ${lit(number)});`,
          ),
          "ERROR 23505",
          number,
        );
      }
      assert.equal(count("audit_events"), writes);
      assert.equal(count("licenses"), claims);
      assert.equal(
        sql(
          `select coalesce(withdrawn_at::text, 'null') from public.licenses where id = '${piaFlagged}';`,
        ),
        "null",
      );
      assert.equal(
        count("attorney_claim_withdrawals", `license_id = '${piaFlagged}'`),
        0,
      );
      assert.equal(numberOf(piaOwn), "SYN-R5-SN-PIA-OWN");
      // The holder reuses their own withdrawn number (a new claim).
      assert.equal(asUser(oli, SAVE_LICENCE(A, oli.number)), "applied");
      assert.equal(
        count(
          "licenses",
          `jurisdiction_id = '${A}' and license_number = ${lit(oli.number)} and attorney_id = '${oli.profile}'`,
        ),
        2,
      );
      // Concurrency 1: a claim inserted and withdrawn in one transaction
      // that is still open. The unique index cannot see it (the version it
      // indexed is already superseded in that transaction), so without the
      // advisory lock the other attorney's claim would pass the check and
      // commit; with it, the claim waits and then answers conflict.
      const qin = attorney({
        name: "Qin Synthetic",
        profileState: "applicant",
        ready: false,
      });
      const hidden = uid();
      const held1 = spawnPsql(
        heldRequest(
          "r5-sn-held-withdrawn",
          null,
          null,
          [
            `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number) values ('${hidden}', '${qin.profile}', '${A}', 'SYN-R5-SN-HIDDEN');`,
            `update public.licenses set withdrawn_at = now() where id = '${hidden}';`,
            `insert into public.attorney_claim_withdrawals (attorney_id, license_id, withdrawn_at) values ('${qin.profile}', '${hidden}', now());`,
          ],
          2,
        ),
      );
      await sleeping("r5-sn-held-withdrawn");
      let started = Date.now();
      assert.equal(
        asUser(pia, SAVE_LICENCE(A, "SYN-R5-SN-HIDDEN")),
        "conflict",
      );
      assert.ok(Date.now() - started >= 1000, "the claim waited");
      const done1 = await held1;
      assert.equal(done1.status, 0, done1.stderr);
      assert.equal(
        sql(
          "select string_agg(attorney_id::text || ':' || (withdrawn_at is not null)::text, ',') from public.licenses where license_number = 'SYN-R5-SN-HIDDEN';",
        ),
        `${qin.profile}:true`,
      );
      // Concurrency 2: another attorney's new claim, still open.
      const rae = attorney({
        name: "Rae Synthetic",
        profileState: "applicant",
        ready: false,
      });
      const held2 = spawnPsql(
        heldRequest(
          "r5-sn-held-claim",
          "authenticated",
          rae.auth,
          [SAVE_LICENCE(A, "SYN-R5-SN-RACE")],
          2,
        ),
      );
      await sleeping("r5-sn-held-claim");
      started = Date.now();
      assert.equal(asUser(pia, SAVE_LICENCE(A, "SYN-R5-SN-RACE")), "conflict");
      assert.ok(Date.now() - started >= 1000, "the claim waited");
      const done2 = await held2;
      assert.equal(done2.status, 0, done2.stderr);
      assert.deepEqual(outputLines(done2), ["applied"]);
      assert.equal(
        sql(
          "select string_agg(attorney_id::text, ',') from public.licenses where license_number = 'SYN-R5-SN-RACE';",
        ),
        rae.profile,
      );
      // Concurrency 3: a same-number correction, still open.
      const sam = attorney({
        name: "Sam Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }]],
        ready: false,
      });
      const [samFlagged] = sam.licences;
      flagAndReturn(sam, [samFlagged]);
      const samNumber = numberOf(samFlagged);
      const held3 = spawnPsql(
        heldRequest(
          "r5-sn-held-correction",
          "authenticated",
          sam.auth,
          [
            REPLACE_LICENCE(
              samFlagged,
              versionOf("licenses", samFlagged),
              A,
              samNumber,
            ),
          ],
          2,
        ),
      );
      await sleeping("r5-sn-held-correction");
      started = Date.now();
      assert.equal(asUser(pia, SAVE_LICENCE(A, samNumber)), "conflict");
      assert.ok(Date.now() - started >= 1000, "the claim waited");
      const done3 = await held3;
      assert.equal(done3.status, 0, done3.stderr);
      assert.deepEqual(outputLines(done3), ["applied"]);
      assert.equal(
        sql(
          `select string_agg(distinct attorney_id::text, ',') || '|' || count(*)::text || '|' || count(withdrawn_at)::text from public.licenses where jurisdiction_id = '${A}' and license_number = ${lit(samNumber)};`,
        ),
        `${sam.profile}|2|1`,
      );
      assert.equal(
        count("licenses", `attorney_id = '${pia.profile}'`),
        2,
        "Pia holds only her own two claims",
      );
      world.pia = { ...pia, own: piaOwn };
    },
  );

  await check(
    "SN-4 two claims that are not withdrawn never share a jurisdiction and number: the owner role's second live row for the same attorney is refused by the partial unique index (23505), the attorney's new claim and the revision of an unreviewed claim to the corrected claim's number answer conflict, and a withdrawn claim and the holder's live claim with that number coexist",
    () => {
      const { A } = world;
      const nia = world.nia;
      const oli = world.oli;
      const result = psql(
        `insert into public.licenses (attorney_id, jurisdiction_id, license_number) values ('${nia.profile}', '${A}', ${lit(nia.number)});`,
      );
      assert.notEqual(result.status, 0);
      assert.equal(sqlstateOf(result.stderr), "23505");
      assert.match(
        result.stderr,
        /licenses_jurisdiction_license_number_unwithdrawn_key/,
      );
      assert.equal(asUser(nia, SAVE_LICENCE(A, nia.number)), "conflict");
      assert.equal(asUser(nia, SAVE_LICENCE(A, "SYN-R5-SN-NIA-2")), "applied");
      const second = sql(
        "select id from public.licenses where license_number = 'SYN-R5-SN-NIA-2';",
      );
      assert.equal(
        asUser(
          nia,
          SAVE_LICENCE(A, nia.number, second, versionOf("licenses", second)),
        ),
        "conflict",
      );
      assert.equal(asUser(oli, SAVE_LICENCE(A, oli.number)), "conflict");
      for (const number of [nia.number, oli.number]) {
        assert.equal(
          sql(
            `select count(*)::text || '|' || count(withdrawn_at)::text from public.licenses where jurisdiction_id = '${A}' and license_number = ${lit(number)};`,
          ),
          "2|1",
          number,
        );
      }
    },
  );

  await check(
    "SN-5 rejoin detection is unchanged: another applicant's exact copy of a removed profile's licence number (live or withdrawn) is refused as conflict before anything is written and opens nothing; a variant of the declined applicant's withdrawn number still matches nothing, while a variant of a removed profile's live number still opens one rejoin review naming that licence; an attorney's reuse of their own number (the same-number correction, a withdrawn number added again) opens none",
    () => {
      const { A } = world;
      const pia = world.pia;
      const ray = attorney({
        name: "Ray Synthetic",
        profileState: "removed",
        licences: [[A]],
        ready: false,
      });
      const [rayLicence] = ray.licences;
      const tod = attorney({
        name: "Tod Synthetic",
        profileState: "under_review",
        licences: [[A, { evidence: false, status: null }], [A]],
        ready: false,
      });
      const [todWrong] = tod.licences;
      flagAndReturn(tod, [todWrong]);
      assert.equal(
        asUser(
          tod,
          WITHDRAW("license", todWrong, versionOf("licenses", todWrong)),
        ),
        "applied",
      );
      assert.equal(
        asUser(tod, "select public.attorney_submit_application();"),
        "applied",
      );
      assert.equal(
        asUser(world.verifier, DECLINE(tod, "Synthetic: not approved.")),
        "applied",
      );
      assert.equal(stageOf(tod), "removed");
      const variant = (number) => number.toLowerCase().replaceAll("-", " ");
      const writes = count("audit_events");
      for (const number of [numberOf(rayLicence), numberOf(todWrong)]) {
        assert.equal(asUser(pia, SAVE_LICENCE(A, number)), "conflict", number);
      }
      assert.equal(count("audit_events"), writes);
      assert.equal(rejoinReviews(pia), 0);
      assert.equal(
        asUser(pia, SAVE_LICENCE(A, variant(numberOf(todWrong)))),
        "applied",
      );
      assert.equal(rejoinReviews(pia), 0);
      assert.equal(
        asUser(pia, SAVE_LICENCE(A, variant(numberOf(rayLicence)))),
        "applied",
      );
      assert.equal(rejoinReviews(pia), 1);
      assert.equal(
        sql(
          `select evidence_reference ->> 'removed_license_id' from public.reconciliation_exceptions where exception_type = 'rejoin_review' and source_id = '${pia.profile}';`,
        ),
        rayLicence,
      );
      for (const who of [world.nia, world.oli]) {
        assert.equal(rejoinReviews(who), 0);
        assert.equal(
          sql(
            `select coalesce(public.attorney_rejoin_detect('${who.profile}')::text, 'none');`,
          ),
          "none",
        );
      }
    },
  );

  await check(
    "SN-6 the exclusivity check decides only on a fresh read: a claim write under REPEATABLE READ or SERIALIZABLE (a snapshot that may be older than the lock; the serializable checks do not cover writes made at READ COMMITTED) is refused with feature_not_supported (0A000: not serialization_failure 40001, which clients retry; its hint says to write at READ COMMITTED) and writes nothing, while the same writes under READ COMMITTED are decided as usual (applied; conflict for another attorney's number)",
    () => {
      const { A } = world;
      const pia = world.pia;
      // DEV-001 (pass 16d corrections): with the refusal's hint.
      let hint = null;
      const under = (level, number) => {
        const result = psql(
          [
            `begin isolation level ${level};`,
            ...sessionLines("authenticated", pia.auth),
            SAVE_LICENCE(A, number),
            "commit;",
            "",
          ].join("\n"),
        );
        if (result.status === 0) {
          return outputLines(result).at(-1);
        }
        hint = /HINT:\s+(.*)/.exec(result.stderr)?.[1] ?? null;
        return `ERROR ${sqlstateOf(result.stderr)}`;
      };
      const writes = count("audit_events");
      for (const level of ["repeatable read", "serializable"]) {
        hint = null;
        assert.equal(under(level, "SYN-R5-SN-ISO"), "ERROR 0A000", level);
        assert.match(hint ?? "", /in a READ COMMITTED transaction/, level);
        assert.equal(
          under(level, world.nia.number),
          "ERROR 0A000",
          `${level} (another attorney's number)`,
        );
      }
      assert.equal(count("licenses", "license_number = 'SYN-R5-SN-ISO'"), 0);
      assert.equal(count("audit_events"), writes);
      assert.equal(under("read committed", "SYN-R5-SN-ISO"), "applied");
      assert.equal(under("read committed", world.nia.number), "conflict");
    },
  );

  // DEV-001 (pass 16d corrections): the review's H1 (the backfill's deferred
  // trigger events refused the migration's later index and table statements
  // on a database that already held a licence withdrawal).
  await check(
    "SN-7 the same-number migration applies in one transaction to a database that already holds licence withdrawals: on another copy of the inventory database (every migration through 20261210050000) with synthetic data, where a same-number correction is still refused, one flagged licence withdrawn and another replaced by a corrected claim through the real 20261210020000 commands, the migration (psql -1, as every migration here) applies without notices; each withdrawn licence is marked with its withdrawal row's instant and is otherwise unchanged (its version kept), no other licence is marked or changed, and nothing else is written (no review opened: no attorney there has an open matter); the catalog it leaves is the one MIG-4 checked (every listing, trigger definition and comment); and there a flagged licence is then corrected keeping its number (marker and withdrawal agree), and the holder alone reuses a backfilled number (another attorney's claim on it answers conflict)",
    () =>
      inDatabase(BACKFILL_DB, () => {
        sql(
          "select public.record_deployment_environment('development', null);",
        );
        seed();
        const { A } = world;
        // An applicant whose one licence claim review staff flagged (the
        // real finding) before returning the application.
        const applicant = (name) => {
          const who = attorney({
            name,
            profileState: "under_review",
            licences: [[A, { evidence: false, status: null }]],
            ready: false,
          });
          flagAndReturn(who, who.licences);
          const [flagged] = who.licences;
          return { ...who, flagged, number: numberOf(flagged) };
        };
        const uma = applicant("Uma Synthetic");
        const vic = applicant("Vic Synthetic");
        const wes = applicant("Wes Synthetic");
        const correctWes = () =>
          asUser(
            wes,
            REPLACE_LICENCE(
              wes.flagged,
              versionOf("licenses", wes.flagged),
              A,
              wes.number,
            ),
          );
        // Before the migration: the P1 key refuses a same-number correction;
        // a withdrawal and a correction with another number are recorded.
        assert.equal(correctWes(), "conflict");
        assert.equal(
          asUser(
            uma,
            WITHDRAW(
              "license",
              uma.flagged,
              versionOf("licenses", uma.flagged),
            ),
          ),
          "applied",
        );
        assert.equal(
          asUser(
            vic,
            REPLACE_LICENCE(
              vic.flagged,
              versionOf("licenses", vic.flagged),
              A,
              "SYN-R5-BF-VIC-CORRECTED",
            ),
          ),
          "applied",
        );
        const withdrawn = [uma.flagged, vic.flagged].sort();
        assert.equal(
          sql(
            "select string_agg(license_id::text, ',' order by license_id) from public.attorney_claim_withdrawals where license_id is not null;",
          ),
          withdrawn.join(","),
        );
        const before = licenceRows();
        const tables = [
          "licenses",
          "attorney_claim_withdrawals",
          "verification_evidence",
          "verification_evidence_subjects",
          "eligibility_evaluations",
          "reconciliation_exceptions",
          "audit_events",
        ];
        const counts = () =>
          Object.fromEntries(tables.map((table) => [table, count(table)]));
        const counted = counts();
        // The migration, in one transaction (applyMigrationsTo asserts it
        // succeeds), with the withdrawals already recorded.
        assert.deepEqual(
          applyMigrationsTo(BACKFILL_DB, [SAME_NUMBER_FILE])[SAME_NUMBER_FILE],
          [],
        );
        assert.deepEqual(counts(), counted);
        const after = licenceRows();
        assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
        for (const [id, row] of Object.entries(after)) {
          const { withdrawn_at: mark, ...rest } = row;
          assert.deepEqual(rest, before[id], id);
          assert.equal(mark !== null, withdrawn.includes(id), id);
        }
        assert.equal(
          sql(
            "select string_agg(l.id::text, ',' order by l.id) from public.licenses l join public.attorney_claim_withdrawals w on w.license_id = l.id where l.withdrawn_at = w.withdrawn_at;",
          ),
          withdrawn.join(","),
        );
        // The catalog MIG-4 checked, listing by listing.
        for (const [name, listing] of Object.entries(CATALOG_IN_FULL)) {
          assert.equal(sql(listing), sql(listing, SAME_NUMBER_DB), name);
        }
        // The same-number correction now works there.
        assert.equal(correctWes(), "applied");
        const corrected = sql(
          `select id from public.licenses where attorney_id = '${wes.profile}' and id <> '${wes.flagged}';`,
        );
        assert.equal(numberOf(corrected), wes.number);
        assert.equal(
          sql(
            `select (l.withdrawn_at = w.withdrawn_at and w.replacement_license_id = '${corrected}')::text from public.licenses l join public.attorney_claim_withdrawals w on w.license_id = l.id where l.id = '${wes.flagged}';`,
          ),
          "true",
        );
        // A backfilled number: its holder's again, never another's.
        assert.equal(asUser(vic, SAVE_LICENCE(A, uma.number)), "conflict");
        assert.equal(asUser(wes, SAVE_LICENCE(A, vic.number)), "conflict");
        assert.equal(asUser(uma, SAVE_LICENCE(A, uma.number)), "applied");
        assert.equal(
          sql(
            "select count(*)::text from public.licenses l full join (select * from public.attorney_claim_withdrawals where license_id is not null) w on w.license_id = l.id where (l.withdrawn_at is not null or w.id is not null) and (l.withdrawn_at is distinct from w.withdrawn_at or l.id is null);",
          ),
          "0",
        );
        return {
          withdrawn_before_migration: withdrawn.length,
          rows_before_migration: counted,
        };
      }),
  );
}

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
    await jurisdictionChecks();
    await declineChecks();
    await correctionChecks();
    await prepareChecks();
    await identityChecks();
    // DEV-001 (pass 16a corrections).
    await correctionFollowUpChecks();
    // DEV-001 (pass 16d).
    await sameNumberChecks();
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
