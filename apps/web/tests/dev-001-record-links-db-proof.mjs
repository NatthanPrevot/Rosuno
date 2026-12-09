// DEV-001 disposable PostgreSQL proof: the two record link reads of migration
// 20261202020000_dev_001_record_links (client_referral_matter for the
// client's legal matter on the request review; staff_payment_consultation for
// the finance payment record's Consultation link). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-record-links-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54398). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users and an auth.uid() that reads request.jwt.claim.sub), the
// hosted platform's default privileges, and a no-op public.rls_auto_enable()
// are synthetic objects of this cluster only. Every migration is applied
// unmodified, in order, each in one transaction, to three databases: the main
// one (every migration; its environment is recorded as development), a base
// one that stops before this migration, and an inventory one migrated exactly
// through it, so the catalog the migration leaves can be compared with the
// catalog before it. The migration is pinned by SHA-256.
//
// Every account, profile, Intake, revision, practice area, Referral, Request,
// payment and policy version is synthetic test data created by the owner role
// in this disposable cluster through the real request and payment paths (the
// MVP-001 S7 proof's fixtures); the one Consultation is planted by the owner
// with triggers bypassed from its real Request's own values. Request sessions
// are modelled as PostgREST sets them from a verified JWT (clients at aal1,
// staff at aal2 unless a probe says otherwise).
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
const PORT = 54398;
const DB = "rosuno_dev001_record_links_proof";
const BASE_DB = "rosuno_dev001_record_links_proof_base";
const INVENTORY_DB = "rosuno_dev001_record_links_proof_inventory";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION =
  "20261202010000_dev_001_talk_now_response_window.sql";
const OWN_MIGRATION = "20261202020000_dev_001_record_links.sql";
const OWN_SHA256 =
  "b48ed0af094210a67ee255c1394b7ac0e142a540f7b10ca2f1a459dfc5e8249e";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const MATTER = "client_referral_matter(uuid)";
const LINK = "staff_payment_consultation(uuid)";

const report = {
  proof: "DEV-001 record link reads, disposable local PostgreSQL proof",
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
    path.join(os.tmpdir(), "rosuno-dev-001-record-links-db-proof-"),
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
    "the record links migration directly follows the Talk Now window migration",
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
  assert.equal(row.sequence, 83);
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
    process.stderr.write(`[dev-001-record-links-proof] PASS ${name}\n`);
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.message ?? error),
    });
    process.stderr.write(
      `[dev-001-record-links-proof] FAIL ${name}\n${error?.stack ?? error}\n`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic configuration and accounts (test data only; the S7 proof's
// fixtures)
// ---------------------------------------------------------------------------

const world = { ordinals: new Map(), slot: 0, events: 0 };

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

function newJurisdiction(code) {
  const id = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', 'unsupported');`,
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
  practice_area: { authorisation_required: true },
});

const SCHEDULING = (instantWindow) => ({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: instantWindow,
  scheduled_request_response_window_seconds: 3600,
});

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

const FEE = (validity) => ({
  currency_code: "XTS",
  quote_validity_seconds: validity,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

const BEFORE = "before_attorney_decision";

// The synthetic jurisdictions: the instant response window and the quote
// validity of each (seconds).
const JURISDICTIONS = Object.freeze({
  A: { code: "SYN_RL_A", window: 900, validity: 900 },
});

function seed() {
  world.staff = newAccount();
  sql("select public.record_deployment_environment('development', null);");
  world.mode = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${world.mode}', 'SYN_RL_MARKETPLACE', 'Synthetic marketplace', 'synthetic');`,
  );
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, {
    permitted_durations_minutes: [30, 60],
    permitted_modalities: ["synthetic_video"],
  });
  world.J = {};
  for (const [key, spec] of Object.entries(JURISDICTIONS)) {
    const id = newJurisdiction(spec.code);
    world.J[key] = id;
    policy("eligibility", id, ELIGIBILITY);
    policy("scheduling", id, SCHEDULING(spec.window));
    policy("referral", id, { outcome_codes: ["synthetic_closed"] });
    policy("fee", id, FEE(spec.validity));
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
  world.ann = attorney("Ann Synthetic", Object.values(world.J));
}

let licenceNumber = 0;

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

function attorney(name, jurisdictions) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 7); ${LIVE(account.user)}`,
  );
  for (const jurisdiction of jurisdictions) {
    licenceNumber += 1;
    const licence = uid();
    const evidence = uid();
    sql(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-RL-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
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
  return { ...account, profile, name };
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

function ownerReferral({ client, jurisdiction, requestPath, matter = true }) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (world.ordinals.get(client.intake) ?? 0) + 1;
  world.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  const lawyer = world.ann;
  sql(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer.profile}', '${jurisdiction}', ${ordinal}, 'client_selected');
     ${matter ? bookingMatterSql(client.intake, lawyer.profile, jurisdiction) : ""}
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

const asClient = (client, statement) =>
  as("authenticated", client.auth, statement);

// A real Request created through request_create by a new client (DEV-001
// release 6 staging fixes, the owner's decision on CORRECTIONS-SPEC item 21:
// scheduled by default, since an attorney holds one Talk Now at a time and
// these Requests all name the same attorney).
function newRequest(key, requestPath = "scheduled") {
  const client = newClient();
  const jurisdiction = world.J[key];
  const referral = ownerReferral({ client, jurisdiction, requestPath });
  const slot = requestPath === "scheduled" ? nextSlot() : null;
  const line = asClient(
    client,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
  );
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return { client, referral, request, requestPath, key };
}

const requestOf = (id) =>
  JSON.parse(
    sql(
      `select row_to_json(r)::text from public.consultation_requests r where id = '${id}';`,
    ),
  );

const paymentOf = (id) =>
  JSON.parse(
    sql(
      `select row_to_json(p)::text from public.payment_transactions p where id = '${id}';`,
    ),
  );

const totalOf = (request) =>
  Number(
    sql(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${request}';`,
    ),
  );

const quoteOf = (request) =>
  sql(
    `select to_json(quote_valid_until)::text from public.fee_calculations where consultation_request_id = '${request}';`,
  ).replaceAll('"', "");

function openJob(type, subjectId) {
  return (
    sql(
      `select id from public.operational_jobs where job_type = ${lit(type)} and subject_type = 'payment_transaction' and subject_id = '${subjectId}' and state in ('pending', 'running', 'escalated');`,
    ) || null
  );
}

// The probe plays the worker for the payment's checkout job.
function openCheckout(payment) {
  const job = openJob("payment.checkout", payment);
  assert.ok(job, `an open checkout job for ${payment}`);
  sql(
    `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'record-links-proof', attempt_count = attempt_count + 1, available_at = now() + interval '60 seconds' where id = '${job}';`,
  );
  const checkout = `cs_test_syn${uid().replaceAll("-", "").slice(0, 20)}`;
  assert.equal(
    as(
      "service_role",
      null,
      `select public.payment_record_operation('${job}', ${lit({ kind: "checkout_open", checkout_reference: checkout })}::jsonb);`,
    ),
    "applied",
  );
  assert.equal(
    as(
      "service_role",
      null,
      `select public.job_complete('${job}', 'record-links-proof');`,
    ),
    "completed",
  );
  return checkout;
}

// The client's authorization and the checkout job: a payment pending its
// authorization on the provider's hosted page.
function pendingPayment(scenario) {
  const line = asClient(
    scenario.client,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(scenario.request)});`,
  );
  const [outcome, payment] = line.split("|");
  assert.equal(outcome, "created", line);
  openCheckout(payment);
  return payment;
}

// The probe plays the webhook route: the provider's authorization event.
function confirmAuthorization(scenario, payment) {
  world.events += 1;
  const id = `evt_synthetic_rl_${world.events}_${uid().slice(0, 8)}`;
  const observation = {
    kind: "authorization_confirmed",
    payment_transaction_id: payment,
    payment_reference: `pi_syn${uid().replaceAll("-", "").slice(0, 20)}`,
    amount_minor: totalOf(scenario.request),
    currency_code: "XTS",
  };
  const line = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(id)}, 'payment_intent.amount_capturable_updated', now(), ${lit(`sha256:${sha256(id)}`)}, ${lit(observation)}::jsonb);`,
  );
  const [outcome, processing] = line.split("|");
  assert.equal(outcome, "recorded", line);
  return processing;
}

const authorizedAuditOf = (request) =>
  JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('before', before_snapshot, 'after', after_snapshot) order by occurred_at), '[]'::json)::text from public.audit_events where resource_id = '${request}' and action_code = 'consultation_request.payment_authorized';`,
    ),
  );

const windowOf = (key) => JURISDICTIONS[key].window * 1000;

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

async function migrationChecks() {
  await check(
    "MIG-1 the record links migration directly follows the Talk Now window migration, its bytes are the pinned bytes, it is registered as sequence 83 (depends on the Talk Now window migration, the Program work item and decision, a valid lifecycle) with every later migration registered, it applies without notices, and outside comments it holds exactly the two function creations, their revokes and grants to authenticated, and their comments",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      const text = fs
        .readFileSync(path.join(MIGRATIONS, OWN_MIGRATION), "utf8")
        .split("\n")
        .filter((l) => !/^\s*--/.test(l))
        .join("\n");
      const body = /as \$function\$[\s\S]*?\$function\$;/g;
      assert.equal(text.match(body)?.length, 2);
      const outside = text
        .replace(body, "as <body>;")
        .replace(/'(?:[^']|'')*'/g, "<text>")
        .split(";")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      assert.deepEqual(outside, [
        "create function public.client_referral_matter(p_referral_id uuid) returns table ( referral_id uuid, intake_id uuid, practice_area_name text ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "create function public.staff_payment_consultation(p_payment_id uuid) returns table ( payment_transaction_id uuid, consultation_id uuid ) language sql stable security definer set search_path = pg_catalog, pg_temp as <body>",
        "revoke all on function public.client_referral_matter(uuid) from public, anon, authenticated, service_role",
        "grant execute on function public.client_referral_matter(uuid) to authenticated",
        "revoke all on function public.staff_payment_consultation(uuid) from public, anon, authenticated, service_role",
        "grant execute on function public.staff_payment_consultation(uuid) to authenticated",
        "comment on function public.client_referral_matter(uuid) is <text>",
        "comment on function public.staff_payment_consultation(uuid) is <text>",
      ]);
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 the catalog the migration leaves differs from the catalog before it only by the two new functions (stable, security definer, the pinned search_path, owner postgres, EXECUTE for authenticated only, each with its comment): no relation, column, constraint, index, trigger, policy, type, view, capability code or table grant changes, and no existing function changes",
    () => {
      for (const name of Object.keys(CATALOG_QUERIES)) {
        const delta = listingDelta(name);
        if (name.startsWith("function_")) {
          assert.deepEqual(namesOf(delta.added), [MATTER, LINK].sort(), name);
          assert.deepEqual(delta.removed, [], name);
        } else {
          assert.deepEqual(delta, { added: [], removed: [] }, name);
        }
      }
      for (const fn of [MATTER, LINK]) {
        assert.equal(
          sql(
            `select provolatile::text || ':' || prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || array_to_string(proacl, ';') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
          ),
          "s:true:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres",
          fn,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// RM: client_referral_matter
// ---------------------------------------------------------------------------

function practiceArea(name) {
  const id = uid();
  sql(
    `insert into public.practice_areas (id, code, name, active) values ('${id}', 'SYN_RL_${id.slice(0, 8).toUpperCase()}', ${lit(name)}, true);`,
  );
  return id;
}

function revision(intake, number, area) {
  sql(
    `insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
       values ('${intake}', ${number}, '${world.questionSet}', ${lit(area)}, 'Synthetic description ${number}', '{}'::jsonb);`,
  );
}

const MATTER_SQL = (referral) =>
  `select coalesce(json_agg(row_to_json(x)), '[]'::json)::text from public.client_referral_matter(${lit(referral)}) x;`;

const matterAs = (account, referral, options = {}) =>
  as("authenticated", account.auth, MATTER_SQL(referral), options);

async function matterChecks() {
  world.questionSet = uid();
  sql(
    `insert into public.intake_question_sets (id, version_key, definition, published_at) values ('${world.questionSet}', 'synthetic-rl-v1', '{"schema": "synthetic"}'::jsonb, now() - interval '2 days');`,
  );
  await check(
    "RM-1 client_referral_matter answers the calling client, for one of their own Referrals, exactly its id, its Intake id and the practice area name of their latest revision of that Intake (null when that revision names none), and nothing else",
    () => {
      const s = newRequest("A");
      const older = practiceArea("Synthetic area older");
      const latest = practiceArea("Synthetic area latest");
      // DEV-001 release 6 staging fixes (D-B): the matter was booked with its
      // first version in a practice area the attorney is approved for
      // (booking-matter-fixture.mjs); the versions read here are saved after.
      revision(s.client.intake, 2, older);
      revision(s.client.intake, 3, latest);
      assert.deepEqual(JSON.parse(matterAs(s.client, s.referral)), [
        {
          referral_id: s.referral,
          intake_id: s.client.intake,
          practice_area_name: "Synthetic area latest",
        },
      ]);
      const plain = newRequest("A");
      revision(plain.client.intake, 2, null);
      assert.deepEqual(JSON.parse(matterAs(plain.client, plain.referral)), [
        {
          referral_id: plain.referral,
          intake_id: plain.client.intake,
          practice_area_name: null,
        },
      ]);
      // DEV-001 release 6 staging fixes (D-B): a Referral whose legal
      // matter has no saved version (no Request can be made from one now).
      const noneClient = newClient();
      const noneReferral = ownerReferral({
        client: noneClient,
        jurisdiction: world.J.A,
        requestPath: "instant",
        matter: false,
      });
      assert.deepEqual(JSON.parse(matterAs(noneClient, noneReferral)), [
        {
          referral_id: noneReferral,
          intake_id: noneClient.intake,
          practice_area_name: null,
        },
      ]);
      world.matter = s;
      world.otherClient = plain.client;
    },
  );
  await check(
    "RM-2 nobody else is answered: another client, an attorney, a staff member, a User that is not active, an unknown and a null Referral answer nothing; anon and service_role cannot execute it",
    () => {
      const s = world.matter;
      assert.equal(matterAs(world.otherClient, s.referral), "[]");
      assert.equal(matterAs(world.ann, s.referral, { aal: "aal2" }), "[]");
      assert.equal(matterAs(world.finance, s.referral, { aal: "aal2" }), "[]");
      assert.equal(matterAs(s.client, uid()), "[]");
      assert.equal(matterAs(s.client, null), "[]");
      sql(
        `update public.users set account_state = 'suspended' where id = '${s.client.user}';`,
      );
      assert.equal(matterAs(s.client, s.referral), "[]");
      sql(
        `update public.users set account_state = 'active' where id = '${s.client.user}';`,
      );
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, MATTER_SQL(s.referral)), "ERROR 42501");
      }
    },
  );
}

// ---------------------------------------------------------------------------
// PC: staff_payment_consultation
// ---------------------------------------------------------------------------

const LINK_SQL = (payment) =>
  `select coalesce(json_agg(row_to_json(x)), '[]'::json)::text from public.staff_payment_consultation(${lit(payment)}) x;`;

const linkAs = (account, payment, options = { aal: "aal2" }) =>
  as("authenticated", account.auth, LINK_SQL(payment), options);

function staffMember(grant) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  if (grant !== null) {
    sql(
      `insert into public.capability_grants (user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at)
       values ('${account.user}', ${lit(grant)}, '${world.grantor.user}', null, now() - interval '1 day');`,
    );
  }
  return account;
}

async function linkChecks() {
  await check(
    "PC-1 staff_payment_consultation answers finance staff (a global manage_financial_operations grant at aal2), for one payment, exactly the payment id and the id of its Request's Consultation; a payment whose Request has no Consultation answers nothing",
    () => {
      const s = newRequest("A");
      const payment = pendingPayment(s);
      assert.equal(linkAs(world.finance, payment), "[]");
      // The owner plants the Consultation of this Request from its own
      // values, with triggers bypassed (synthetic test data).
      sql(
        `set session_replication_role = replica;
         insert into public.consultations (consultation_request_id, client_id, attorney_id, request_path, referral_policy_version_id, modality, state)
           select r.id, r.client_id, r.selected_attorney_id, r.request_path, r.referral_policy_version_id, r.requested_modality, 'created'
           from public.consultation_requests r where r.id = '${s.request}';
         set session_replication_role = origin;`,
      );
      const consultation = sql(
        `select id from public.consultations where consultation_request_id = '${s.request}';`,
      );
      assert.deepEqual(JSON.parse(linkAs(world.finance, payment)), [
        { payment_transaction_id: payment, consultation_id: consultation },
      ]);
      world.link = { payment, consultation, client: s.client };
    },
  );
  await check(
    "PC-2 nobody else is answered: finance staff at aal1, staff without any grant, staff holding another capability, the payment's own client, an attorney and an unknown or null payment answer nothing; anon and service_role cannot execute it",
    () => {
      const l = world.link;
      assert.equal(linkAs(world.finance, l.payment, { aal: "aal1" }), "[]");
      assert.equal(linkAs(world.plainStaff, l.payment), "[]");
      assert.equal(linkAs(world.otherCapability, l.payment), "[]");
      assert.equal(linkAs(l.client, l.payment, { aal: "aal1" }), "[]");
      assert.equal(linkAs(world.ann, l.payment), "[]");
      assert.equal(linkAs(world.finance, uid()), "[]");
      assert.equal(linkAs(world.finance, null), "[]");
      for (const role of ["anon", "service_role"]) {
        assert.equal(as(role, null, LINK_SQL(l.payment)), "ERROR 42501");
      }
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
    world.grantor = staffMember(null);
    world.finance = staffMember("manage_financial_operations");
    world.plainStaff = staffMember(null);
    world.otherCapability = staffMember("manage_consultation_operations");
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await migrationChecks();
    await matterChecks();
    await linkChecks();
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
